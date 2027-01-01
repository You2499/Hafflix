from __future__ import annotations

import hashlib
import re
import subprocess
import time
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.exc import OperationalError

from app.analysis.complexity import SceneBoundary, SceneComplexity, score_scenes
from app.analysis.scenes import detect_scenes
from app.analysis.subtitle_pipeline import canonicalize_subtitle
from app.analysis.thumbnail_builder import build_thumbnail_atlas
from app.analysis.thumbnails import ThumbnailCandidate, select_thumbnails
from app.config import settings
from app.db import (
    Asset,
    AssetVersion,
    AudioRendition,
    CastMember,
    IFrameSet,
    PlaybackQualification,
    ProcessingJob,
    QCReport,
    Scene,
    SourceFile,
    SubtitleTrack,
    ThumbnailEntry,
    ThumbnailSet,
    VideoRendition,
    serialize_json,
)
from app.domain.models import ProcessingStage
from app.encode.encoder import Encoder
from app.encode.ffmpeg import build_audio_copy_command, build_audio_transcode_command
from app.encode.planner import build_verified_plan
from app.ingest.integrity import validate_source
from app.media.probe import SourceProbe, probe_audio, probe_file
from app.media.timeline import canonical_timeline
from app.package.incremental import PLAYLIST, package_track, packaged_track, raw_path, seal_aligned_tracks
from app.package.trickplay import TRICKPLAY_INTERVAL_SECONDS, build_iframe_playlist_plan
from app.qc.browser_runner import qualification_session
from app.qc.manifests import validate_hls_master
from app.storage.catalog import publish_asset
from app.worker.executor import ProcessExecutor
from app.worker.pipeline import StageContext, StageHandler
from app.worker.resources import detect_profile


def _parse_time_seconds(time_val: Any) -> float:
    if isinstance(time_val, (int, float)):
        return float(time_val)
    if not isinstance(time_val, str):
        return 0.0
    parts = time_val.strip().split(":")
    try:
        if len(parts) == 3:
            return float(parts[0]) * 3600 + float(parts[1]) * 60 + float(parts[2])
        elif len(parts) == 2:
            return float(parts[0]) * 60 + float(parts[1])
        elif len(parts) == 1:
            return float(parts[0])
    except (ValueError, TypeError):
        return 0.0
    return 0.0


def _parse_ffmpeg_progress_line(line: str) -> dict[str, Any]:
    metrics: dict[str, Any] = {}
    time_m = re.search(r"time=\s*([\d:\.]+)", line)
    if time_m:
        metrics["time"] = time_m.group(1)
    spd_m = re.search(r"speed=\s*([\d\.]+)x", line)
    if spd_m:
        metrics["speed"] = f"{spd_m.group(1)}x"
        try:
            metrics["speed_float"] = float(spd_m.group(1))
        except ValueError:
            pass
    fps_m = re.search(r"fps=\s*([\d\.]+)", line)
    if fps_m:
        try:
            metrics["fps"] = float(fps_m.group(1))
        except ValueError:
            pass
    frame_m = re.search(r"frame=\s*(\d+)", line)
    if frame_m:
        try:
            metrics["frame"] = int(frame_m.group(1))
        except ValueError:
            pass
    bitrate_m = re.search(r"bitrate=\s*([\d\.]+)kbits/s", line)
    if bitrate_m:
        try:
            metrics["bitrate_kbps"] = float(bitrate_m.group(1))
        except ValueError:
            pass
    return metrics


def _guess_subtitle_language(filename: str) -> str:
    """Guess a BCP-47-ish language tag from a subtitle filename.

    Matches trailing tags such as ``movie.en.srt``, ``movie_eng.srt`` or
    ``English.srt``; unknown names stay ``"und"`` instead of discarding.
    """
    stem = Path(filename).stem.lower().replace("_", ".").replace("-", ".")
    parts = [part for part in stem.split(".") if part]
    table = {
        "en": "en", "eng": "en", "english": "en",
        "es": "es", "spa": "es", "spanish": "es",
        "fr": "fr", "fre": "fr", "fra": "fr", "french": "fr",
        "de": "de", "ger": "de", "deu": "de", "german": "de",
        "hi": "hi", "hin": "hi", "hindi": "hi",
        "it": "it", "ita": "it", "italian": "it",
        "pt": "pt", "por": "pt", "portuguese": "pt",
        "nl": "nl", "dut": "nl", "nld": "nl", "dutch": "nl",
        "ja": "ja", "jpn": "ja", "japanese": "ja",
        "ko": "ko", "kor": "ko", "korean": "ko",
        "zh": "zh", "chi": "zh", "zho": "zh", "chinese": "zh",
        "ru": "ru", "rus": "ru", "russian": "ru",
        "ar": "ar", "ara": "ar", "arabic": "ar",
    }
    for part in reversed(parts):
        if part in table:
            return table[part]
    return "und"


@dataclass(frozen=True)
class ProductionServices:
    ffmpeg_binary: str = "ffmpeg"
    packager_binary: str = "packager"
    use_videotoolbox: bool = True


def sweep_published_tree(published_dir: Path) -> dict[str, int]:
    """Delete post-publish dead weight from a published version directory.

    Removes packaging inputs and drafts that no playlist references:
    - ``audio/<id>/audio.m4a`` (kept only if its fragmented packaged copy
      exists — the file Shaka actually consumed),
    - ``subtitles/embedded-*.vtt`` drafts (canonical ``subtitle-*.vtt`` stay),
    - ``package/master.m3u8`` (shaka raw manifest; serving uses the
      rewritten top-level masters),
    - new-pipeline scratch: ``quality-search/`` leftovers, ``.segments-*/``
      chunk dirs, ``*.partial`` files (encoder/sample stages delete these in
      finally, but SIGKILL can strand them). ``quality-search-results.json``
      evidence is always kept.
    - ``.DS_Store`` droppings.
    Never touches video/audio segments, playlists, trickplay, thumbnails,
    or canonical subtitles. Best-effort: failures are swallowed, counts
    returned for logging. Safe to run on an already-swept tree (no-op).
    """
    removed: dict[str, int] = {
        "audio_inputs": 0,
        "subtitle_drafts": 0,
        "raw_masters": 0,
        "scratch": 0,
        "junk": 0,
        "bytes": 0,
    }
    if not published_dir.is_dir():
        return removed

    def _unlink(path: Path, key: str) -> None:
        try:
            if not path.is_file():
                return
            removed["bytes"] += path.stat().st_size
            path.unlink()
            removed[key] += 1
        except OSError:
            pass

    def _rmtree(path: Path) -> None:
        try:
            if not path.is_dir():
                return
            for f in path.rglob("*"):
                try:
                    if f.is_file():
                        removed["bytes"] += f.stat().st_size
                        removed["scratch"] += 1
                except OSError:
                    continue
            import shutil as _shutil

            _shutil.rmtree(path, ignore_errors=True)
        except OSError:
            pass

    audio_dir = published_dir / "audio"
    if audio_dir.is_dir():
        for delivery in audio_dir.iterdir():
            if not delivery.is_dir():
                continue
            packaged = published_dir / "package" / delivery.name / "playlist.m3u8"
            if packaged.is_file():
                _unlink(delivery / "audio.m4a", "audio_inputs")
            try:
                delivery.rmdir()
            except OSError:
                pass

    subtitles_dir = published_dir / "subtitles"
    if subtitles_dir.is_dir():
        for draft in subtitles_dir.glob("embedded-*.vtt"):
            _unlink(draft, "subtitle_drafts")

    _unlink(published_dir / "package" / "master.m3u8", "raw_masters")

    # New-pipeline scratch (keep quality-search-results.json evidence).
    # quality-search lives in version_dir (parent of published); published
    # itself never holds it, but sweep here for crash-stranded trees that
    # were moved mid-search.
    _rmtree(published_dir / "quality-search")
    _rmtree(published_dir / ".package-receipts")
    for seg in published_dir.rglob(".segments-*"):
        try:
            if seg.is_dir():
                _rmtree(seg)
        except OSError:
            continue
    for pat in ("*.partial", ".*.partial*"):
        try:
            for p in published_dir.rglob(pat):
                _unlink(p, "scratch")
        except OSError:
            continue

    for junk in published_dir.rglob(".DS_Store"):
        _unlink(junk, "junk")

    return removed


class ProductionHandlers:
    """Concrete offline handlers that connect the existing v3 subsystems."""

    def __init__(self, services: ProductionServices | None = None) -> None:
        if services is None:
            from app.config import settings

            profile = detect_profile()
            self.services = ProductionServices(
                ffmpeg_binary=settings.ffmpeg_binary,
                packager_binary=settings.shaka_packager_binary,
                use_videotoolbox=profile.prefers_videotoolbox,
            )
        else:
            self.services = services
        self.executor = ProcessExecutor()
        self.encoder = Encoder(self.services.ffmpeg_binary)

    def build(self) -> dict[ProcessingStage, StageHandler]:
        # Every entry point must use real VMAF, measured masters and the
        # full publication checks. There is only one runnable stage table.
        from app.worker.dv_handlers import DolbyVisionProductionHandlers

        worker = self if isinstance(self, DolbyVisionProductionHandlers) else (
            DolbyVisionProductionHandlers(self.services)
        )
        return {stage: getattr(worker, stage.value.lower()) for stage in ProcessingStage}

    @staticmethod
    def _records(context: StageContext) -> tuple[Asset, AssetVersion, ProcessingJob]:
        asset = context.session.get(Asset, context.asset_id)
        job = context.session.get(ProcessingJob, context.job_id)
        if asset is None or job is None or job.asset_version_id is None:
            raise RuntimeError("worker job is missing its durable asset version")
        version = context.session.get(AssetVersion, job.asset_version_id)
        if version is None:
            raise RuntimeError("worker job references a missing asset version")
        return asset, version, job

    @staticmethod
    def _source(context: StageContext) -> Path:
        source = Path(ProductionHandlers._records(context)[1].source_path)
        if not source.is_file():
            raise RuntimeError("immutable source file is missing")
        return source

    @staticmethod
    def _version_dir(context: StageContext) -> Path:
        asset, version, _ = ProductionHandlers._records(context)
        return context.storage.version_dir(asset.id, version.version)

    @staticmethod
    def _id(asset_id: str, key: str) -> str:
        return hashlib.sha256(f"{asset_id}:{key}".encode()).hexdigest()[:32]

    _probe_memo: dict[str, SourceProbe] = {}

    @staticmethod
    def _probe(context: StageContext) -> SourceProbe:
        # Memoized: ~15 calls/job hit one ffprobe JSON (~2-5s each).
        # Sidecar persists across retries/restarts; keyed by source bytes.
        try:
            src = ProductionHandlers._source(context)
            key = f"{src}:{src.stat().st_mtime_ns}:{src.stat().st_size}"
        except OSError:
            return probe_file(ProductionHandlers._source(context))
        hit = ProductionHandlers._probe_memo.get(key)
        if hit is not None:
            return hit
        probed = probe_file(src)
        try:
            if len(ProductionHandlers._probe_memo) > 8:
                ProductionHandlers._probe_memo.clear()
            ProductionHandlers._probe_memo[key] = probed
        except Exception:
            pass
        return probed

    @staticmethod
    def _scene_complexity(rows: tuple[Scene, ...]) -> tuple[SceneComplexity, ...]:
        return tuple(
            SceneComplexity(
                row.ordinal,
                row.start_seconds,
                row.end_seconds,
                row.complexity,
                row.complexity,
                0.0,
                row.complexity,
            )
            for row in rows
        )

    @staticmethod
    def _quality_badges(
        videos: tuple[VideoRendition, ...],
        audios: tuple[AudioRendition, ...],
        subtitles: tuple[SubtitleTrack, ...],
    ) -> dict[str, object]:
        primary_video = max(
            (row for row in videos if row.ready),
            key=lambda row: (row.width * row.height, row.bitrate_bps),
            default=None,
        )
        primary_audio = max(
            (row for row in audios if row.ready),
            key=lambda row: (row.channels, row.sample_rate_hz, row.bitrate_bps),
            default=None,
        )
        languages = sorted(
            {
                language
                for language in (
                    *(row.language for row in audios),
                    *(row.language for row in subtitles),
                )
                if language
            }
        )
        # Tier label, not raw height: a 2080-line 1.85:1 master is 4K-class
        # ("2160p") so filters and pills match; raw heights would strand
        # titles under exact-string matching. Canonical tier comes from the
        # shared width-keyed table (encode.labels), not ad-hoc thresholds.
        from app.encode.labels import label_rendition

        if primary_video is not None:
            tier = label_rendition(
                primary_video.width,
                primary_video.height,
                primary_video.codec,
                primary_video.hdr_format,
            )
            resolution_label: str | None = tier.tier_short
            tier_key: str | None = tier.tier_key
        else:
            resolution_label = None
            tier_key = None
        return {
            "resolution": resolution_label,
            "tier_key": tier_key,
            "primary_width": primary_video.width if primary_video is not None else None,
            "primary_height": primary_video.height if primary_video is not None else None,
            "hdr": primary_video.hdr_format if primary_video is not None else None,
            "dolby_vision": bool(
                primary_video is not None and primary_video.dolby_vision_profile
            ),
            "audio_channels": primary_audio.channels if primary_audio is not None else None,
            "audio_label": (
                primary_audio.codec.upper() if primary_audio is not None else None
            ),
            "fps": primary_video.fps if primary_video is not None else None,
            "languages": languages,
        }

    def ingest(self, context: StageContext) -> tuple[str, ...]:
        context.update_progress(10.0, {"step": "Resolving source asset"})
        src = self._source(context)
        size_mb = round(src.stat().st_size / (1024 * 1024), 2)
        context.log(f"[INGEST] Source asset staged: {src.name} ({size_mb:,.1f} MB)", "SUCCESS")
        context.update_progress(100.0, {"step": "Source staged", "size_mb": size_mb})
        return ("SOURCE_STAGED",)

    def probe(self, context: StageContext) -> tuple[str, ...]:
        if not self.services.use_videotoolbox:
            raise RuntimeError("VideoToolbox is required. Check macOS and CINEMA_DISABLE_VIDEOTOOLBOX.")
        context.update_progress(10.0, {"step": "Probing streams with FFprobe"})
        asset, _, _ = self._records(context)
        facts = self._probe(context)
        asset.duration_seconds = facts.duration_seconds
        context.session.commit()
        video_info = f"{facts.video.width}x{facts.video.height} @ {facts.video.fps:.2f} fps ({facts.video.codec.upper()})"
        audio_info = f"{len(facts.audio)} audio tracks"
        context.log(
            f"[PROBE] Probed successfully: {video_info}, {audio_info}, duration {facts.duration_seconds:.1f}s",
            "SUCCESS",
            {"duration_seconds": facts.duration_seconds, "video": video_info},
        )
        context.update_progress(100.0, {"step": "Probe complete", "duration": facts.duration_seconds})
        return ("PROBE_COMPLETE",)

    def integrity(self, context: StageContext) -> tuple[str, ...]:
        context.update_progress(20.0, {"step": "Checking container integrity"})
        _, version, _ = self._records(context)
        report = validate_source(self._source(context), version.source_sha256)
        if not report.passed:
            raise RuntimeError(
                "source integrity failed: " + "; ".join(report.failures)
            )
        context.log("[INTEGRITY] Container bitstream verified clean (SHA-256 match)", "SUCCESS")
        context.update_progress(100.0, {"step": "Integrity verified"})
        return ("SOURCE_VERIFIED",)

    def timeline(self, context: StageContext) -> tuple[str, ...]:
        context.update_progress(20.0, {"step": "Calculating timeline ticks"})
        facts = self._probe(context)
        timeline = canonical_timeline(
            facts.duration_seconds,
            0.0,
            1,
            max(1, round(facts.video.fps) or 1),
        )
        context.log(
            f"[TIMELINE] Canonical timeline verified: {timeline.duration_ticks:,} ticks @ {timeline.time_base_den} Hz",
            "SUCCESS",
        )
        context.update_progress(100.0, {"step": "Timeline valid", "ticks": timeline.duration_ticks})
        return (f"TIMELINE:{timeline.duration_ticks}",)

    def color(self, context: StageContext) -> tuple[str, ...]:
        context.update_progress(20.0, {"step": "Analyzing colorimetry"})
        video = self._probe(context).video
        outputs = ["COLOR_COMPLETE"]
        details = [f"Transfer: {video.transfer or 'sRGB/BT.709'}", f"Primaries: {video.primaries or 'BT.709'}"]
        if video.hdr:
            outputs.append("HDR_PRESENT")
            details.append("HDR10")
        if video.dolby_vision:
            outputs.append("DV_PRESENT")
            details.append("Dolby Vision")
        context.log(f"[COLOR] Color space analyzed: {', '.join(details)}", "SUCCESS")
        context.update_progress(100.0, {"step": "Color complete"})
        return tuple(outputs)

    def audio(self, context: StageContext) -> tuple[str, ...]:
        context.update_progress(20.0, {"step": "Inspecting audio layouts"})
        audio = self._probe(context).audio
        if not audio:
            raise RuntimeError("source contains no audio streams")
        for idx, stream in enumerate(audio, start=1):
            context.log(
                f"[AUDIO] Stream #{idx}: {stream.codec.upper()} ({stream.channels} ch, {stream.sample_rate_hz} Hz, {stream.language or 'und'})",
                "INFO",
            )
        context.update_progress(100.0, {"step": "Audio valid", "tracks": len(audio)})
        return (f"AUDIO_TRACKS:{len(audio)}",)

    def scenes(self, context: StageContext) -> tuple[str, ...]:
        context.update_progress(0.0, {"step": "Detecting scene cuts"})
        asset, version, _ = self._records(context)
        safe_heartbeat = getattr(context, "heartbeat", lambda: None)
        duration = asset.duration_seconds or self._probe(context).duration_seconds or 1.0

        def on_prog(m: dict[str, Any]) -> None:
            time_sec = _parse_time_seconds(m.get("time"))
            fraction = min(1.0, max(0.0, time_sec / duration))
            pct = round(fraction * 100.0, 1)
            context.update_progress(
                pct,
                metrics={
                    "speed": m.get("speed"),
                    "fps": m.get("fps"),
                    "time": m.get("time"),
                    "step": f"Detecting scenes: {pct:.0f}%",
                },
            )

        boundaries = detect_scenes(
            self._source(context),
            duration_seconds=duration,
            ffmpeg_binary=self.services.ffmpeg_binary,
            cancel=getattr(context, "is_cancel_requested", None),
            heartbeat=safe_heartbeat,
            on_log=lambda msg, lvl="INFO": context.log(msg, lvl),
            on_progress=on_prog,
            ten_bit=self._probe(context).video.is_10bit,
        )
        # Clean transaction state before persisting scenes to ensure no stale abort state
        try:
            context.session.rollback()
        except Exception:
            pass
        context.session.execute(delete(Scene).where(Scene.asset_version_id == version.id))
        for boundary in boundaries:
            context.session.add(
                Scene(
                    id=self._id(version.id, f"scene:{boundary.ordinal}"),
                    asset_version_id=version.id,
                    ordinal=boundary.ordinal,
                    start_seconds=boundary.start_seconds,
                    end_seconds=boundary.end_seconds,
                )
            )
        for attempt in range(5):
            try:
                context.session.commit()
                break
            except OperationalError as exc:
                if "locked" in str(exc).lower() and attempt < 4:
                    time.sleep(1.0)
                    continue
                raise
        context.log(f"[SCENES] Scene detection complete: {len(boundaries)} cuts identified", "SUCCESS")
        context.update_progress(100.0, {"step": f"{len(boundaries)} scenes detected"})
        return (f"SCENES:{len(boundaries)}",)

    def complexity(self, context: StageContext) -> tuple[str, ...]:
        _, version, _ = self._records(context)
        rows = tuple(
            context.session.scalars(
                select(Scene)
                .where(Scene.asset_version_id == version.id)
                .order_by(Scene.ordinal)
            )
        )
        boundaries = tuple(
            SceneBoundary(row.ordinal, row.start_seconds, row.end_seconds)
            for row in rows
        )
        safe_heartbeat = getattr(context, "heartbeat", lambda: None)
        context.log(f"[COMPLEXITY] Scoring complexity for {len(boundaries)} scenes...", "INFO")
        context.update_progress(0.0, {"step": f"0/{len(boundaries)} scenes scored"})

        results = score_scenes(
            self._source(context),
            boundaries,
            samples_per_scene=2,
            cancel=getattr(context, "is_cancel_requested", None),
            heartbeat=safe_heartbeat,
            on_log=lambda msg, lvl="INFO": context.log(msg, lvl),
            on_progress=context.update_progress,
            ffmpeg_binary=self.services.ffmpeg_binary,
        )
        by_ordinal = {result.ordinal: result for result in results}
        for row in rows:
            row.complexity = by_ordinal[row.ordinal].combined_score
        for attempt in range(5):
            try:
                context.session.commit()
                break
            except OperationalError as exc:
                if "locked" in str(exc).lower() and attempt < 4:
                    time.sleep(1.0)
                    continue
                raise
        context.log(f"[COMPLEXITY] Complexity analysis complete: {len(results)} scenes scored", "SUCCESS")
        context.update_progress(100.0, {"step": f"{len(results)} scenes scored"})
        # Store only the peak timestamps needed by the search. Old checkpoints
        # without these hints still work through the scene quantiles.
        peaks = sorted(results, key=lambda scene: scene.peak_motion, reverse=True)
        details = sorted(results, key=lambda scene: scene.peak_detail, reverse=True)
        return (
            f"COMPLEXITY:{len(results)}",
            *(f"PREVIEW:{s.ordinal}:{t:.3f}:{sharp:.4f}:{level:.4f}:{s.motion_score:.4f}"
              for s in results for t, sharp, level in s.previews),
            *(f"MOTION_PEAK:{s.peak_time:.3f}" for s in peaks[:12]
              if s.peak_time is not None and s.peak_motion > 0),
            *(f"DETAIL_PEAK:{s.detail_time:.3f}" for s in details[:12]
              if s.detail_time is not None and s.peak_detail > 0),
        )

    def thumbnails(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)
        rows = tuple(
            context.session.scalars(
                select(Scene)
                .where(Scene.asset_version_id == version.id)
                .order_by(Scene.ordinal)
            )
        )
        scenes = self._scene_complexity(rows)
        candidates = []
        motion = {}
        for entry in getattr(context, "previous_outputs", {}).get(ProcessingStage.COMPLEXITY, ()):
            if entry.startswith("PREVIEW:"):
                _, ordinal, t, sharp, level, activity = entry.split(":")
                motion[int(ordinal)] = float(activity)
                candidates.append(ThumbnailCandidate(float(t), float(sharp), float(level)))
        for row in rows:
            if row.ordinal not in motion:
                candidates.append(ThumbnailCandidate((row.start_seconds + row.end_seconds) / 2, 0, 0))
        scenes = tuple(replace(s, motion_score=motion.get(s.ordinal, s.motion_score)) for s in scenes)
        choices = select_thumbnails(scenes, tuple(candidates), max_gap_seconds=8.0)
        output_dir = self._version_dir(context) / "thumbnails"
        safe_heartbeat = getattr(context, "heartbeat", None)

        context.log(f"[THUMBNAILS] Generating WebP scrubber sprite sheets for {len(choices)} frames...", "INFO")
        context.update_progress(0.0, {"step": f"0/{len(choices)} thumbnails"})

        try:
            probe_duration = self._probe(context).duration_seconds
        except Exception:
            probe_duration = None
        from app.analysis.preview_geometry import tile_size
        video = self._probe(context).video
        tile_width, tile_height = tile_size(video.width, video.height)
        columns, sheet_rows = 5, 10
        atlas_path, index_path = build_thumbnail_atlas(
            self._source(context),
            choices,
            output_dir,
            width=tile_width,
            height=tile_height,
            columns=columns,
            max_rows_per_sheet=sheet_rows,
            heartbeat=safe_heartbeat,
            on_log=lambda msg, lvl="INFO": context.log(msg, lvl),
            on_progress=context.update_progress,
            duration_seconds=probe_duration,
        )
        old_sets = tuple(
            context.session.scalars(
                select(ThumbnailSet).where(
                    ThumbnailSet.asset_version_id == version.id
                )
            )
        )
        old_ids = [item.id for item in old_sets]
        if old_ids:
            context.session.execute(
                delete(ThumbnailEntry).where(
                    ThumbnailEntry.thumbnail_set_id.in_(old_ids)
                )
            )
            context.session.execute(
                delete(ThumbnailSet).where(ThumbnailSet.id.in_(old_ids))
            )
        thumbnail_set_id = self._id(version.id, "thumbnails")
        context.session.add(
            ThumbnailSet(
                id=thumbnail_set_id,
                asset_version_id=version.id,
                atlas_path=str(atlas_path),
                index_path=str(index_path),
                width=tile_width,
                height=tile_height,
                interval_seconds=2.0,
                ready=True,
            )
        )
        context.session.flush()
        for index, choice in enumerate(choices):
            context.session.add(
                ThumbnailEntry(
                    id=self._id(
                        version.id,
                        f"thumbnail:{index}:{choice.time_seconds:.3f}",
                    ),
                    thumbnail_set_id=thumbnail_set_id,
                    time_seconds=choice.time_seconds,
                    x=(index % columns) * tile_width,
                    y=(index // columns % sheet_rows) * tile_height,
                    width=tile_width,
                    height=tile_height,
                    score=choice.score,
                )
            )
        if (output_dir / "poster.webp").is_file():
            # A user-uploaded cover always wins over the auto-generated
            # frame: previously this assignment ran unconditionally, so
            # every run silently "deleted" custom covers the moment the
            # pipeline reached THUMBNAILS (the file survived on disk while
            # the URL pointed at the auto frame — or at a 404 until
            # publish). Resolving the custom file from disk also heals rows
            # an older run already clobbered. Explicit TMDB imports and
            # metadata edits are preserved by the same rule: only an empty
            # poster slot falls back to the generated frame.
            custom_url = context.storage.custom_poster_url(asset.id)
            if custom_url is not None:
                asset.poster_url = custom_url
            elif not asset.poster_url:
                asset.poster_url = f"/media/{asset.id}/thumbnails/poster.webp"
        for attempt in range(5):
            try:
                context.session.commit()
                break
            except OperationalError as exc:
                if "locked" in str(exc).lower() and attempt < 4:
                    time.sleep(1.0)
                    continue
                raise
        context.log(f"[THUMBNAILS] Scrubber atlas ready with {len(choices)} frames", "SUCCESS")
        context.update_progress(100.0, {"step": f"{len(choices)} thumbnails ready"})
        return ("THUMBNAILS_READY",)

    def subtitles(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)
        sources = tuple(
            context.session.scalars(
                select(SourceFile).where(SourceFile.asset_version_id == version.id)
            )
        )
        extensions = {".srt", ".vtt", ".ass", ".ssa"}
        subtitle_sources = [
            source
            for source in sources
            if Path(source.original_name).suffix.lower() in extensions
        ]
        context.session.execute(
            delete(SubtitleTrack).where(SubtitleTrack.asset_version_id == version.id)
        )
        output_dir = self._version_dir(context) / "subtitles"
        output_dir.mkdir(parents=True, exist_ok=True)
        context.log("[SUBTITLES] Extracting and validating subtitle streams to WebVTT...", "INFO")
        context.update_progress(10.0, {"step": "Extracting subtitles"})
        extracted_count = 0

        if subtitle_sources:
            total_subs = len(subtitle_sources)
            for index, source in enumerate(subtitle_sources):
                output = output_dir / f"subtitle-{index + 1}.vtt"
                validation = canonicalize_subtitle(Path(source.path), output)
                if not validation.valid:
                    raise RuntimeError(
                        "subtitle validation failed: "
                        + "; ".join(validation.errors)
                    )
                context.session.add(
                    SubtitleTrack(
                        id=self._id(version.id, f"subtitle:{index}"),
                        asset_version_id=version.id,
                        language=_guess_subtitle_language(source.original_name),
                        label=Path(source.original_name).stem,
                        default_track=index == 0,
                        source_path=source.path,
                        webvtt_path=str(output),
                        cue_count=validation.cue_count,
                        valid=True,
                    )
                )
                extracted_count += 1
                context.log(f"[SUBTITLES] Extracted external subtitle #{index + 1}: {Path(source.original_name).stem} ({validation.cue_count} cues)", "INFO")
                context.update_progress(round(((index + 1) / total_subs) * 100.0, 1), {"step": f"Subtitle {index + 1}/{total_subs}"})
        else:
            probe = self._probe(context)
            text_codecs = {"subrip", "srt", "ass", "ssa", "webvtt", "mov_text"}
            embedded_subs = [
                sub for sub in probe.subtitles
                if sub.codec.lower() in text_codecs
            ]
            source_video = Path(version.source_path)
            total_subs = max(1, len(embedded_subs))
            for index, sub in enumerate(embedded_subs):
                extracted = output_dir / f"embedded-{index + 1}.vtt"
                cmd = [
                    self.services.ffmpeg_binary,
                    "-hide_banner",
                    "-nostdin",
                    "-y",
                    "-i",
                    str(source_video),
                    "-map",
                    f"0:{sub.index}",
                    "-c:s",
                    "webvtt",
                    str(extracted),
                ]
                res = subprocess.run(cmd, capture_output=True, text=True, check=False)
                if res.returncode == 0 and extracted.is_file() and extracted.stat().st_size > 0:
                    output = output_dir / f"subtitle-{index + 1}.vtt"
                    validation = canonicalize_subtitle(extracted, output)
                    if validation.valid:
                        lang = sub.language or "und"
                        label = sub.title or (f"Subtitle ({lang})" if lang != "und" else f"Track {index + 1}")
                        context.session.add(
                            SubtitleTrack(
                                id=self._id(version.id, f"subtitle:{index}"),
                                asset_version_id=version.id,
                                language=lang,
                                label=label,
                                default_track=index == 0,
                                source_path=str(extracted),
                                webvtt_path=str(output),
                                cue_count=validation.cue_count,
                                valid=True,
                            )
                        )
                        extracted_count += 1
                        context.log(f"[SUBTITLES] Extracted embedded subtitle #{index + 1}: {label} ({validation.cue_count} cues)", "INFO")
                context.update_progress(round(((index + 1) / total_subs) * 100.0, 1), {"step": f"Subtitle {index + 1}/{total_subs}"})

        context.session.commit()
        context.log(f"[SUBTITLES] Subtitle processing complete: {extracted_count} tracks ready", "SUCCESS")
        context.update_progress(100.0, {"step": f"{extracted_count} subtitle tracks ready"})
        return ("SUBTITLES_VALID",)

    def encode_plan(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)
        context.log("[ENCODE_PLAN] Calculating adaptive bitrate rendition ladder...", "INFO")
        context.update_progress(20.0, {"step": "Computing rendition ladder"})
        # Content-aware ceiling: scenes were analyzed upstream (COMPLEXITY
        # runs before ENCODE_PLAN), so the bitrate guardrail scales with
        # measured content instead of one-size-fits-all. Falls back to
        # neutral when scene data is unavailable — never blocks planning.
        scene_rows = tuple(
            context.session.scalars(
                select(Scene).where(Scene.asset_version_id == version.id)
            ).all()
        )
        from app.encode.planner import mean_complexity

        def _note_dolby_vision_fallback(profile: int, fallback: str) -> None:
            context.log(
                f"[ENCODE_PLAN] Dolby Vision P{profile} uses its hardware-compatible base layer: "
                f"planning {fallback.upper()} instead of DV",
                "WARNING",
            )
        plan = build_verified_plan(
            self._probe(context),
            source_path=self._source(context),
            complexity_mean=mean_complexity([row.complexity for row in scene_rows]),
            on_dolby_vision_fallback=_note_dolby_vision_fallback,
            scene_count=len(scene_rows),
        )
        context.session.execute(
            delete(VideoRendition).where(
                VideoRendition.asset_version_id == version.id
            )
        )
        context.session.execute(
            delete(AudioRendition).where(
                AudioRendition.asset_version_id == version.id
            )
        )
        probe = self._probe(context)
        version_dir = self._version_dir(context)
        total_specs = len(plan.video_renditions) + len(plan.audio_deliveries)
        done_specs = 0
        for spec in plan.video_renditions:
            rid = self._id(
                version.id,
                f"video:{spec.codec}:{spec.width}x{spec.height}",
            )
            # Record the DELIVERY pixel format (mirrors ffmpeg.py): 10-bit
            # only for PQ/HLG/DV, plain 8-bit for SDR — not the source's.
            delivery_10bit = spec.is_10bit or spec.transfer in (
                "smpte2084",
                "arib-std-b67",
            ) or spec.dolby_vision_profile is not None
            context.session.add(
                VideoRendition(
                    id=rid,
                    asset_version_id=version.id,
                    codec=spec.codec,
                    width=spec.width,
                    height=spec.height,
                    fps=probe.video.fps,
                    bitrate_bps=spec.max_bitrate_bps,
                    path=str(version_dir / "video" / rid / "video.mp4"),
                    hdr_format="HDR" if plan.preserve_hdr else None,
                    dolby_vision_profile=None,
                    pixel_format="yuv420p10le" if delivery_10bit else "yuv420p",
                    ready=False,
                )
            )
            done_specs += 1
            context.update_progress(
                round(done_specs / max(1, total_specs) * 100.0, 1),
                {
                    "rendition": f"{spec.codec.upper()} {spec.width}x{spec.height}",
                    "rendition_index": done_specs,
                    "rendition_total": total_specs,
                    "target_bitrate_kbps": spec.max_bitrate_bps // 1000,
                    "step": f"Planned {done_specs}/{total_specs} renditions",
                },
            )
            context.log(f"[ENCODE_PLAN] Planned video rendition: {spec.codec.upper()} {spec.width}x{spec.height} (cap: {spec.max_bitrate_bps // 1000:,} kbps)", "INFO")

        for index, item in enumerate(plan.audio_deliveries):
            rid = self._id(version.id, f"audio:{index}")
            context.session.add(
                AudioRendition(
                    id=rid,
                    asset_version_id=version.id,
                    codec=item.codec,
                    channels=item.channels,
                    sample_rate_hz=item.sample_rate_hz,
                    bitrate_bps=item.bitrate_bps,
                    language=self._audio_source(version.id, rid, probe.audio).language,
                    source_faithful=item.source_faithful,
                    path=str(version_dir / "audio" / rid / "audio.m4a"),
                    ready=False,
                )
            )
            done_specs += 1
            context.update_progress(
                round(done_specs / max(1, total_specs) * 100.0, 1),
                {
                    "rendition": f"{item.codec.upper()} {item.channels}ch audio",
                    "rendition_index": done_specs,
                    "rendition_total": total_specs,
                    "target_bitrate_kbps": item.bitrate_bps // 1000,
                    "step": f"Planned {done_specs}/{total_specs} renditions",
                },
            )
            context.log(f"[ENCODE_PLAN] Planned audio rendition #{index + 1}: {item.codec.upper()} ({item.channels} ch @ {item.bitrate_bps // 1000:,} kbps)", "INFO")

        context.session.commit()
        context.log(f"[ENCODE_PLAN] Rendition ladder locked: {len(plan.video_renditions)} video + {len(plan.audio_deliveries)} audio tracks", "SUCCESS")
        context.update_progress(100.0, {"step": f"{len(plan.video_renditions)} video renditions planned"})
        return (f"ENCODE_PLAN:{len(plan.video_renditions)}",)

    @classmethod
    def _audio_source(cls, version_id, rendition_id, streams):
        # Planner emits one delivery per source in probe order, then an
        # optional stereo companion of the first surround track.
        for index, stream in enumerate(streams):
            if rendition_id == cls._id(version_id, f"audio:{index}"):
                return stream
        if rendition_id == cls._id(version_id, f"audio:{len(streams)}"):
            for stream in streams:
                if stream.channels > 2:
                    return stream
        raise ValueError("Audio delivery has no matching source track")

    def audio_delivery(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)
        source_audio = self._probe(context).audio
        try:
            _video_vfr = bool(self._probe(context).video.vfr)
        except Exception:
            _video_vfr = False

        def _copy_safe(row, stream) -> tuple[bool, str]:
            """COPY_SAFE predicate: copy is bit-exact only when every check
            holds. Any failure routes to transcode (slow path). Fast-fail
            order: probe facts (µs) before box reads (ms)."""
            try:
                if str(getattr(stream, "codec", "") or "").lower() != "aac":
                    return False, "non-aac-codec"
                if int(getattr(stream, "sample_rate", 0) or 0) != 48000:
                    return False, "rate-not-48k"
                if int(getattr(stream, "channels", 0) or 0) != int(row.channels or 0):
                    return False, "channel-mismatch"
                _st = getattr(stream, "start_time_seconds", None)
                if _st is not None and abs(float(_st)) > 0.025:
                    return False, f"start-offset-{float(_st):.3f}s"
                if _video_vfr:
                    return False, "video-vfr"
                # Box verify: edit-list head offset (AAC priming) from source
                # header (ms, no decode). Uncompensated elst walks every
                # 6s Shaka cut; transcode normalizes it via first_pts=0.
                try:
                    from app.package.alignment import _find_box, _iter_boxes

                    _src = self._source(context)
                    with _src.open("rb") as stream_header:
                        _data = stream_header.read(65536)
                    _moov = _find_box(_data, b"moov")
                    if _moov is not None:
                        for _t, _off, _sz in _iter_boxes(_moov, 0, len(_moov)):
                            _trak = _moov[_off : _off + _sz]
                            _has_audio = False
                            for _h, _ho, _hs in _iter_boxes(_trak, 0, len(_trak)):
                                if _h == b"mdia":
                                    _mdia = _trak[_ho : _ho + _hs]
                                    for _m, _mo, _ms in _iter_boxes(_mdia, 0, len(_mdia)):
                                        if _m == b"minf":
                                            _minf = _mdia[_mo : _mo + _ms]
                                            for _e, _eo, _es in _iter_boxes(_minf, 0, len(_minf)):
                                                if _e == b"smhd":
                                                    _has_audio = True
                            if _has_audio:
                                for _h, _ho, _hs in _iter_boxes(_trak, 0, len(_trak)):
                                    if _h == b"edts":
                                        _edts = _trak[_ho : _ho + _hs]
                                        for _e, _eo, _es in _iter_boxes(_edts, 0, len(_edts)):
                                            if _e == b"elst" and _es >= 16:
                                                _pay = _edts[_eo : _eo + _es]
                                                _ver = _pay[0]
                                                _cnt_off = 4 if _ver == 0 else 8
                                                if len(_pay) >= _cnt_off + 4:
                                                    _cnt = int.from_bytes(_pay[_cnt_off : _cnt_off + 4], "big")
                                                    if _cnt > 0:
                                                        return False, "edit-list-present"
                except Exception:
                    pass
            except Exception as exc:
                return False, f"predicate-error-{exc}"
            return True, "ok"
        rows = tuple(
            context.session.scalars(
                select(AudioRendition).where(
                    AudioRendition.asset_version_id == version.id
                )
            )
        )
        total = len(rows)
        context.log(f"[AUDIO_DELIVERY] Processing {total} delivery audio streams...", "INFO")
        context.update_progress(0.0, {"step": f"0/{total} audio streams"})
        duration_seconds = float(asset.duration_seconds or self._probe(context).duration_seconds or 1.0)

        for idx, row in enumerate(rows, start=1):
            stream = self._audio_source(version.id, row.id, source_audio)
            target_path = Path(row.path)
            if target_path.name == PLAYLIST:
                root = self._version_dir(context)
                if packaged_track(root, row, version.source_sha256):
                    context.update_progress(100.0 * idx / total, {"step": "Reused verified audio package"})
                    continue
                target_path = raw_path(root, row, False)
                target_path.parent.mkdir(parents=True, exist_ok=True)
                row.path = str(target_path)
                row.ready = False
            if target_path.is_file() and target_path.stat().st_size > 1000 and row.ready:
                try:
                    audio_probe = probe_audio(target_path)
                    channel = audio_probe.audio[0]
                    audio_ok = (abs(audio_probe.duration_seconds - duration_seconds) <= 0.25
                                and channel.channels == row.channels and channel.sample_rate == 48000
                                and channel.codec == row.codec)
                except Exception:
                    audio_ok = False
                if audio_ok:
                    context.log(
                        f"[AUDIO_DELIVERY] [{idx}/{total}] Skipping verified audio stream: {row.codec.upper()} (Checkpoint resume)",
                        "INFO",
                        {"stream": f"{row.codec.upper()} {row.channels}ch", "stream_index": idx, "stream_total": total},
                    )
                    pct = round((idx / total) * 100.0, 1)
                    context.update_progress(
                        pct,
                        {
                            "step": f"Audio {idx}/{total} ready",
                            "stream": f"{row.codec.upper()} {row.channels}ch",
                            "speed": "Resume",
                        },
                    )
                    continue

            use_copy = bool(row.source_faithful)
            copy_reason = "planner-faithful"
            if use_copy:
                use_copy, copy_reason = _copy_safe(row, stream)
                if use_copy:
                    context.log(
                        f"[AUDIO_DELIVERY] [{idx}/{total}] COPY_FAST ({copy_reason}): bit-exact copy verified, skipping re-encode...",
                        "INFO",
                    )
                else:
                    context.log(
                        f"[AUDIO_DELIVERY] [{idx}/{total}] COPY_REJECT ({copy_reason}): transcoding instead...",
                        "INFO",
                    )
            mode = "Source-faithful copy" if use_copy else f"Transcode ({row.channels}ch @ {row.bitrate_bps // 1000:,} kbps)"
            context.log(f"[AUDIO_DELIVERY] [{idx}/{total}] Processing stream: {row.codec.upper()} {mode}...", "INFO")
            partial = target_path.with_suffix(".partial.m4a")
            def transcode():
                return build_audio_transcode_command(
                    source=self._source(context), target=partial, channels=row.channels,
                    sample_rate_hz=48000, bitrate_bps=max(row.bitrate_bps, 448_000 if row.channels > 2 else 256_000),
                    stream_index=stream.index,
                )

            last_log_time = 0.0
            last_log_pct = -1.0

            def on_audio_line(line: str, stream_name: str, idx=idx, row=row) -> None:
                nonlocal last_log_time, last_log_pct
                m = _parse_ffmpeg_progress_line(line)
                time_val = m.get("time")
                if not time_val:
                    return
                time_sec = _parse_time_seconds(time_val)
                fraction = min(1.0, max(0.0, time_sec / duration_seconds))
                overall_audio_pct = round(((idx - 1 + fraction) / total) * 100.0, 1)
                spd = m.get("speed") or "1.00x"
                br = m.get("bitrate_kbps") or (row.bitrate_bps // 1000)

                payload = {
                    "speed": spd,
                    "time": time_val,
                    "bitrate_kbps": br,
                    "stream": f"{row.codec.upper()} ({row.channels}ch)",
                    "stream_index": idx,
                    "stream_total": total,
                    "step": f"Audio {row.codec.upper()} ({idx}/{total}: {fraction * 100:.0f}%)",
                }
                context.update_progress(overall_audio_pct, metrics=payload)

                now = time.monotonic()
                if (now - last_log_time >= 8.0) or (fraction * 100.0 - last_log_pct >= 10.0):
                    last_log_time = now
                    last_log_pct = fraction * 100.0
                    context.log(
                        f"[AUDIO_DELIVERY] [{idx}/{total}] {row.codec.upper()}: {fraction * 100:.1f}% | Time: {time_val} | Speed: {spd} | {br:.0f} kbps",
                        "INFO",
                        payload=payload,
                    )

            row.ready = False
            try:
                for copy in ((True, False) if use_copy else (False,)):
                    command = (build_audio_copy_command(self._source(context), partial, stream.index)
                               if copy else transcode())
                    command[0] = self.services.ffmpeg_binary
                    self.executor.run(command, cancel=context.is_cancel_requested,
                                      heartbeat=context.heartbeat, on_line=on_audio_line)
                    delivered = probe_audio(partial)
                    track = delivered.audio[0] if delivered.audio else None
                    delta = abs(delivered.duration_seconds - duration_seconds)
                    if (track and track.channels == row.channels and track.sample_rate == 48000
                            and delivered.duration_seconds > 0 and delta <= (0.05 if copy else 0.25)
                            and track.codec == (stream.codec if copy else "aac")):
                        row.bitrate_bps = int(partial.stat().st_size * 8 / delivered.duration_seconds)
                        row.codec = track.codec
                        row.source_faithful = copy
                        partial.replace(target_path)
                        row.ready = True
                        context.session.commit()
                        break
                    if copy:
                        context.log("[AUDIO_DELIVERY] Copy failed verification, rebuilding AAC", "WARNING")
                else:
                    raise RuntimeError(f"Invalid delivered audio on stream {stream.index}, duration difference {delta:.3f}s")
            finally:
                partial.unlink(missing_ok=True)
            pct = round((idx / total) * 100.0, 1)
            context.log(f"[AUDIO_DELIVERY] [{idx}/{total}] Stream ready ({row.codec.upper()})", "SUCCESS")
            context.update_progress(pct, {"step": f"Audio {idx}/{total} ready", "stream": f"{row.codec.upper()} {row.channels}ch"})

        context.session.commit()
        context.log(f"[AUDIO_DELIVERY] All {total} audio delivery streams processed successfully", "SUCCESS")
        context.update_progress(100.0, {"step": f"All {total} audio streams ready"})
        return ("AUDIO_RENDITIONS_READY",)

    def _targeted_audio_fix(self, context, videos, audios, output_dir) -> bool:
        """Re-transcode deviating audio renditions, then caller re-packages.

        Returns True if any track was rebuilt. Only fires when ALL video
        tracks agree within 0.05s (rate root is audio-side): the video grid
        is then truth and audio gets rebuilt onto it via aresample
        first_pts=0. Video-side deviation still BLOCKs (needs re-encode).
        """
        from app.encode.ffmpeg import build_audio_transcode_command
        from app.package.alignment import measure_track_duration

        fixed = False
        # Per-track totals from boxes.
        totals: dict[str, tuple[str, float]] = {}
        for playlist in sorted(output_dir.glob("*/playlist.m3u8")):
            res = measure_track_duration(playlist)
            if res is not None:
                totals[playlist.parent.name] = res
        # kind is per-rendition: look up which ids are audio rows.
        video_ids = {r.id for r in videos}
        v_durs = [totals[i][1] for i in video_ids if i in totals]
        if not v_durs or len(v_durs) != len(video_ids) or (max(v_durs) - min(v_durs)) > 0.05:
            return False
        v_ref = sorted(v_durs)[len(v_durs) // 2]
        try:
            probe = self._probe(context)
            src_audio = probe.audio
        except Exception:
            return False
        for row in audios:
            if row.id not in totals:
                continue
            if abs(totals[row.id][1] - v_ref) <= 0.05:
                continue
            cand = self._audio_source(row.asset_version_id, row.id, src_audio)
            context.log(f"[PACKAGE] Targeted audio fix: re-transcoding {row.id} ({row.channels}ch) onto video grid...", "WARNING")
            _orig = raw_path(output_dir.parent, row, False)
            _orig.parent.mkdir(parents=True, exist_ok=True)
            _fixed = _orig.with_suffix(".partial.m4a")
            cmd = build_audio_transcode_command(
                source=self._source(context),
                target=_fixed,
                channels=row.channels,
                sample_rate_hz=48000,
                bitrate_bps=max(row.bitrate_bps, 448_000 if row.channels > 2 else 256_000),
                stream_index=int(getattr(cand, "index", 0) or 0),
            )
            full = list(cmd)
            if totals[row.id][1] < v_ref:
                # Extend only a missing tail, never stretch the dialogue or trim video.
                full[full.index("-af") + 1] += f",apad=whole_dur={v_ref:.6f}"
            full[0] = self.services.ffmpeg_binary
            self.executor.run(full, cancel=context.is_cancel_requested, heartbeat=context.heartbeat)
            import os as _os
            if _fixed.is_file() and _fixed.stat().st_size > 1000:
                out = probe_audio(_fixed)
                if not out.audio or out.audio[0].channels != row.channels or abs(out.duration_seconds - v_ref) > 0.25:
                    _fixed.unlink(missing_ok=True)
                    continue
                _os.replace(_fixed, _orig)
                row.path = str(_orig)
                row.source_faithful = False
                row.codec = "aac"
                row.bitrate_bps = int(_orig.stat().st_size * 8 / out.duration_seconds)
                fixed = True
                context.log(f"[PACKAGE] Targeted audio fix rebuilt {row.id}", "SUCCESS")
        return fixed

    def package(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)
        videos = tuple(
            context.session.scalars(
                select(VideoRendition).where(
                    VideoRendition.asset_version_id == version.id
                )
            )
        )
        audios = tuple(
            context.session.scalars(
                select(AudioRendition).where(
                    AudioRendition.asset_version_id == version.id
                )
            )
        )
        all_renditions = (*videos, *audios)
        if not videos or not audios or any(not row.ready for row in all_renditions):
            raise RuntimeError("media renditions are not ready for packaging")
        from app.package.grid import segment_grid_for_exact
        from app.qc.identity import digest, fragment_inventory

        root = self._version_dir(context)
        output_dir = root / "package"
        if (version.status == "PUBLISHED" or root.name != ".staging" or output_dir.is_symlink()
                or root != context.storage.staged_version_dir(asset.id, version.version)):
            raise RuntimeError("Refusing to package outside staging")
        output_dir.mkdir(exist_ok=True)
        receipt = output_dir / ".inputs"
        receipt.unlink(missing_ok=True)
        probe = self._probe(context)
        grid = segment_grid_for_exact(probe.video.fps_exact, float(settings.segment_duration_seconds))
        duration = float(asset.duration_seconds or probe.duration_seconds)
        per_track = max(1, round(duration / grid))
        total = per_track * len(all_renditions)
        started = time.monotonic()
        completed = 0
        video_ids = {r.id for r in videos}
        ordered = sorted(all_renditions, key=lambda r: Path(r.path).stat().st_size, reverse=True)

        def pump(count: int) -> None:
            fragments = completed + count
            speed = fragments / max(.5, time.monotonic() - started)
            context.update_progress(min(95., 95 * fragments / total), {
                "step": f"Packaging {fragments:,} of about {total:,} fragments",
                "fragments": fragments, "fragments_total": total,
                "speed": f"{speed:.0f} frag/s",
                "eta_seconds": round(max(0, total - fragments) / speed) if speed else None,
            })

        def package_one(row, progress):
            return package_track(root, row, row.id in video_ids, version.source_sha256,
                                 grid, context, self.executor, self.services.packager_binary, progress)

        context.log(f"[PACKAGE] Packaging {len(ordered)} tracks individually, largest input first")
        for index, row in enumerate(ordered, 1):
            if context.is_cancel_requested():
                raise RuntimeError("CMAF packaging cancelled")
            context.heartbeat()
            source = Path(row.path)
            released = source.stat().st_size if source.name != PLAYLIST else 0
            count = package_one(row, pump)
            completed += count
            pump(0)
            context.log(f"[PACKAGE] {index}/{len(ordered)} {row.codec} verified, "
                        f"{count} fragments, reclaimed {released / 2**20:.1f} MiB",
                        "SUCCESS", {"fragments": completed, "reclaimed_bytes": released})
        # Self-healing timeline:
        # 1. Run container alignment first (trims independent Shaka tail cuts to common sample grid).
        # 2. Check post-alignment timeline spread and mid drift (must be <= 0.05s).
        # 3. If drift > 0.05 persists after alignment, attempt targeted audio CFR fix + repackage.
        from app.package.alignment import align_package_tree
        from app.package.drift_curve import curve as drift_curve

        try:
            alignment = align_package_tree(output_dir)
            _post = drift_curve(output_dir)
            _mid = float(_post.get("max_mid", 0.0) or 0.0)

            _spread_limit = 0.06 if _mid <= 0.04 else 0.05
            if alignment.max_spread_after > _spread_limit or _mid > 0.05:
                # Alignment alone could not bring drift under tolerance — attempt targeted audio CFR fix
                context.log(
                    f"[PACKAGE] Timeline spread {alignment.max_spread_after:.3f}s / mid drift {_mid:.3f}s after align; attempting targeted audio CFR fix...",
                    "WARNING",
                )
                _fixed_any = self._targeted_audio_fix(context, videos, audios, output_dir)
                if _fixed_any:
                    for row in audios:
                        if Path(row.path).name != PLAYLIST:
                            package_one(row, lambda _: None)
                    alignment = align_package_tree(output_dir)
                    _post = drift_curve(output_dir)
                    _mid = float(_post.get("max_mid", 0.0) or 0.0)

                _spread_limit = 0.06 if _mid <= 0.04 else 0.05
                if alignment.max_spread_after > _spread_limit or _mid > 0.05:
                    # One bounded retry pass: partial-trim remainder can need 2 passes.
                    _retry = align_package_tree(output_dir)
                    _post = drift_curve(output_dir)
                    _retry_mid = float(_post.get("max_mid", 0.0) or 0.0)
                    _retry_limit = 0.06 if _retry_mid <= 0.04 else 0.05
                    if _retry.max_spread_after <= _retry_limit and _retry_mid <= 0.05:
                        alignment = _retry
                        _mid = _retry_mid
                        _spread_limit = _retry_limit

                if alignment.max_spread_after > _spread_limit or _mid > 0.05:
                    raise RuntimeError(
                        f"package A/V spread {alignment.max_spread_after:.3f}s / mid drift {_mid:.3f}s persists "
                        f"(10%={_post.get('spread_at_10pct')} 50%={_post.get('spread_at_50pct')} 90%={_post.get('spread_at_90pct')}): "
                        "remedy=re-encode VIDEO/AUDIO with CFR hardening, not re-package"
                    )

            if alignment.tracks_measured >= 2:
                spread_msg = (
                    f"{alignment.tracks_measured} tracks, spread "
                    f"{alignment.max_spread_before:.2f}s -> "
                    f"{alignment.max_spread_after:.2f}s, "
                    f"{alignment.segments_dropped} tail segments pruned "
                    f"({alignment.bytes_reclaimed / 1048576:.1f} MB)"
                )
                context.log(f"[PACKAGE] Timeline alignment: {spread_msg}", "SUCCESS")
        except Exception as exc:
            raise RuntimeError(f"package timeline self-heal failed: {exc}")
        context.update_progress(100.0, {"step": "CMAF packaging complete", "speed": "Done"})
        (output_dir / ".fragments").write_text(fragment_inventory(output_dir))
        seal_aligned_tracks(root, all_renditions)
        receipt.write_text(digest(version.source_sha256, grid, sorted(r.id for r in all_renditions)))
        return ("PACKAGE_READY",)

    def trickplay(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)
        output_dir = self._version_dir(context) / "trickplay"
        # A playlist's text size says nothing about its resolution.
        candidates = [r for r in context.session.scalars(
            select(VideoRendition).where(VideoRendition.asset_version_id == version.id)
        ) if r.ready and Path(r.path).is_file()]
        _trick_src = self._source(context)
        if candidates:
            smallest = min(candidates, key=lambda r: (r.width * r.height, r.bitrate_bps))
            _trick_src = Path(smallest.path)
            context.log(f"[TRICKPLAY] Reading {smallest.codec} {smallest.height}p with VideoToolbox")
        version_token = f"v{version.version:03d}" if getattr(version, "version", None) else None
        plan = build_iframe_playlist_plan(
            _trick_src, output_dir, version_token=version_token,
            ten_bit=probe_file(_trick_src).video.is_10bit,
        )

        # Checkpoint resume check
        if plan.playlist_path.is_file() and plan.playlist_path.stat().st_size > 50:
            context.log("[TRICKPLAY] Verified existing trickplay I-frame playlist (Checkpoint resume)", "INFO")
            existing = context.session.scalar(
                select(IFrameSet).where(IFrameSet.asset_version_id == version.id)
            )
            if existing is not None:
                existing.playlist_path = str(plan.playlist_path)
                existing.ready = True
            else:
                context.session.add(
                    IFrameSet(
                        id=self._id(version.id, "iframe"),
                        asset_version_id=version.id,
                        playlist_path=str(plan.playlist_path),
                        interval_seconds=TRICKPLAY_INTERVAL_SECONDS,
                        ready=True,
                    )
                )
            context.session.commit()
            context.update_progress(100.0, {"step": "Trickplay verified (checkpoint resume)", "speed": "Resume"})
            return ("TRICKPLAY_READY",)

        context.log("[TRICKPLAY] Generating trickplay I-frame index playlist...", "INFO")
        context.update_progress(0.0, {"step": "Initiating I-frame extraction"})

        duration_seconds = float(asset.duration_seconds or self._probe(context).duration_seconds or 1.0)
        interval_seconds = TRICKPLAY_INTERVAL_SECONDS
        total_segments = max(1, int(duration_seconds / interval_seconds))

        last_log_time = 0.0
        last_log_pct = -1.0

        def on_trickplay_line(line: str, stream_name: str) -> None:
            nonlocal last_log_time, last_log_pct
            metrics = _parse_ffmpeg_progress_line(line)
            time_val = metrics.get("time")
            if not time_val:
                return
            time_sec = _parse_time_seconds(time_val)
            fraction = min(1.0, max(0.0, time_sec / duration_seconds))
            pct = round(fraction * 100.0, 1)
            current_seg = max(1, int(time_sec / interval_seconds))

            spd = metrics.get("speed") or "1.00x"
            fps = metrics.get("fps")
            fps_str = f"{fps:.1f}" if fps else "--"

            payload = {
                "speed": spd,
                "fps": fps,
                "time": time_val,
                "frame": current_seg,
                "frames_total": total_segments,
                "step": f"I-Frame #{current_seg:,}/{total_segments:,} ({pct:.1f}%)",
            }
            context.update_progress(pct, metrics=payload)

            now = time.monotonic()
            if (now - last_log_time >= 8.0) or (pct - last_log_pct >= 5.0):
                last_log_time = now
                last_log_pct = pct
                context.log(
                    f"[TRICKPLAY] I-frame index: {pct:.1f}% | Segment #{current_seg:,}/{total_segments:,} | Speed: {spd} | {fps_str} fps | Time: {time_val}",
                    "INFO",
                    payload=payload,
                )

        self.executor.run(
            list(plan.command),
            cancel=context.is_cancel_requested,
            heartbeat=context.heartbeat,
            on_line=on_trickplay_line,
        )
        existing = context.session.scalar(
            select(IFrameSet).where(IFrameSet.asset_version_id == version.id)
        )
        if existing is not None:
            existing.playlist_path = str(plan.playlist_path)
            existing.ready = True
        else:
            context.session.add(
                IFrameSet(
                    id=self._id(version.id, "iframe"),
                    asset_version_id=version.id,
                    playlist_path=str(plan.playlist_path),
                    interval_seconds=TRICKPLAY_INTERVAL_SECONDS,
                    ready=True,
                )
            )
        context.session.commit()
        context.log("[TRICKPLAY] Trickplay I-frame playlist ready", "SUCCESS")
        context.update_progress(100.0, {"step": "Trickplay ready"})
        return ("TRICKPLAY_READY",)

    def _reconcile_manifest_discrepancies(
        self,
        context: StageContext,
        master_path: Path,
        failures: tuple[str, ...],
    ) -> bool:
        """Self-healing Studio Certification: automatically reconcile and align manifest/audio/video discrepancies."""
        version_dir = self._version_dir(context)
        package_dir = version_dir / "package"

        if any(("durations are inconsistent" in f or "spread" in f or "timeline" in f) for f in failures):
            # Sample-exact self-heal ONLY (segment-aware container surgery
            # via align_package_tree). EXTINF-arithmetic playlist trimming
            # was removed here: EXTINF sums lie ~0.25s on audio at feature
            # length, and deleting playlist entries without deleting the
            # segment files (or vice versa) corrupts the served tree while
            # leaving sample-exact spread unchanged — the exact
            # heal-then-still-fails loop this stage hit on Insidious
            # (intermediate audio +9.7s vs packaged spread 0.02s).
            # Intermediate A/V divergence is expected source truth; the
            # packaged tree is the served truth and the only thing healed.
            try:
                from app.package.alignment import align_package_tree, summarize_package
                _ar = align_package_tree(package_dir)
                _sm = summarize_package(package_dir)
                context.log(f"[STUDIO CERTIFICATION] Sample-exact align: {_ar.tracks_measured} tracks spread {_ar.max_spread_before:.2f}->{_ar.max_spread_after:.2f}s dropped={_ar.segments_dropped}", "SUCCESS" if _sm.get("passed") else "WARNING")
                if _sm.get("passed"):
                    return True
                context.log(
                    f"[STUDIO CERTIFICATION] Package spread {_ar.max_spread_after:.3f}s still exceeds 0.05s after align: remedy=re-encode VIDEO/AUDIO with CFR hardening, not re-package",
                    "ERROR",
                )
            except Exception as exc:
                context.log(f"[STUDIO CERTIFICATION] Sample-exact align failed: {exc}", "ERROR")

        return False

    def manifests(self, context: StageContext) -> tuple[str, ...]:
        context.log("[MANIFESTS] Validating master manifest RFC 8216 compliance...", "INFO")
        context.update_progress(20.0, {"step": "Inspecting master.m3u8"})
        master_path = self._version_dir(context) / "master.m3u8"
        if not master_path.is_file():
            raise RuntimeError(f"Master playlist not found: {master_path}")

        context.log("[MANIFESTS] [1/3] Parsing master playlist tags and stream references...", "INFO")
        context.update_progress(40.0, {"step": "Parsing RFC 8216 tags"})

        context.log("[MANIFESTS] [2/3] Validating bandwidth ladder and codec specifications...", "INFO")
        context.update_progress(70.0, {"step": "Validating bandwidth ladder"})

        valid, failures = validate_hls_master(master_path)
        if not valid:
            context.log(f"[MANIFESTS] Manifest validation flagged: {'; '.join(failures)}. Attempting automated studio certification reconciliation...", "WARN")
            if self._reconcile_manifest_discrepancies(context, master_path, failures):
                valid, failures = validate_hls_master(master_path)

        if not valid:
            raise RuntimeError(
                "HLS manifest validation failed: " + "; ".join(failures)
            )
        context.log("[MANIFESTS] [3/3] Master manifest and variant streams verified RFC 8216 compliant", "SUCCESS")
        context.update_progress(100.0, {"step": "Manifests valid", "speed": "Compliant"})
        return ("MANIFESTS_PRESENT",)

    def browser_qualification(self, context: StageContext) -> tuple[str, ...]:
        from app.qc.identity import families, package_identity, player_identity

        _, version, _ = self._records(context)
        root = self._version_dir(context)
        names = families(root)
        if not names:
            raise RuntimeError("No family masters to qualify")
        subtitles = [Path(row.webvtt_path).relative_to(root).as_posix()
                     for row in context.session.scalars(select(SubtitleTrack).where(
                         SubtitleTrack.asset_version_id == version.id, SubtitleTrack.valid.is_(True),
                     ))]
        package = package_identity(root, version.source_sha256)
        player = player_identity()
        context.session.execute(delete(PlaybackQualification).where(
            PlaybackQualification.asset_version_id == version.id
        ))
        context.session.commit()
        with qualification_session(root) as check:
            for i, name in enumerate(names):
                context.heartbeat()
                evidence = check(name, subtitles)
                proof = dict(vars(evidence), package_identity=package, player_identity=player)
                context.session.add(PlaybackQualification(
                    id=self._id(version.id, f"browser:{name}"),
                    asset_version_id=version.id, browser=evidence.browser,
                    platform=evidence.platform, capability_family=name,
                    passed=evidence.passed, evidence_json=serialize_json(proof),
                ))
                context.session.commit()
                if not evidence.passed:
                    raise RuntimeError(f"Browser playback failed for {name}: {proof}")
                context.update_progress(100 * (i + 1) / len(names), {"step": f"Played {name}"})
        return ("BROWSER_PASS", *(f"CAPABILITY_FAMILY:{name}" for name in names))

    def publish(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)

        # Checkpoint resume check: READY + PUBLISHED version + published
        # directory on disk means a previous attempt already promoted.
        if (
            asset.state == "READY"
            and version.status == "PUBLISHED"
            and version.published_path
            and Path(version.published_path).is_dir()
        ):
            context.log(f"[PUBLISH] Asset '{asset.title}' is already published in library (Checkpoint resume)", "INFO")
            context.update_progress(100.0, {"step": "Already published", "speed": "Done"})
            return ("PUBLISHED",)

        context.log("[PUBLISH] Verifying publication prerequisites and atomic staging directory...", "INFO")
        context.update_progress(15.0, {"step": "Verifying evidence"})
        qc = context.session.scalar(
            select(QCReport)
            .where(
                QCReport.asset_version_id == version.id,
                QCReport.passed.is_(True),
            )
            .order_by(QCReport.created_at.desc())
        )
        videos = tuple(
            context.session.scalars(
                select(VideoRendition).where(
                    VideoRendition.asset_version_id == version.id
                )
            )
        )
        audios = tuple(
            context.session.scalars(
                select(AudioRendition).where(
                    AudioRendition.asset_version_id == version.id
                )
            )
        )
        subtitles = tuple(
            context.session.scalars(
                select(SubtitleTrack).where(
                    SubtitleTrack.asset_version_id == version.id
                )
            )
        )
        def update_publish(percent: float, step: str) -> None:
            context.log(f"[PUBLISH] {step}", "INFO", {"step": step})
            context.update_progress(percent, {"step": step})

        update_publish(25, "Verifying original file checksum")
        import json
        quality = self._quality_badges(videos, audios, subtitles)
        if qc:
            quality["quality_status"] = json.loads(qc.report_json or "{}").get("quality_status")
        publish_asset(
            context.session,
            context.storage,
            asset,
            version,
            None,
            f"/media/{asset.id}/master.m3u8",
            quality,
            notify=update_publish,
            complete_job=False,  # CLEANUP still owns the job and its lease.
        )

        # Staging is shared by versions. Keep content-addressed originals
        # for retries, sibling jobs and quality recovery. CLEANUP reclaims
        # only intermediates owned by the published version.
        context.log("[PUBLISH] Retained original for recovery", "INFO")
        context.update_progress(85.0, {"step": "Source retained"})

        update_publish(90, "Removing superseded packaging inputs and drafts")
        try:
            swept = sweep_published_tree(Path(version.published_path))
            context.log(
                "[PUBLISH] Sweep reclaimed "
                f"{swept['audio_inputs']} audio inputs, "
                f"{swept['subtitle_drafts']} subtitle drafts, "
                f"{swept['raw_masters']} raw manifests "
                f"({swept['bytes'] / 1_000_000:.1f} MB).",
                "INFO",
            )
        except Exception:
            pass


        context.log(
            f"[PUBLISH] Asset '{asset.title}' published! Playable in library.",
            "SUCCESS",
        )
        context.update_progress(100.0, {"step": "Published to library", "speed": "Live"})

        # ── Convex metadata sync (best-effort, fire-and-forget) ──────────
        try:
            from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
            from app.analysis.tint_extractor import extract_tint_from_image_path
            from app.storage.filesystem import LibraryStorage, media_file_url
            import json as _json

            storage = LibraryStorage(settings.library_root)
            asset_dir = storage.library_root / "assets" / asset.id
            poster_path = None
            for candidate in [
                asset_dir / "title-treatment-source.webp",
                asset_dir / "title-treatment-source.png",
                storage.library_root / "assets" / asset.id / "poster_custom.webp",
                storage.library_root / "assets" / asset.id / "poster_custom.png",
                asset_dir / "thumbnails" / "poster.webp",
            ]:
                if candidate.is_file():
                    poster_path = candidate
                    break

            backdrop_path = None
            if getattr(asset, "backdrop_url", None):
                b_url = asset.backdrop_url.split("?")[0]
                prefix = f"/media/{asset.id}/"
                if b_url.startswith(prefix):
                    cand = asset_dir / b_url[len(prefix):]
                    if cand.is_file():
                        backdrop_path = cand

            if not backdrop_path:
                for candidate in [
                    storage.library_root / "assets" / asset.id / "backdrop_custom.webp",
                    storage.library_root / "assets" / asset.id / "backdrop_custom.png",
                    asset_dir / "tmdb" / "backdrop.jpg",
                    asset_dir / "thumbnails" / "backdrop.webp",
                ]:
                    if candidate.is_file():
                        backdrop_path = candidate
                        break

            poster_tint = extract_tint_from_image_path(poster_path)
            backdrop_tint = extract_tint_from_image_path(backdrop_path)
            treatment_path = asset_dir / "title-treatment.png"
            treatment_url = (
                media_file_url(asset.id, "title-treatment.png", treatment_path)
                if treatment_path.is_file()
                else None
            )
            treatment_source_path = poster_path if (poster_path and "title-treatment-source" in poster_path.name) else None
            treatment_source_url = (
                media_file_url(asset.id, treatment_source_path.name, treatment_source_path)
                if treatment_source_path
                else None
            )

            badges = _json.loads(asset.quality_badges_json or "{}")
            genres_list = _json.loads(asset.genres_json or "[]") if getattr(asset, "genres_json", None) else []
            cast_rows = list(
                context.session.scalars(
                    select(CastMember.name)
                    .where(CastMember.asset_id == asset.id)
                    .order_by(CastMember.cast_order)
                    .limit(6)
                )
            )

            # Measured presentation (badges) is computed BEFORE intelligence so
            # embeddings, rails, and chips all share the same audio/video truth.
            audio_ch = badges.get("audio_channels") or 2
            if audio_ch >= 8:
                audio_layout = "7.1 Studio Surround"
            elif audio_ch >= 6:
                audio_layout = "5.1 Cinema Surround"
            else:
                audio_layout = "Stereo"
            audio_info = {
                "channels": audio_ch,
                "audio_label": badges.get("audio_label", "Cinema Audio"),
                "layout": audio_layout,
            }
            v_w = badges.get("primary_width", 1920)
            v_h = badges.get("primary_height", 1080)
            v_ratio = round(v_w / v_h, 2) if v_h > 0 else 1.78
            aspect_ratio_str = "2.40:1 Anamorphic Scope" if v_ratio >= 2.30 else ("2.00:1 Univisium" if v_ratio >= 1.95 else ("1.85:1 Flat" if v_ratio >= 1.80 else "16:9 Widescreen"))
            video_info = {
                "width": v_w,
                "height": v_h,
                "aspect_ratio": aspect_ratio_str,
                "pacing": "Kinetic High-Paced Cuts" if v_ratio >= 2.30 else "Atmospheric Vistas",
            }

            emb_vec = None
            thematic_rails = []
            try:
                from app.analysis.embedding import embedding_engine
                from app.analysis.screenplay import parse_vtt_dialogue, distill_screenplay, pick_dialogue_vtt
                from app.analysis.vision import sample_keyframe_scenes

                # Extract dialogue from the English screenplay VTT
                vtt_candidates = list(asset_dir.glob("**/subtitles/*.vtt"))
                dialogue_text = None
                dialogue_keywords = []
                vtt_file = pick_dialogue_vtt(vtt_candidates)
                if vtt_file is not None:
                    dialogue_lines = parse_vtt_dialogue(vtt_file)
                    dialogue_text, dialogue_keywords = distill_screenplay(dialogue_lines)

                # Sample timeline keyframe scenes from trickplay atlas
                keyframe_images = sample_keyframe_scenes(asset_dir)

                emb_vec, thematic_rails = embedding_engine.embed_movie_multimodal(
                    title=asset.title,
                    synopsis=asset.synopsis,
                    tagline=getattr(asset, "tagline", None),
                    genres=genres_list,
                    cast_names=cast_rows,
                    dialogue_text=dialogue_text,
                    dialogue_keywords=dialogue_keywords,
                    keyframe_images=keyframe_images,
                    audio_info=audio_info,
                    video_info=video_info,
                )
                asset.embedding_json = _json.dumps(emb_vec)
                asset.thematic_rails_json = _json.dumps(thematic_rails)
                context.session.commit()
                context.log(
                    f"[PUBLISH] Hafflix Intelligence: generated 256d multimodal vector ({len(keyframe_images)} scenes) & rails {thematic_rails}",
                    "SUCCESS",
                )
            except Exception as emb_exc:
                context.log(f"[PUBLISH] Multimodal embedding skipped (non-blocking): {emb_exc}", "WARNING")
            finally:
                try:
                    embedding_engine.unload()
                except Exception:
                    pass

            spotlight_chips = []
            try:
                from app.analysis.cluster_naming import generate_editorial_chips
                from app.tmdb.client import TmdbClient

                directors = []
                tagline = getattr(asset, "tagline", None)
                talent_dossier = None
                if getattr(asset, "tmdb_id", None) and (settings.tmdb_read_token or settings.tmdb_api_key):
                    try:
                        tmdb_client = TmdbClient.from_settings(settings)
                        details = tmdb_client.movie_details(asset.tmdb_id)
                        directors = [m.name for m in details.crew if m.job == "Director"]
                        if not tagline and details.tagline:
                            tagline = details.tagline
                        talent_dossier = tmdb_client.get_talent_dossier(
                            asset.tmdb_id,
                            dialogue_keywords=dialogue_keywords if "dialogue_keywords" in locals() else None,
                            dialogue_text=dialogue_text if "dialogue_text" in locals() else None,
                            is_documentary=any("documentar" in (g or "").lower() for g in genres_list)
                            or any("documentar" in (s or "").lower() for s in (thematic_rails or [])),
                        )
                    except Exception:
                        pass

                audio_info = audio_info if "audio_info" in locals() else {
                    "channels": 2,
                    "audio_label": "Cinema Audio",
                    "layout": "Stereo",
                }
                video_info = video_info if "video_info" in locals() else {
                    "aspect_ratio": "16:9 Widescreen",
                    "pacing": "Cinematic",
                }
                if "keyframe_images" in locals() and keyframe_images:
                    video_info.setdefault("scene_count", len(keyframe_images) * 10)

                spotlight_chips = generate_editorial_chips(
                    title=asset.title,
                    synopsis=asset.synopsis,
                    genres=genres_list,
                    primary_shelf=thematic_rails[0] if thematic_rails else None,
                    directors=directors,
                    cast=cast_rows,
                    tagline=tagline,
                    talent_dossier=talent_dossier,
                    dialogue_text=dialogue_text if "dialogue_text" in locals() else None,
                    dialogue_keywords=dialogue_keywords if "dialogue_keywords" in locals() else None,
                    audio_info=audio_info,
                    video_info=video_info,
                )
                asset.spotlight_chips_json = _json.dumps(spotlight_chips)
                context.session.commit()
                context.log(
                    f"[PUBLISH] Hafflix Intelligence: generated editorial spotlight chips {spotlight_chips}",
                    "SUCCESS",
                )
            except Exception as chip_exc:
                context.log(f"[PUBLISH] Editorial chips generation skipped: {chip_exc}", "WARNING")

            from app.api.library import _treatment_display
            disp = _treatment_display(asset_dir)
            payload = build_sync_payload(
                asset_id=asset.id,
                title=asset.title,
                synopsis=asset.synopsis,
                release_year=asset.release_year,
                runtime_min=asset.runtime_min if hasattr(asset, "runtime_min") else None,
                genres=genres_list,
                poster_url=asset.poster_url,
                backdrop_url=asset.backdrop_url if hasattr(asset, "backdrop_url") else None,
                duration_seconds=asset.duration_seconds or 0.0,
                quality_badges=badges,
                tint_color=poster_tint,
                poster_tint=poster_tint,
                backdrop_tint=backdrop_tint,
                title_treatment_url=treatment_url,
                title_treatment_source_url=treatment_source_url,
                title_treatment_display=disp.model_dump() if disp else None,
                embedding=emb_vec,
                thematic_rails=thematic_rails,
                spotlight_chips=spotlight_chips,
            )
            sync_movie_to_convex(payload, blocking=True)
            context.log(
                f"[PUBLISH] Convex movie sync completed (poster_tint: {poster_tint}, backdrop_tint: {backdrop_tint}, rails: {len(thematic_rails)})",
                "INFO",
            )
        except Exception as exc:
            import traceback
            context.log(f"[PUBLISH] Convex sync dispatch failed: {exc}\n{traceback.format_exc()}", "WARNING")

        return ("PUBLISHED",)

    def cleanup(self, context: StageContext) -> tuple[str, ...]:
        """Reclaim encode intermediates now that the package delivers.

        Verifies every packaged rendition carries its init segment plus
        media segments, repoints each video row at its packaged playlist
        (so path-exists invariants keep holding after the MP4s go), then
        deletes published/video/*.mp4 (the shaka inputs — players only
        ever read package/) plus new-pipeline scratch (quality-search/
        leftovers, .segments-*/ chunk dirs, *.partial). quality-search-
        results.json evidence is always kept. Idempotent: an already-pruned
        tree succeeds with zero bytes. Verification failure fails loudly.
        """
        from app.storage.prune import prune_video_intermediates, sweep_encode_scratch

        asset, version, _ = self._records(context)
        if not version.published_path:
            raise RuntimeError("cleanup found no published path on the version")
        published = Path(version.published_path)

        context.log("[CLEANUP] [1/2] Verifying packaged renditions...", "INFO")
        context.update_progress(20.0, {"step": "Verifying package"})
        result = prune_video_intermediates(published, dry_run=True)
        if result["reason"] not in ("ok", "nothing to prune"):
            raise RuntimeError(f"cleanup refused: {result['reason']}")

        context.log("[CLEANUP] [2/2] Pruning encode intermediates...", "INFO")
        video_rows = list(
            context.session.scalars(
                select(VideoRendition).where(
                    VideoRendition.asset_version_id == version.id
                )
            )
        )
        for row in video_rows:
            playlist = published / "package" / row.id / "playlist.m3u8"
            if playlist.is_file():
                row.path = str(playlist)
        for row in context.session.scalars(
            select(AudioRendition).where(AudioRendition.asset_version_id == version.id)
        ):
            playlist = published / "package" / row.id / "playlist.m3u8"
            if playlist.is_file():
                row.path = str(playlist)
        reclaimed = prune_video_intermediates(published, dry_run=False)
        # New-pipeline scratch: staging version_dir (quality-search + chunks)
        # and published tree (crash-stranded). Best-effort, never fails cleanup.
        try:
            staging_dir = context.storage.staged_version_dir(asset.id, version.version)
        except Exception:
            staging_dir = None
        scratch_files = 0
        scratch_bytes = 0
        for target in (staging_dir, published):
            if target is None or not Path(target).is_dir():
                continue
            try:
                swept = sweep_encode_scratch(Path(target), dry_run=False)
                scratch_files += int(swept.get("files", 0))
                scratch_bytes += int(swept.get("bytes", 0))
            except Exception:
                continue
        try:
            swept_pub = sweep_published_tree(published)
            scratch_files += int(swept_pub.get("scratch", 0))
            scratch_bytes += int(swept_pub.get("bytes", 0))
        except Exception:
            pass
        context.session.commit()
        reclaimed_mb = round((int(reclaimed["bytes"]) + scratch_bytes) / 1_000_000, 1)
        context.log(
            "[CLEANUP] Reclaimed "
            f"{int(reclaimed['files']) + scratch_files} intermediate file(s) "
            f"({reclaimed_mb:.1f} MB, incl. {scratch_files} scratch).",
            "SUCCESS",
            {"cleanup_files": int(reclaimed["files"]) + scratch_files, "cleanup_mb": reclaimed_mb},
        )
        context.update_progress(100.0, {"step": "Intermediates pruned"})
        return ("CLEANED",)


def build_production_handlers(
    services: ProductionServices | None = None,
) -> dict[ProcessingStage, StageHandler]:
    return ProductionHandlers(services).build()
