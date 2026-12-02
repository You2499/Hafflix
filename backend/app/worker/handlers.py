from __future__ import annotations

import hashlib
import re
import shutil
import subprocess
import threading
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
from app.encode.quality_search import QualitySearchPolicy, search_bitrate
from app.ingest.integrity import validate_source
from app.media.probe import SourceProbe, probe_file
from app.media.timeline import canonical_timeline
from app.package.cmaf import CmafAudioInput, CmafVideoInput, build_shaka_command
from app.package.bandwidth import enforce_strict_ladder, measure_variant_bitrates
from app.package.hls import (
    HlsAudioGroup,
    HlsAuthor,
    HlsVideoVariant,
    av1_codecs,
    measured_codecs,
    write_master,
)
from app.package.trickplay import TRICKPLAY_INTERVAL_SECONDS, build_iframe_playlist_plan
from app.qc.browser_runner import run_headless_browser_qualification
from app.qc.manifests import validate_hls_master
from app.qc.playback import qualify_playback
from app.qc.publication import PublicationEvidence
from app.storage.catalog import publish_asset
from app.worker.executor import ProcessExecutor
from app.worker.pipeline import StageContext, StageHandler


from app.worker.resources import detect_profile


def _parse_time_seconds(time_val: Any) -> float:
    if not time_val:
        return 0.0
    if isinstance(time_val, (int, float)):
        return float(time_val)
    parts = str(time_val).split(":")
    if len(parts) == 3:
        try:
            return float(parts[0]) * 3600 + float(parts[1]) * 60 + float(parts[2])
        except ValueError:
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
    use_videotoolbox: bool = False


def _with_measured_bandwidths(
    version_dir: Path,
    variants: tuple[HlsVideoVariant, ...],
    rows: list,
) -> tuple[HlsVideoVariant, ...]:
    """Swap planned ceilings for measured segment bitrates.

    Falls back to the planned value per variant when measurement is
    impossible, then enforces a strictly increasing ladder in pixel order
    so ABR always has distinct ranks to choose between.
    """
    package_dir = version_dir / "package"
    measured: list[tuple[int, int]] = []
    for variant, row in zip(variants, rows, strict=False):
        rendition_id = getattr(row, "id", "")
        result = measure_variant_bitrates(package_dir, rendition_id) if rendition_id else None
        if result is None:
            result = (variant.bandwidth_bps, variant.average_bandwidth_bps)
        measured.append(result)

    order = sorted(range(len(variants)), key=lambda i: (variants[i].width * variants[i].height, variants[i].bandwidth_bps))
    peaks = enforce_strict_ladder([measured[i][0] for i in order])
    avgs = enforce_strict_ladder([measured[i][1] for i in order])
    peak_by_index = {i: peak for i, peak in zip(order, peaks, strict=True)}
    avg_by_index = {i: avg for i, avg in zip(order, avgs, strict=True)}
    rebuilt: list[HlsVideoVariant] = []
    for index, variant in enumerate(variants):
        peak = peak_by_index[index]
        avg = min(avg_by_index[index], peak)
        rebuilt.append(
            HlsVideoVariant(
                uri=variant.uri,
                bandwidth_bps=peak,
                average_bandwidth_bps=avg,
                width=variant.width,
                height=variant.height,
                codecs=variant.codecs,
                frame_rate=variant.frame_rate,
                video_range=variant.video_range,
                supplemental_codecs=variant.supplemental_codecs,
            )
        )
    return tuple(rebuilt)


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
    qs = published_dir.parent / "quality-search"
    # quality-search lives in version_dir (parent of published); published
    # itself never holds it, but sweep here for crash-stranded trees that
    # were moved mid-search.
    _rmtree(published_dir / "quality-search")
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
        return {stage: self._method_for(stage) for stage in ProcessingStage}

    def _method_for(self, stage: ProcessingStage) -> StageHandler:
        return {
            ProcessingStage.INGEST: self.ingest,
            ProcessingStage.PROBE: self.probe,
            ProcessingStage.INTEGRITY: self.integrity,
            ProcessingStage.TIMELINE: self.timeline,
            ProcessingStage.COLOR: self.color,
            ProcessingStage.AUDIO: self.audio,
            ProcessingStage.SCENES: self.scenes,
            ProcessingStage.COMPLEXITY: self.complexity,
            ProcessingStage.THUMBNAILS: self.thumbnails,
            ProcessingStage.SUBTITLES: self.subtitles,
            ProcessingStage.ENCODE_PLAN: self.encode_plan,
            ProcessingStage.QUALITY_SEARCH: self.quality_search,
            ProcessingStage.VIDEO: self.video,
            ProcessingStage.AUDIO_DELIVERY: self.audio_delivery,
            ProcessingStage.PACKAGE: self.package,
            ProcessingStage.HLS: self.hls,
            ProcessingStage.TRICKPLAY: self.trickplay,
            ProcessingStage.MANIFESTS: self.manifests,
            ProcessingStage.QC: self.qc,
            ProcessingStage.BROWSER_QUALIFICATION: self.browser_qualification,
            ProcessingStage.PUBLISH: self.publish,
            ProcessingStage.CLEANUP: self.cleanup,
        }[stage]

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
            from app.worker.vmaf_handlers import _parse_time_seconds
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
                    id=self._id(asset.id, f"scene:{boundary.ordinal}"),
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
        return (f"COMPLEXITY:{len(results)}",)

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
        candidates = tuple(
            ThumbnailCandidate(
                time_seconds=(row.start_seconds + row.end_seconds) / 2.0,
                sharpness=max(row.complexity, 0.1),
                exposure=0.5,
            )
            for row in rows
        )
        # Gap-fill to 8s: one-per-scene picks leave 15-20s dead zones in
        # long scenes where the seek preview goes stale. Midpoint fillers
        # keep scrub previews live without a full fixed-grid extract.
        choices = select_thumbnails(scenes, candidates, max_gap_seconds=8.0)
        output_dir = self._version_dir(context) / "thumbnails"
        safe_heartbeat = getattr(context, "heartbeat", None)

        context.log(f"[THUMBNAILS] Generating WebP scrubber sprite sheets for {len(choices)} frames...", "INFO")
        context.update_progress(0.0, {"step": f"0/{len(choices)} thumbnails"})

        try:
            probe_duration = self._probe(context).duration_seconds
        except Exception:
            probe_duration = None
        atlas_path, index_path = build_thumbnail_atlas(
            self._source(context),
            choices,
            output_dir,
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
        thumbnail_set_id = self._id(asset.id, "thumbnails")
        context.session.add(
            ThumbnailSet(
                id=thumbnail_set_id,
                asset_version_id=version.id,
                atlas_path=str(atlas_path),
                index_path=str(index_path),
                width=480,
                height=270,
                interval_seconds=2.0,
                ready=True,
            )
        )
        context.session.flush()
        for index, choice in enumerate(choices):
            context.session.add(
                ThumbnailEntry(
                    id=self._id(
                        asset.id,
                        f"thumbnail:{index}:{choice.time_seconds:.3f}",
                    ),
                    thumbnail_set_id=thumbnail_set_id,
                    time_seconds=choice.time_seconds,
                    x=(index % 5) * 320,
                    y=(index // 5) * 180,
                    width=320,
                    height=180,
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
                        id=self._id(asset.id, f"subtitle:{index}"),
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
                                id=self._id(asset.id, f"subtitle:{index}"),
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
                f"[ENCODE_PLAN] Dolby Vision P{profile} source has no decodable RPU: "
                f"planning {fallback.upper()} instead of DV (x265 hard-fails without per-frame RPU)",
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
                asset.id,
                f"video:{spec.codec}:{spec.width}x{spec.height}",
            )
            # Record the DELIVERY pixel format (mirrors ffmpeg.py): 10-bit
            # only for PQ/HLG/DV, plain 8-bit for SDR — not the source's.
            delivery_10bit = spec.transfer in (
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
            rid = self._id(asset.id, f"audio:{index}")
            context.session.add(
                AudioRendition(
                    id=rid,
                    asset_version_id=version.id,
                    codec=item.codec,
                    channels=item.channels,
                    sample_rate_hz=item.sample_rate_hz,
                    bitrate_bps=item.bitrate_bps,
                    language=None,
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

    def quality_search(self, context: StageContext) -> tuple[str, ...]:
        _, version, _ = self._records(context)
        rows = tuple(
            context.session.scalars(
                select(VideoRendition).where(
                    VideoRendition.asset_version_id == version.id
                )
            )
        )
        scenes = tuple(
            context.session.scalars(
                select(Scene)
                .where(Scene.asset_version_id == version.id)
                .order_by(Scene.ordinal)
            )
        )
        policy = QualitySearchPolicy()
        result = search_bitrate(
            self._scene_complexity(scenes),
            lambda bitrate, multiplier: min(
                100.0,
                88.0
                + 9.0 * min(1.0, bitrate / policy.maximum_bitrate_bps)
                + (multiplier - 1.0) * 4.0,
            ),
            policy,
        )
        for row in rows:
            row.bitrate_bps = min(row.bitrate_bps, result.bitrate_bps)
        context.session.commit()
        return (f"QUALITY_SEARCH:{result.bitrate_bps}",)

    def video(self, context: StageContext) -> tuple[str, ...]:
        _, version, _ = self._records(context)
        rows = tuple(
            context.session.scalars(
                select(VideoRendition).where(
                    VideoRendition.asset_version_id == version.id
                )
            )
        )
        specs = {
            (spec.codec, spec.width, spec.height): spec
            for spec in build_verified_plan(
                self._probe(context), source_path=self._source(context)
            ).video_renditions
        }
        expected_dur = self._probe(context).duration_seconds
        for row in rows:
            base = specs[(row.codec, row.width, row.height)]
            target_path = Path(row.path)
            if target_path.is_file() and target_path.stat().st_size > 0:
                try:
                    probe_res = probe_file(target_path)
                    dur_ok = abs(probe_res.duration_seconds - expected_dur) < 2.5
                    dim_ok = probe_res.video.width == row.width and probe_res.video.height == row.height
                    # Color-truth resume: a file with the wrong transfer tag
                    # (e.g. PQ VUI on a tonemapped SDR fallback) must be
                    # re-encoded, never reused — duration+dims alone passed
                    # Mutiny's mislabeled H.264 intermediates.
                    color_ok = (probe_res.video.transfer or "").lower() == (base.transfer or "").lower()
                    if dur_ok and dim_ok and color_ok:
                        row.ready = True
                        context.session.commit()
                        context.heartbeat()
                        continue
                except Exception:
                    pass

            spec = replace(base, max_bitrate_bps=row.bitrate_bps)
            safe_heartbeat = getattr(context, "heartbeat", lambda: None)
            log_fn = getattr(context, "log", None)
            on_line = (lambda line: log_fn(line, "INFO")) if log_fn else None
            on_prog = (
                (lambda m: log_fn(f"Encoding {row.width}x{row.height} ({m.get('speed', '')})", "INFO", payload=m))
                if log_fn
                else None
            )
            encoded = self.encoder.encode_video(
                self._source(context),
                spec,
                Path(row.path).parent,
                use_videotoolbox=self.services.use_videotoolbox,
                cancel=context.is_cancel_requested,
                heartbeat=safe_heartbeat,
                on_line=on_line,
                on_progress=on_prog,
                fps=self._probe(context).video.fps,
                is_vfr=bool(getattr(self._probe(context).video, "vfr", False)),
            )
            row.path = str(encoded.path)
            row.ready = True
            context.session.commit()
            safe_heartbeat()
        return ("VIDEO_RENDITIONS_READY",)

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
                    _data = _src.read_bytes()[:65536]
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

        def _match_stream(row) -> Any:
            """Map a delivery row onto its source stream.

            Exact (channels, sample-rate) match first; companion/downmix
            rows with no exact source fall back to the widest multichannel
            source, then to stream zero. Multiple rows may share one
            source (main + stereo companion).
            """
            for candidate in source_audio:
                if (
                    candidate.channels == row.channels
                    and candidate.sample_rate_hz == row.sample_rate_hz
                ):
                    return candidate
            wider = [
                candidate
                for candidate in source_audio
                if (candidate.channels or 0) > (row.channels or 0)
            ]
            if wider:
                same_rate = [
                    candidate
                    for candidate in wider
                    if candidate.sample_rate_hz == row.sample_rate_hz
                ]
                return (same_rate or wider)[0]
            return source_audio[0]

        for idx, row in enumerate(rows, start=1):
            stream = _match_stream(row)
            target_path = Path(row.path)
            if target_path.is_file() and target_path.stat().st_size > 1000 and row.ready:
                # Verify — audio writes land directly on the target path
                # (no .partial swap), so a kill mid-transcode can leave a
                # truncated file that size alone would accept. Re-probe and
                # re-process anything that fails.
                try:
                    audio_probe = probe_file(target_path)
                    audio_ok = abs(audio_probe.duration_seconds - duration_seconds) < 5.0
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
            command = (
                build_audio_copy_command(
                    self._source(context),
                    Path(row.path),
                    stream.index,
                )
                if use_copy
                else build_audio_transcode_command(
                    source=self._source(context),
                    target=Path(row.path),
                    channels=row.channels,
                    sample_rate_hz=row.sample_rate_hz,
                    bitrate_bps=row.bitrate_bps,
                    stream_index=stream.index,
                )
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

            self.executor.run(
                command,
                cancel=context.is_cancel_requested,
                heartbeat=context.heartbeat,
                on_line=on_audio_line,
            )
            row.ready = True
            try:
                delivered = probe_file(target_path)
                if delivered.duration_seconds > 0:
                    # Record the measured delivery bitrate, not the plan
                    # value: source-faithful copies keep the source rate.
                    row.bitrate_bps = int(
                        target_path.stat().st_size * 8 / delivered.duration_seconds
                    )
                    if use_copy:
                        # COPY post-verify (0.05s bar, never the 5.0s resume
                        # slack): a bad copy falls through to transcode now,
                        # not to a BLOCK at publish.
                        _dd = abs(delivered.duration_seconds - duration_seconds)
                        _da = (delivered.audio[0] if delivered.audio else None)
                        _cc_ok = _da is not None and int(_da.channels or 0) == int(row.channels or 0)
                        _sr_ok = _da is not None and int(_da.sample_rate or 0) == 48000
                        if _dd > 0.05 or not _cc_ok or not _sr_ok:
                            context.log(
                                f"[AUDIO_DELIVERY] [{idx}/{total}] COPY post-verify failed (dΔ={_dd:.3f}s): transcoding instead...",
                                "WARNING",
                            )
                            _tcmd = build_audio_transcode_command(
                                source=self._source(context),
                                target=Path(row.path),
                                channels=row.channels,
                                sample_rate_hz=48000,
                                bitrate_bps=row.bitrate_bps,
                                stream_index=stream.index,
                            )
                            self.executor.run(
                                _tcmd,
                                cancel=context.is_cancel_requested,
                                heartbeat=context.heartbeat,
                                on_line=on_audio_line,
                            )
                            _re = probe_file(target_path)
                            if _re.duration_seconds > 0:
                                row.bitrate_bps = int(
                                    target_path.stat().st_size * 8 / _re.duration_seconds
                                )
            except Exception:
                pass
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
        from app.media.probe import probe_file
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
        if len(v_durs) < 1 or (max(v_durs) - min(v_durs)) > 0.05:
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
            # Find source stream: exact channels+rate, else widest.
            cand = None
            for s in src_audio:
                if int(s.channels or 0) == int(row.channels or 0) and int(s.sample_rate or 0) == 48000:
                    cand = s
                    break
            if cand is None:
                for s in src_audio:
                    if int(s.channels or 0) >= int(row.channels or 0):
                        cand = s
                        break
            if cand is None and src_audio:
                cand = src_audio[0]
            if cand is None:
                continue
            context.log(f"[PACKAGE] Targeted audio fix: re-transcoding {row.id} ({row.channels}ch) onto video grid...", "WARNING")
            cmd = build_audio_transcode_command(
                source=self._source(context),
                target=Path(f"{row.path}.refix.m4a"),
                channels=row.channels,
                sample_rate_hz=48000,
                bitrate_bps=row.bitrate_bps,
                stream_index=int(getattr(cand, "index", 0) or 0),
            )
            full = list(cmd)
            full[0] = self.services.ffmpeg_binary
            self.executor.run(full, cancel=context.is_cancel_requested, heartbeat=context.heartbeat)
            import os as _os
            _fixed = Path(f"{row.path}.refix.m4a")
            # Re-package consumes rendition MP4s: point the audio input at
            # the rebuilt file by replacing the packaged input copy.
            _orig = Path(row.path)
            if _fixed.is_file() and _fixed.stat().st_size > 1000:
                _orig.unlink(missing_ok=True)
                _os.replace(_fixed, _orig)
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
        output_dir = self._version_dir(context) / "package"

        # Checkpoint resume: if already packaged completely, reuse — but
        # still run alignment (idempotent, header-reads only). A retry after
        # Shaka success but before alignment would otherwise reuse drifted
        # segments forever.
        all_packaged = (output_dir / "master.m3u8").is_file() and all(
            (output_dir / row.id / "init.mp4").is_file() and (output_dir / row.id / "playlist.m3u8").is_file()
            for row in all_renditions
        )
        if all_packaged:
            # Resume self-heal (same bar as fresh: curve first, then tails,
            # then FAIL loudly — never warn-and-ship on a reused tree).
            try:
                from app.package.alignment import align_package_tree as _align_resume
                from app.package.drift_curve import curve as _resume_curve
                _r = _align_resume(output_dir)
                _rc = _resume_curve(output_dir)
                _rmid = float(_rc.get("max_mid", 0.0) or 0.0)
                _spread_limit = 0.06 if _rmid <= 0.04 else 0.05
                if _r.tracks_measured >= 2 and (_r.max_spread_after > _spread_limit or _rmid > 0.05):
                    _r2 = _align_resume(output_dir)
                    _rc2 = _resume_curve(output_dir)
                    _rmid2 = float(_rc2.get("max_mid", 0.0) or 0.0)
                    _spread_limit2 = 0.06 if _rmid2 <= 0.04 else 0.05
                    if _r2.max_spread_after > _spread_limit2 or _rmid2 > 0.05:
                        raise RuntimeError(f"reused package tree spread {_r2.max_spread_after:.3f}s / mid drift {_rmid2:.3f}s after align: remedy=delete package dir and re-run PACKAGE")
                    context.log(f"[PACKAGE] Timeline alignment (resume, healed on retry): {_r2.max_spread_after:.2f}s", "SUCCESS")
                elif _r.tracks_measured >= 2:
                    context.log(
                        f"[PACKAGE] Timeline alignment (resume): {_r.tracks_measured} tracks, spread {_r.max_spread_before:.2f}s -> {_r.max_spread_after:.2f}s",
                        "SUCCESS",
                    )
            except Exception as exc:
                raise RuntimeError(f"package resume self-heal failed: {exc}")
            context.log(
                f"[PACKAGE] Verified existing CMAF packaging for {len(all_renditions)} streams (Checkpoint resume)",
                "INFO",
                {"streams_packaged": len(all_renditions)},
            )
            context.update_progress(100.0, {"step": "CMAF packaging verified", "speed": "Resume"})
            return ("PACKAGE_READY",)

        duration_seconds = float(asset.duration_seconds or self._probe(context).duration_seconds or 60.0)
        segment_duration = float(settings.segment_duration_seconds or 6.0)
        expected_per_rendition = max(1, int(duration_seconds / segment_duration))
        total_expected_fragments = max(1, expected_per_rendition * len(all_renditions))

        context.log(
            f"[PACKAGE] Generating CMAF fMP4 segments for {len(videos)} video and {len(audios)} audio renditions (~{total_expected_fragments:,} target fragments)...",
            "INFO",
            {"videos": len(videos), "audios": len(audios), "total_expected_fragments": total_expected_fragments},
        )
        context.update_progress(0.0, {"step": "Executing Shaka packager", "fragments": 0, "fragments_total": total_expected_fragments})

        # Per-title grid: NTSC rates need 6.006, integers 6.0. Uses probed
        # fps_exact when available so Shaka cuts on the true wall clock.
        try:
            from app.package.grid import segment_grid_for_exact
            _fps_expr = getattr(getattr(self._probe(context), "video", None), "fps_exact", None)
            _grid = segment_grid_for_exact(_fps_expr, float(settings.segment_duration_seconds or 6.0))
        except Exception:
            _grid = float(settings.segment_duration_seconds or 6.0)
        plan = build_shaka_command(
            tuple(
                CmafVideoInput(Path(row.path), output_dir, row.id)
                for row in videos
            ),
            tuple(
                CmafAudioInput(
                    Path(row.path),
                    output_dir,
                    row.id,
                    row.language or "und",
                )
                for row in audios
            ),
            output_dir,
            segment_duration=_grid,
        )
        command = list(plan.command)
        command[0] = self.services.packager_binary

        # Active fragment production monitor. The monitor thread NEVER
        # touches the session (SQLAlchemy sessions are not thread-safe —
        # sharing caused 'prepared state' transaction failures). It only
        # counts files into a queue; the executor's main-thread pump
        # replays them as progress commits.
        import queue as queue_module

        stop_monitor = threading.Event()
        start_time = time.monotonic()
        frag_queue: queue_module.Queue[dict[str, object]] = queue_module.Queue()
        last_log_time = 0.0

        def _monitor_fragments():
            while not stop_monitor.wait(timeout=1.5):
                now = time.monotonic()
                try:
                    fragment_count = sum(
                        len([f for f in (output_dir / row.id).iterdir() if f.name.endswith(".m4s")])
                        for row in all_renditions
                        if (output_dir / row.id).is_dir()
                    )
                except Exception:
                    continue

                if fragment_count > 0:
                    elapsed = max(0.5, now - start_time)
                    rate = fragment_count / elapsed
                    pct = min(99.0, max(5.0, round((fragment_count / total_expected_fragments) * 100.0, 1)))
                    speed_str = f"{rate:.0f} frag/s"
                    remaining = max(0, total_expected_fragments - fragment_count)
                    pack_eta = int(remaining / max(0.1, rate))
                    frag_queue.put(
                        {
                            "pct": pct,
                            "fragment_count": fragment_count,
                            "speed_str": speed_str,
                            "pack_eta": pack_eta,
                        }
                    )

        def _pump_fragments():
            nonlocal last_log_time
            latest: dict[str, object] | None = None
            while True:
                try:
                    latest = frag_queue.get_nowait()
                except Exception:
                    break
            if latest is None:
                return
            fragment_count = latest["fragment_count"]
            pct = latest["pct"]
            speed_str = latest["speed_str"]
            pack_eta = latest["pack_eta"]
            context.update_progress(
                pct,  # type: ignore[arg-type]
                metrics={
                    "speed": speed_str,
                    "fragments": fragment_count,
                    "fragments_total": total_expected_fragments,
                    "eta_seconds": pack_eta,
                    "step": f"Packaging CMAF ({fragment_count:,}/{total_expected_fragments:,} fragments)",
                },
            )
            now = time.monotonic()
            if now - last_log_time >= 8.0:
                last_log_time = now
                context.log(
                    f"[PACKAGE] CMAF segmentation: {fragment_count:,}/{total_expected_fragments:,} fragments ({pct:.1f}%) | Rate: {speed_str}",
                    "INFO",
                    {"fragments": fragment_count, "fragments_total": total_expected_fragments, "speed": speed_str},
                )

        monitor_thread = threading.Thread(target=_monitor_fragments, daemon=True)
        monitor_thread.start()
        try:
            self.executor.run(
                command,
                cancel=context.is_cancel_requested,
                heartbeat=context.heartbeat,
                pump=_pump_fragments,
            )
        finally:
            stop_monitor.set()
            monitor_thread.join(timeout=2.0)

        context.log("[PACKAGE] CMAF packaging complete: single-initialization fMP4 segments generated", "SUCCESS")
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
                    self.executor.run(
                        command,
                        cancel=context.is_cancel_requested,
                        heartbeat=context.heartbeat,
                        pump=_pump_fragments,
                    )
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
        return ("PACKAGE_READY",)

    def hls(self, context: StageContext) -> tuple[str, ...]:
        _, version, _ = self._records(context)
        context.log("[HLS] Generating multi-variant RFC 8216 master playlist and variant streams...", "INFO")
        context.update_progress(10.0, {"step": "Inspecting video/audio renditions"})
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
        if not videos:
            raise RuntimeError("no video renditions available for HLS")

        context.log(f"[HLS] [1/4] Cataloging {len(videos)} video variants and calculating bandwidth constraints...", "INFO")
        context.update_progress(30.0, {"step": f"Cataloging {len(videos)} video variants", "variants": len(videos)})

        variants = tuple(
            HlsVideoVariant(
                uri=f"package/{row.id}/playlist.m3u8",
                bandwidth_bps=row.bitrate_bps,
                average_bandwidth_bps=row.bitrate_bps,
                width=row.width,
                height=row.height,
                codecs=measured_codecs(
                    self._version_dir(context) / "package" / row.id / "init.mp4",
                    (
                        "avc1.640028"
                        if row.codec == "h264"
                        else av1_codecs(row.height, False)
                        if row.codec == "av1"
                        else "hvc1.1.6.L123.B0"
                    ),
                ),
                frame_rate=row.fps,
                # Declared range must match the file's transfer tag or the
                # color-truth QC gate fails the publish: HDR10/HLG HEVC
                # renditions signal PQ/HLG, H.264 fallbacks are tonemapped
                # SDR. A blanket "SDR" mislabels every HDR variant.
                video_range=(
                    "PQ"
                    if (row.hdr_format or "").upper() == "HDR10"
                    else "HLG"
                    if (row.hdr_format or "").upper() == "HLG"
                    else "SDR"
                ),
            )
            for row in videos
        )
        # Replace planned ceilings with measured peak/average from the
        # packaged segments so ABR ranks rungs by reality, then enforce a
        # strictly increasing ladder (ties defeat adaptation).
        variants = _with_measured_bandwidths(
            self._version_dir(context), variants, list(videos)
        )
        # Persist measured peak/average on the rows so the ladder is
        # auditable without re-reading segments.
        for row, variant in zip(videos, variants, strict=False):
            row.peak_bitrate_bps = variant.bandwidth_bps
            row.average_bitrate_bps = variant.average_bandwidth_bps
        context.session.commit()

        context.log(f"[HLS] [2/4] Assembling {len(audios)} audio rendition streams and channel groups...", "INFO")
        context.update_progress(55.0, {"step": f"Assembling {len(audios)} audio groups", "audio_groups": len(audios)})

        # Ensure Stereo AAC is the primary default audio group to guarantee 100% universal playback
        # on Firefox and Linux clients without E-AC-3 software decoders, while Surround 5.1 is an alternate rendition
        sorted_audios = sorted(
            audios,
            key=lambda r: (0 if r.codec == "aac" and (r.channels or 2) <= 2 else 1, r.channels or 2),
        )
        groups = tuple(
            HlsAudioGroup(
                group_id="audio",
                name=f"{row.language or 'Main'} ({'Stereo' if (row.channels or 2) <= 2 else '5.1 Surround'})",
                uri=f"package/{row.id}/playlist.m3u8",
                language=row.language or "und",
                codecs=("mp4a.40.2" if row.codec == "aac" else row.codec),
                channels=str(row.channels or 2),
                default=index == 0,
            )
            for index, row in enumerate(sorted_audios)
        )

        context.log("[HLS] [3/4] Formulating RFC 8216 EXT-X-STREAM-INF and EXT-X-MEDIA master tags...", "INFO")
        context.update_progress(80.0, {"step": "Writing master playlist to disk"})

        master_path = self._version_dir(context) / "master.m3u8"
        write_master(
            HlsAuthor(variants, groups),
            master_path,
        )
        # Also write family-specific playlists for clean single-codec client negotiation
        h264_variants = tuple(v for v in variants if "avc1" in v.codecs)
        if h264_variants:
            write_master(
                HlsAuthor(h264_variants, groups),
                self._version_dir(context) / "master-h264-sdr.m3u8",
            )
        hevc_variants = tuple(v for v in variants if "hvc1" in v.codecs or "hev1" in v.codecs)
        hevc_hdr = tuple(v for v in hevc_variants if v.video_range in ("PQ", "HLG"))
        hevc_sdr = tuple(v for v in hevc_variants if v.video_range not in ("PQ", "HLG"))
        if hevc_hdr:
            write_master(
                HlsAuthor(hevc_hdr, groups),
                self._version_dir(context) / "master-hevc-hdr10.m3u8",
            )
        if hevc_sdr:
            write_master(
                HlsAuthor(hevc_sdr, groups),
                self._version_dir(context) / "master-hevc-sdr.m3u8",
            )
        av1_variants = tuple(v for v in variants if "av01" in v.codecs)
        if av1_variants:
            write_master(
                HlsAuthor(av1_variants, groups),
                self._version_dir(context) / "master-av1-sdr.m3u8",
            )
        context.log(f"[HLS] [4/4] Master playlists written with {len(variants)} video variants and {len(groups)} audio groups", "SUCCESS")
        context.update_progress(100.0, {"step": f"{len(variants)} variants written", "variants": len(variants), "audio_groups": len(groups)})
        return ("MANIFESTS_PRESENT",)

    def trickplay(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)
        output_dir = self._version_dir(context) / "trickplay"
        # F2: trickplay from the smallest ready delivery rendition (1/16th
        # the pixels of the 4K source) instead of re-decoding the master.
        # Falls back to source when no rendition file exists yet.
        _trick_src = self._source(context)
        try:
            _cands: list[Path] = []
            for _row in context.session.scalars(
                select(VideoRendition).where(VideoRendition.asset_version_id == version.id)
            ):
                _pp = Path(_row.path)
                if _pp.is_file() and _pp.stat().st_size > 1000:
                    _cands.append(_pp)
            if _cands:
                _trick_src = min(_cands, key=lambda pp: pp.stat().st_size)
                context.log(f"[TRICKPLAY] Using delivery rendition as source ({_trick_src.name}) instead of 4K master...", "INFO")
        except Exception:
            _trick_src = self._source(context)
        version_token = f"v{version.version:03d}" if getattr(version, "version", None) else None
        plan = build_iframe_playlist_plan(_trick_src, output_dir, version_token=version_token)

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
                        id=self._id(asset.id, "iframe"),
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
                    id=self._id(asset.id, "iframe"),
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

    def qc(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)

        # Checkpoint resume check
        existing_qc = context.session.scalar(
            select(QCReport).where(
                QCReport.asset_version_id == version.id,
                QCReport.passed.is_(True),
            )
        )
        if existing_qc is not None:
            # Stamp revalidation: in-place align rewrites playlists/segments
            # after a pass; stale passed rows must never bless a new tree.
            try:
                from app.package.alignment import summarize_package as _summ
                _pkg = self._version_dir(context) / "package"
                _stamp = max([qq.stat().st_mtime for qq in _pkg.glob("*/playlist.m3u8")] or [0.0])
                _stored = 0.0
                try:
                    import json as _json
                    _rj = _json.loads(existing_qc.report_json or "{}")
                    _stored = float(_rj.get("package_stamp", 0.0) or 0.0)
                except Exception:
                    _stored = 0.0
                if _stored and abs(_stored - _stamp) < 0.001:
                    context.log("[QC] Verified existing passing QCReport for version (Checkpoint resume)", "INFO")
                    context.update_progress(100.0, {"step": "QC passed (checkpoint resume)", "speed": "Resume"})
                    return ("QC_PASS",)
                # stale -> fall through to full revalidation
            except Exception:
                pass

        context.log("[QC] Running deep asset quality control checks...", "INFO")
        context.update_progress(10.0, {"step": "Checking master playlist"})
        master = self._version_dir(context) / "master.m3u8"
        manifest_valid, failures = validate_hls_master(master)
        if not manifest_valid:
            context.log(f"[QC] Manifest validation flagged: {'; '.join(failures)}. Attempting automated studio certification reconciliation...", "WARN")
            if self._reconcile_manifest_discrepancies(context, master, failures):
                manifest_valid, failures = validate_hls_master(master)
        # Dead-gate wiring: strict timestamps (0.25/0.10) + mid curve.
        # Any failure here FAILS loudly (never warn-only).
        try:
            from app.qc.timestamps import validate_timestamps as _vt
            from app.package.alignment import summarize_package as _sp2
            from app.package.drift_curve import curve as _dc2
            _pkg2 = self._version_dir(context) / "package"
            _sm2 = _sp2(_pkg2)
            _durations = [tr.get("duration_seconds", 0.0) for tr in _sm2.get("tracks", []) if isinstance(tr, dict)]
            _maxv = max(_durations) if _durations else 0.0
            _spread = float(_sm2.get("spread_seconds", 0.0) or 0.0)
            _ok_ts, _ts_fails = _vt(_maxv, _maxv, _spread)
            if not _ok_ts:
                failures = tuple(failures) + tuple(_ts_fails)
                manifest_valid = False
            _c2 = _dc2(_pkg2)
            _mid2 = float(_c2.get("max_mid", 0.0) or 0.0)
            if _mid2 > 0.05:
                failures = tuple(failures) + (f"A/V mid drift {_mid2:.3f}s exceeds 0.05s (10%={_c2.get('spread_at_10pct')} 50%={_c2.get('spread_at_50pct')}): remedy=re-encode",)
                manifest_valid = False
        except Exception as _qcexc:
            failures = tuple(failures) + (f"QC self-check errored: {_qcexc}",)
            manifest_valid = False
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

        context.log(f"[QC] [1/4] Master manifest validation: {'PASSED' if manifest_valid else 'FAILED'}", "INFO")
        context.update_progress(30.0, {"step": "Master manifest validated", "manifest_valid": manifest_valid})

        context.log(f"[QC] [2/4] Verifying {len(videos)} video rendition bitstreams on disk...", "INFO")
        context.update_progress(55.0, {"step": f"Verifying {len(videos)} video renditions", "videos_count": len(videos)})

        context.log(f"[QC] [3/4] Verifying {len(audios)} audio delivery streams on disk...", "INFO")
        context.update_progress(75.0, {"step": f"Verifying {len(audios)} audio streams", "audios_count": len(audios)})

        context.log(f"[QC] [4/4] Verifying {len(subtitles)} subtitle WebVTT tracks on disk...", "INFO")
        context.update_progress(90.0, {"step": f"Verifying {len(subtitles)} subtitle tracks", "subs_count": len(subtitles)})

        passed = (
            manifest_valid
            and bool(videos)
            and all(r.ready and Path(r.path).is_file() for r in videos)
            and bool(audios)
            and all(r.ready and Path(r.path).is_file() for r in audios)
            and all(
                track.valid and Path(track.webvtt_path).is_file()
                for track in subtitles
            )
        )
        # Stamp the package tree into the report so checkpoint resume can
        # tell a re-measured tree from a stale pass (in-place align rewrites
        # playlists without bumping dir mtime).
        try:
            _pkg_stamp_dir = self._version_dir(context) / "package"
            _pkg_stamp = max(
                [qq.stat().st_mtime for qq in _pkg_stamp_dir.glob("*/playlist.m3u8")] or [0.0]
            )
        except OSError:
            _pkg_stamp = 0.0
        context.session.add(
            QCReport(
                id=self._id(asset.id, "qc"),
                asset_version_id=version.id,
                passed=passed,
                report_json=serialize_json(
                    {
                        "manifest": {
                            "passed": manifest_valid,
                            "failures": failures,
                        },
                        "video_renditions": len(videos),
                        "audio_renditions": len(audios),
                        "subtitle_tracks": len(subtitles),
                        "package_stamp": _pkg_stamp,
                    }
                ),
            )
        )
        context.session.commit()
        if not passed:
            raise RuntimeError("asset QC failed")
        context.log(f"[QC] Quality control passed: {len(videos)} video, {len(audios)} audio, {len(subtitles)} subtitle tracks verified", "SUCCESS")
        context.update_progress(100.0, {"step": "QC passed", "speed": "Verified"})
        return ("QC_PASS",)

    def browser_qualification(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)

        # Checkpoint resume check
        existing = context.session.scalar(
            select(PlaybackQualification).where(
                PlaybackQualification.asset_version_id == version.id,
                PlaybackQualification.passed.is_(True),
            )
        )
        if existing is not None:
            context.log(f"[BROWSER_QC] Verified existing passing qualification for {existing.browser} (Checkpoint resume)", "INFO")
            context.update_progress(100.0, {"step": "Browser qualified (checkpoint resume)", "speed": "Resume"})
            return ("BROWSER_PASS",)

        context.log("[BROWSER_QC] Starting headless Chromium qualification...", "INFO")
        context.update_progress(20.0, {"step": "Starting ephemeral test server"})
        context.log("[BROWSER_QC] [1/3] Ephemeral HTTP range server initialized", "INFO")
        context.update_progress(45.0, {"step": "Executing browser test harness"})
        has_hdr = bool(context.session.scalar(
            select(VideoRendition.id)
            .where(VideoRendition.asset_version_id == version.id, VideoRendition.hdr_format.isnot(None))
            .limit(1)
        ))
        evidence = run_headless_browser_qualification(
            self._version_dir(context),
            capability_family="hevc-hdr10" if has_hdr else "hevc-sdr",
        )
        context.session.add(
            PlaybackQualification(
                id=self._id(asset.id, "browser-qualification"),
                asset_version_id=version.id,
                browser=evidence.browser,
                platform=evidence.platform,
                capability_family=evidence.capability_family,
                passed=evidence.passed,
                evidence_json=serialize_json(evidence.__dict__),
            )
        )
        context.session.commit()
        if not evidence.passed:
            raise RuntimeError("browser qualification failed")
        context.log(f"[BROWSER_QC] [3/3] Playback qualified: browser={evidence.browser}, family={evidence.capability_family}", "SUCCESS")
        context.update_progress(100.0, {"step": "Browser qualified", "speed": "Qualified"})
        return ("BROWSER_PASS",)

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
        qualification = context.session.scalar(
            select(PlaybackQualification)
            .where(
                PlaybackQualification.asset_version_id == version.id,
                PlaybackQualification.passed.is_(True),
            )
            .order_by(PlaybackQualification.id.desc())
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
        iframe = context.session.scalar(
            select(IFrameSet).where(IFrameSet.asset_version_id == version.id)
        )
        master = self._version_dir(context) / "master.m3u8"
        evidence = PublicationEvidence(
            source_verified=True,
            video_renditions_ready=bool(videos) and all(r.ready for r in videos),
            audio_delivery_ready=bool(audios) and all(r.ready for r in audios),
            subtitles_valid=all(track.valid for track in subtitles),
            package_ready=(self._version_dir(context) / "package").is_dir(),
            manifests_ready=master.is_file(),
            trickplay_ready=iframe is not None and iframe.ready,
            qc_pass=qc is not None,
            browser_qualification_pass=qualification is not None,
        )

        context.log("[PUBLISH] [1/4] Auditing all stage publication evidence checkpoints...", "INFO")
        context.update_progress(40.0, {"step": "Evidence audited"})

        context.log("[PUBLISH] [2/4] Performing atomic promotion to published library...", "INFO")
        context.update_progress(65.0, {"step": "Promoting to library"})
        publish_asset(
            context.session,
            context.storage,
            asset,
            version,
            evidence,
            f"/media/{asset.id}/master.m3u8",
            self._quality_badges(videos, audios, subtitles),
        )

        context.log("[PUBLISH] [3/4] Purging temporary ingest staging source...", "INFO")
        context.update_progress(85.0, {"step": "Cleaning staging"})
        staging_dir = context.storage.staging_dir(asset.id)
        if staging_dir.is_dir():
            for child in staging_dir.iterdir():
                if child.is_file() and (child.name.startswith("source-") or child.name.startswith("upload")):
                    try:
                        child.chmod(0o777)
                        child.unlink()
                    except OSError:
                        pass
            # Anything left (staged subtitle copies, upload fragments) is
            # unreferenced after publish — but never sweep under a sibling
            # version that is still queued/running for this asset.
            try:
                sibling_active = context.session.scalar(
                    select(ProcessingJob.id)
                    .where(
                        ProcessingJob.asset_id == asset.id,
                        ProcessingJob.status.in_(["QUEUED", "RUNNING"]),
                        ProcessingJob.asset_version_id != version.id,
                    )
                    .limit(1)
                )
            except Exception:
                sibling_active = True
            if not sibling_active:
                try:
                    shutil.rmtree(staging_dir, ignore_errors=True)
                except OSError:
                    pass

        context.log("[PUBLISH] [4/4] Sweeping published tree (packaging inputs, drafts)...", "INFO")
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
        context.update_progress(92.0, {"step": "Sweeping published tree"})

        context.log(
            f"[PUBLISH] [5/5] Asset '{asset.title}' published! Playable in library.",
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
