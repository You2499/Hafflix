from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from typing import TYPE_CHECKING

from sqlalchemy import select

from app.db import (
    AudioRendition,
    QCReport,
    SubtitleTrack,
    VideoRendition,
    serialize_json,
)
from app.encode.dolby_vision import DolbyVisionDelivery, build_dolby_vision_delivery
from app.encode.planner import VideoRenditionSpec, build_verified_plan
from app.media.probe import ProbeError, SourceProbe, probe_file
from app.package.bandwidth import measure_variant_bitrates
from app.package.hls import HlsAudioGroup, HlsAuthor, HlsVideoVariant, measured_codecs, write_master
from app.domain.models import ProcessingStage
from app.encode.encoder import Encoder
from app.qc.decisions import decide
from app.qc.packaged_video import check_frame_count, inspect_grid, presentation_frames, sample_centers, verify_windows
from app.qc.identity import families, package_identity
from app.package.incremental import video_checks
from app.qc.manifests import validate_hls_master
from app.worker.vmaf_handlers import VmafProductionHandlers

if TYPE_CHECKING:
    from app.worker.pipeline import StageContext


class DolbyVisionProductionHandlers(VmafProductionHandlers):
    """VMAF/scene-aware handlers with explicit DV/HDR delivery proof."""

    @staticmethod
    def _delivery_for_spec(spec: VideoRenditionSpec) -> DolbyVisionDelivery | None:
        return build_dolby_vision_delivery(
            spec.dolby_vision_profile,
            spec.dolby_vision_level,
            spec.dolby_vision_compatibility_id,
        )

    @staticmethod
    def _profile_label(delivery: DolbyVisionDelivery) -> str:
        if delivery.profile == 8 and delivery.compatibility_id is not None:
            return f"8.{delivery.compatibility_id}"
        return str(delivery.profile)

    @staticmethod
    def _hdr_range(transfer: str | None) -> str:
        normalized = (transfer or "").lower()
        if normalized == "arib-std-b67":
            return "HLG"
        if normalized == "smpte2084":
            return "PQ"
        return "SDR"

    def _specs(self, context: StageContext) -> dict[tuple[str, int, int], VideoRenditionSpec]:
        def _note_dolby_vision_fallback(profile: int, fallback: str) -> None:
            context.log(
                f"[DV] Dolby Vision P{profile} uses its hardware-compatible base layer: "
                f"verifying {fallback.upper()} outputs instead of DV",
                "WARNING",
            )
        return {
            (spec.codec, spec.width, spec.height): spec
            for spec in build_verified_plan(
                self._probe(context),
                source_path=self._source(context),
                on_dolby_vision_fallback=_note_dolby_vision_fallback,
            ).video_renditions
        }

    def encode_plan(self, context: StageContext) -> tuple[str, ...]:
        outputs = super().encode_plan(context)
        _, version, _ = self._records(context)
        specs = self._specs(context)
        rows = tuple(
            context.session.scalars(
                select(VideoRendition).where(VideoRendition.asset_version_id == version.id)
            )
        )
        for row in rows:
            spec = specs.get((row.codec, row.width, row.height))
            if spec is None:
                continue
            delivery = self._delivery_for_spec(spec)
            if delivery is not None:
                row.hdr_format = "DOLBY_VISION"
                row.dolby_vision_profile = self._profile_label(delivery)
                row.pixel_format = "yuv420p10le"
            elif (spec.transfer or "").lower() == "smpte2084":
                # Genuine HDR10 signaling only — SDR transfers (bt709 and
                # friends) must stay unlabeled, never "HDR10".
                row.hdr_format = "HDR10"
            elif (spec.transfer or "").lower() == "arib-std-b67":
                row.hdr_format = "HLG"
            else:
                row.hdr_format = None
        context.session.commit()
        return outputs

    def _verify_rendition(
        self,
        row: VideoRendition,
        expected: DolbyVisionDelivery | None,
    ) -> dict[str, object]:
        try:
            facts: SourceProbe = probe_file(Path(row.path))
        except ProbeError as exc:
            raise RuntimeError(f"encoded rendition probe failed: {exc}") from exc
        if (facts.video.video_codec, facts.video.width, facts.video.height) != (row.codec, row.width, row.height):
            raise RuntimeError("Encoded video codec or dimensions differ from plan")
        row.pixel_format = facts.video.pixel_format
        evidence: dict[str, object] = {
            "path": row.path,
            "codec": facts.video.video_codec,
            "pixel_format": facts.video.pixel_format,
            "color_primaries": facts.video.color_primaries,
            "transfer": facts.video.transfer,
            "matrix": facts.video.matrix,
            "hdr": facts.video.hdr,
            "dolby_vision": facts.video.dolby_vision,
        }
        if expected is not None:
            if not facts.video.dolby_vision:
                raise RuntimeError(f"Dolby Vision metadata was not preserved for {row.id}")
            if facts.video.dolby_vision_profile not in {None, expected.profile}:
                raise RuntimeError(f"Dolby Vision profile mismatch for {row.id}")
            evidence.update(
                {
                    "expected_dolby_vision_profile": self._profile_label(expected),
                    "verified_dolby_vision": True,
                }
            )
        elif facts.video.dolby_vision:
            raise RuntimeError(
                f"unexpected Dolby Vision metadata in fallback rendition {row.id}"
            )
        return evidence

    def video(self, context: StageContext) -> tuple[str, ...]:
        outputs = super().video(context)
        _, version, _ = self._records(context)
        specs = self._specs(context)
        rows = tuple(
            context.session.scalars(
                select(VideoRendition).where(VideoRendition.asset_version_id == version.id)
            )
        )
        for row in rows:
            spec = specs[(row.codec, row.width, row.height)]
            self._verify_rendition(row, self._delivery_for_spec(spec))
            context.log(f"[VIDEO] Verified Dolby Vision/HDR bitstream: {row.codec.upper()} {row.width}x{row.height}", "INFO")
        return (*outputs, "DV_HDR_OUTPUTS_VERIFIED")

    def hls(self, context: StageContext) -> tuple[str, ...]:
        _, version, _ = self._records(context)
        context.log("[HLS] Assembling Dolby Vision & HDR multi-variant master playlist...", "INFO")
        context.update_progress(10.0, {"step": "Inspecting video/audio renditions"})
        specs = self._specs(context)
        videos = tuple(
            context.session.scalars(
                select(VideoRendition).where(VideoRendition.asset_version_id == version.id)
            )
        )
        audios = tuple(
            context.session.scalars(
                select(AudioRendition).where(AudioRendition.asset_version_id == version.id)
            )
        )
        if not videos:
            raise RuntimeError("no video renditions available for HLS")

        context.log(f"[HLS] [1/4] Formulating {len(videos)} video variants with HDR/Dolby Vision signaling...", "INFO")
        context.update_progress(30.0, {"step": f"Cataloging {len(videos)} video variants", "variants": len(videos)})

        variants: list[HlsVideoVariant] = []
        for row in videos:
            spec = specs[(row.codec, row.width, row.height)]
            delivery = self._delivery_for_spec(spec)
            video_range = delivery.video_range if delivery else self._hdr_range(spec.transfer or "bt709")
            variants.append(
                HlsVideoVariant(
                    uri=f"package/{row.id}/playlist.m3u8",
                    bandwidth_bps=row.bitrate_bps,
                    average_bandwidth_bps=row.bitrate_bps,
                    width=row.width,
                    height=row.height,
                    codecs=measured_codecs(
                        self._version_dir(context) / "package" / row.id / "init.mp4"
                    ),
                    frame_rate=row.fps,
                    video_range=video_range,
                    supplemental_codecs=delivery.supplemental_codecs if delivery else None,
                )
            )

        context.log(f"[HLS] [2/4] Assembling {len(audios)} audio rendition groups (AAC Stereo / 5.1 Surround)...", "INFO")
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

        context.log("[HLS] [3/4] Formulating RFC 8216 EXT-X-STREAM-INF tags with Dolby Vision supplemental codecs...", "INFO")
        context.update_progress(80.0, {"step": "Writing master playlist to disk"})

        measured_variants = self._apply_measured_bandwidths(
            self._version_dir(context), tuple(variants), [row.id for row in videos]
        )
        for row, variant in zip(videos, measured_variants, strict=False):
            row.peak_bitrate_bps = variant.bandwidth_bps
            row.average_bitrate_bps = variant.average_bandwidth_bps
        context.session.commit()
        # An HLS variant includes its selectable audio. Keep video-only
        # measurements on the rows, and advertise the largest audio option.
        package_dir = self._version_dir(context) / "package"
        audio_rates = []
        for audio in audios:
            rates = measure_variant_bitrates(package_dir, audio.id)
            if rates is None:
                raise RuntimeError(f"Unable to measure packaged audio {audio.id}")
            audio_rates.append(rates)
        audio_peak = max((peak for peak, _ in audio_rates), default=0)
        audio_avg = max((avg for _, avg in audio_rates), default=0)
        measured_variants = tuple(
            replace(v, bandwidth_bps=v.bandwidth_bps + audio_peak,
                    average_bandwidth_bps=v.average_bandwidth_bps + audio_avg)
            for v in measured_variants
        )
        write_master(
            HlsAuthor(measured_variants, groups),
            self._version_dir(context) / "master.m3u8",
        )
        # Family-specific masters so capability routing lands on a
        # single-codec playlist instead of falling back to the combined
        # master every time.
        self._write_family_masters(
            context, measured_variants, [row.id for row in videos]
        )
        dv_count = sum(1 for v in measured_variants if v.supplemental_codecs)
        context.log(f"[HLS] [4/4] Master playlist written with {len(measured_variants)} video variants ({dv_count} Dolby Vision) and {len(groups)} audio groups", "SUCCESS")
        context.update_progress(100.0, {"step": f"{len(measured_variants)} variants written", "variants": len(measured_variants), "audio_groups": len(groups)})
        return ("MANIFESTS_PRESENT", "DV_HDR_HLS_SIGNALS_PRESENT")

    @staticmethod
    def _apply_measured_bandwidths(
        version_dir: Path,
        variants: tuple[HlsVideoVariant, ...],
        rendition_ids: list[str],
    ) -> tuple[HlsVideoVariant, ...]:
        package_dir = version_dir / "package"
        rebuilt = []
        for variant, rendition_id in zip(variants, rendition_ids, strict=True):
            rates = measure_variant_bitrates(package_dir, rendition_id)
            if rates is None:
                raise RuntimeError(f"Unable to measure packaged video {rendition_id}")
            rebuilt.append(replace(variant, bandwidth_bps=rates[0], average_bandwidth_bps=rates[1]))
        return tuple(rebuilt)

    def _write_family_masters(
        self,
        context: StageContext,
        variants: tuple[HlsVideoVariant, ...],
        rendition_ids: list[str],
    ) -> None:
        from app.package.hls import HlsAuthor as _Author

        # Re-fetching audio groups from the combined master write path is
        # overkill here; family playlists share the default audio group.
        _, version, _ = self._records(context)
        audios = tuple(
            context.session.scalars(
                select(AudioRendition).where(
                    AudioRendition.asset_version_id == version.id
                )
            )
        )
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

        def is_dv(v: HlsVideoVariant, profile: str) -> bool:
            return (v.supplemental_codecs or "").startswith(f"dvh1.{profile}.")

        buckets: dict[str, list[HlsVideoVariant]] = {
            "master-h264-sdr.m3u8": [v for v in variants if "avc1" in v.codecs],
            "master-hevc-hdr10.m3u8": [
                v
                for v in variants
                if ("hvc1" in v.codecs or "hev1" in v.codecs)
                and not v.supplemental_codecs
                and v.video_range == "PQ"
            ],
            "master-hevc-hlg.m3u8": [
                v for v in variants if "hvc1" in v.codecs and v.video_range == "HLG"
                and not v.supplemental_codecs
            ],
            "master-hevc-sdr.m3u8": [
                v
                for v in variants
                if ("hvc1" in v.codecs or "hev1" in v.codecs)
                and not v.supplemental_codecs
                and (v.video_range in (None, "SDR"))
            ],
            "master-av1-hdr10.m3u8": [
                v
                for v in variants
                if "av01" in v.codecs and v.video_range in ("PQ", "HLG")
            ],
            "master-av1-sdr.m3u8": [
                v
                for v in variants
                if "av01" in v.codecs and v.video_range in (None, "SDR")
            ],
            "master-dolby-vision-p5.m3u8": [v for v in variants if is_dv(v, "05")],
            "master-dolby-vision-p8.m3u8": [v for v in variants if is_dv(v, "08")],
        }
        for filename, bucket in buckets.items():
            if not bucket:
                (self._version_dir(context) / filename).unlink(missing_ok=True)
                continue
            write_master(
                _Author(tuple(bucket), groups),
                self._version_dir(context) / filename,
            )

    def qc(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)

        root = self._version_dir(context)
        context.log("[QC] Running full production QC across video, audio, subtitles, and Dolby Vision metadata...", "INFO")
        context.update_progress(10.0, {"step": "Initiating deep QC"})
        master = self._version_dir(context) / "master.m3u8"
        manifest_valid, failures = validate_hls_master(master)
        family_names = families(root)
        if not family_names:
            raise RuntimeError("No family masters to qualify")
        for family in family_names:
            ok, problems = validate_hls_master(root / f"master-{family}.m3u8", inspect_asset=False)
            if not ok:
                manifest_valid = False
                failures += problems
        if not manifest_valid:
            raise RuntimeError(f"Manifest verification failed: {failures[:5]}")
        specs = self._specs(context)
        videos = tuple(
            context.session.scalars(
                select(VideoRendition).where(VideoRendition.asset_version_id == version.id)
            )
        )
        audios = tuple(
            context.session.scalars(
                select(AudioRendition).where(AudioRendition.asset_version_id == version.id)
            )
        )
        subtitles = tuple(
            context.session.scalars(
                select(SubtitleTrack).where(SubtitleTrack.asset_version_id == version.id)
            )
        )

        context.log(f"[QC] [1/4] Master manifest validation: {'PASSED' if manifest_valid else 'FAILED'}", "INFO")
        context.update_progress(20.0, {"step": "Master manifest validated", "manifest_valid": manifest_valid})

        output_evidence = []
        search = context.previous_outputs.get(ProcessingStage.QUALITY_SEARCH, ())
        analysis = context.previous_outputs.get(ProcessingStage.COMPLEXITY, ())
        samples = [float(s.split(":")[1]) for s in search if s.startswith("WINDOW:")]
        search_windows = {
            key: json.loads(value) for line in search if line.startswith("SEARCH_WINDOW:")
            for _, key, value in [line.split(":", 2)]
        }
        motion = [float(s.split(":")[1]) for s in analysis if s.startswith("MOTION_PEAK:")]
        detail = [float(s.split(":")[1]) for s in analysis if s.startswith("DETAIL_PEAK:")]
        allocations = self._scene_rates_from_outputs(search)
        reference_grid = None
        source = self._source(context)
        probe = self._probe(context).video
        expected_frames, rounding = presentation_frames(source, self._probe(context))
        context.heartbeat()
        valid_videos = sorted(
            (r for r in videos if (r.codec, r.width, r.height) in specs),
            key=lambda r: (-r.width, r.codec),
        )
        covered: list[float] = []
        context.log(f"[QC] [2/4] Verifying {len(valid_videos)} video rendition bitstreams & Dolby Vision metadata on disk...", "INFO")
        for idx, row in enumerate(valid_videos, start=1):
            spec = specs[(row.codec, row.width, row.height)]
            res = self._verify_rendition(row, self._delivery_for_spec(spec))
            grid, longest = inspect_grid(root / "package" / row.id)
            boundaries = [frame for _, frame, _ in grid]
            boundaries.append(grid[-1][1] + grid[-1][2])
            check_frame_count(expected_frames, boundaries[-1], f"{row.codec} {row.height}p", rounding)
            if reference_grid is not None and (len(boundaries) != len(reference_grid)
                    or any(abs(a - b) > 1 for a, b in zip(boundaries, reference_grid))):
                raise RuntimeError(f"Unaligned switch points for {row.codec} {row.width}")
            reference_grid = boundaries
            scenes = allocations.get(row.id, ())
            chunks = Encoder._cap_chunks(Encoder._chunk_allocations(scenes)) if scenes else []
            joins = [start for start, _, _ in reversed(chunks[1:])]
            centers = sample_centers(motion, detail, joins, analysis, idx - 1)
            windows = verify_windows(
                source, spec, grid, probe.fps or 24., probe.vfr, centers, samples,
                self.services.ffmpeg_binary, context.heartbeat, context.is_cancel_requested,
                worst_search=search_windows[row.id]["timestamp"], previous=tuple(covered),
            )
            recheck = windows.pop()
            covered.extend(w["timestamp"] for w in windows if w["independent"])
            worst = min(windows, key=lambda window: window["score"])
            checks = video_checks(root, row)
            verdict = decide(spec.quality_target, search_windows[row.id], checks, windows, recheck)
            if verdict["status"] == "recheck_miss":
                worst = recheck
            state = verdict["status"]
            res.update(target=spec.quality_target, **verdict, windows=windows,
                       frames=boundaries[-1], source_frames=expected_frames, frame_tolerance=rounding,
                       search_window=search_windows[row.id], search_recheck=recheck, chunk_checks=checks,
                       cap_bps=spec.uhd_limit_bps or spec.max_bitrate_bps,
                       longest_sync_run=longest, timestamp=worst["timestamp"],
                       diagnostic_hdr=bool(spec.transfer in {"smpte2084", "arib-std-b67"}),
                       rate=row.bitrate_bps, width=row.width, height=row.height)
            context.log(
                f"[QC] {row.codec} {row.width} packaged score {worst['score']:.2f} "
                f"at {worst['timestamp']:.3f}s, target {spec.quality_target}: {state}",
                "SUCCESS" if state == "met" else "WARNING",
            )
            output_evidence.append(res)
            pct = round(20.0 + (idx / len(valid_videos)) * 50.0, 1)
            dv_tag = " (Dolby Vision verified)" if res.get("verified_dolby_vision") else ""
            context.log(f"[QC] [{idx}/{len(valid_videos)}] Verified rendition: {row.codec.upper()} {row.width}x{row.height}{dv_tag}", "INFO")
            context.update_progress(pct, {"step": f"QC {idx}/{len(valid_videos)} renditions", "rendition": f"{row.codec.upper()} {row.width}x{row.height}"})

        context.log(f"[QC] [3/4] Verifying {len(audios)} audio delivery streams...", "INFO")
        context.update_progress(80.0, {"step": f"Verified {len(audios)} audio streams", "audios_count": len(audios)})

        context.log(f"[QC] [4/4] Verifying {len(subtitles)} subtitle tracks...", "INFO")
        context.update_progress(90.0, {"step": f"Verified {len(subtitles)} subtitle tracks", "subs_count": len(subtitles)})

        passed = (
            manifest_valid
            and all(item["status"] in {"met", "cap_miss"} for item in output_evidence)
            and len(valid_videos) == len(videos) == len(specs) > 0
            and {(row.codec, row.width, row.height) for row in videos} == set(specs)
            and all(row.ready and Path(row.path).is_file() for row in valid_videos)
            and bool(audios)
            and all(row.ready and Path(row.path).is_file() for row in audios)
            and all(track.valid and Path(track.webvtt_path).is_file() for track in subtitles)
        )
        report = {
            "package_identity": package_identity(root, version.source_sha256),
            "families": family_names,
            "manifest": {"passed": manifest_valid, "failures": failures},
            "video_renditions": output_evidence,
            "scoring_models": ["vmaf_v0.6.1", "vmaf_4k_v0.6.1 (UHD only)"],
            "quality_status": ("failed" if not passed else "review" if any(r["status"] != "met" for r in output_evidence) else "met"),
            "audio_renditions": len(audios),
            "subtitle_tracks": len(subtitles),
            "dv_source": self._probe(context).video.dolby_vision,
            "dv_preserved": any(
                item.get("verified_dolby_vision") is True for item in output_evidence
            ),
        }
        context.session.merge(
            QCReport(
                id=self._id(version.id, "qc"),
                asset_version_id=version.id,
                passed=passed,
                report_json=serialize_json(report),
            )
        )
        context.session.commit()
        if not passed:
            missed = [f"{item['codec']} {item['height']}p {item['score']:.2f}/{item['target']:g}"
                      for item in output_evidence if item["status"] not in {"met", "cap_miss"}]
            if missed:
                raise RuntimeError("Packaged quality below target at final samples: " + ", ".join(missed))
            raise RuntimeError("asset QC failed")
        context.log(f"[QC] Quality control passed: {len(videos)} video, {len(audios)} audio, {len(subtitles)} subtitle tracks verified compliant", "SUCCESS")
        context.update_progress(100.0, {"step": "QC passed", "speed": "Verified"})
        return ("QC_PASS", "DV_HDR_OUTPUTS_VERIFIED")


def build_production_handlers(services=None):
    return DolbyVisionProductionHandlers(services).build()
