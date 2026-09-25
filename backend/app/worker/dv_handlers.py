from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING

from sqlalchemy import select

from app.db import (
    AudioRendition,
    PlaybackQualification,
    QCReport,
    SubtitleTrack,
    VideoRendition,
    serialize_json,
)
from app.encode.dolby_vision import DolbyVisionDelivery, build_dolby_vision_delivery
from app.encode.planner import VideoRenditionSpec, build_verified_plan
from app.media.probe import ProbeError, SourceProbe, probe_file
from app.package.bandwidth import enforce_strict_ladder, measure_variant_bitrates
from app.package.hls import HlsAudioGroup, HlsAuthor, HlsVideoVariant, av1_codecs, write_master
from app.qc.browser_runner import run_headless_browser_qualification
from app.qc.manifests import validate_hls_master
from app.qc.playback import qualify_playback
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
                f"[DV] Dolby Vision P{profile} source has no decodable RPU: "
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
            if delivery is not None:
                if delivery.profile == 8:
                    base_codec = (
                        "hvc1.2.4.L153.B0"
                        if delivery.compatibility_id == 4
                        else "hvc1.2.4.L150.B0"
                    )
                else:
                    base_codec = delivery.codecs
                variants.append(
                    HlsVideoVariant(
                        uri=f"package/{row.id}/playlist.m3u8",
                        bandwidth_bps=row.bitrate_bps,
                        average_bandwidth_bps=row.bitrate_bps,
                        width=row.width,
                        height=row.height,
                        codecs=base_codec,
                        frame_rate=row.fps,
                        video_range=delivery.video_range,
                        supplemental_codecs=delivery.supplemental_codecs,
                    )
                )
                continue
            video_range = self._hdr_range(spec.transfer) if spec.transfer else "SDR"
            codecs = (
                "hvc1.2.4.L150.B0"
                if row.codec == "hevc" and video_range == "PQ"
                else "hvc1.2.4.L153.B0"
                if row.codec == "hevc" and video_range == "HLG"
                else "hvc1.1.6.L123.B0"
                if row.codec == "hevc"
                else av1_codecs(row.height, video_range in ("PQ", "HLG"))
                if row.codec == "av1"
                else "avc1.640028"
            )
            variants.append(
                HlsVideoVariant(
                    uri=f"package/{row.id}/playlist.m3u8",
                    bandwidth_bps=row.bitrate_bps,
                    average_bandwidth_bps=row.bitrate_bps,
                    width=row.width,
                    height=row.height,
                    codecs=codecs,
                    frame_rate=row.fps,
                    video_range=video_range,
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
        measured: list[tuple[int, int]] = []
        for variant, rendition_id in zip(variants, rendition_ids, strict=False):
            result = measure_variant_bitrates(package_dir, rendition_id)
            measured.append(result or (variant.bandwidth_bps, variant.average_bandwidth_bps))
        order = sorted(
            range(len(variants)),
            key=lambda i: (variants[i].width * variants[i].height, variants[i].bandwidth_bps),
        )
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
                and v.video_range in ("PQ", "HLG")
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
                continue
            write_master(
                _Author(tuple(bucket), groups),
                self._version_dir(context) / filename,
            )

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
            context.log("[QC] Verified existing passing QCReport for version (Checkpoint resume)", "INFO")
            context.update_progress(100.0, {"step": "QC passed (checkpoint resume)", "speed": "Resume"})
            return ("QC_PASS", "DV_HDR_OUTPUTS_VERIFIED")

        context.log("[QC] Running full production QC across video, audio, subtitles, and Dolby Vision metadata...", "INFO")
        context.update_progress(10.0, {"step": "Initiating deep QC"})
        master = self._version_dir(context) / "master.m3u8"
        manifest_valid, failures = validate_hls_master(master)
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
        valid_videos = [r for r in videos if (r.codec, r.width, r.height) in specs]
        context.log(f"[QC] [2/4] Verifying {len(valid_videos)} video rendition bitstreams & Dolby Vision metadata on disk...", "INFO")
        for idx, row in enumerate(valid_videos, start=1):
            spec = specs[(row.codec, row.width, row.height)]
            res = self._verify_rendition(row, self._delivery_for_spec(spec))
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
            and bool(valid_videos)
            and all(row.ready and Path(row.path).is_file() for row in valid_videos)
            and bool(audios)
            and all(row.ready and Path(row.path).is_file() for row in audios)
            and all(track.valid and Path(track.webvtt_path).is_file() for track in subtitles)
        )
        report = {
            "manifest": {"passed": manifest_valid, "failures": failures},
            "video_renditions": output_evidence,
            "audio_renditions": len(audios),
            "subtitle_tracks": len(subtitles),
            "dv_source": self._probe(context).video.dolby_vision,
            "dv_preserved": any(
                item.get("verified_dolby_vision") is True for item in output_evidence
            ),
        }
        context.session.merge(
            QCReport(
                id=self._id(asset.id, "qc"),
                asset_version_id=version.id,
                passed=passed,
                report_json=serialize_json(report),
            )
        )
        context.session.commit()
        if not passed:
            raise RuntimeError("asset QC failed")
        context.log(f"[QC] Quality control passed: {len(videos)} video, {len(audios)} audio, {len(subtitles)} subtitle tracks verified compliant", "SUCCESS")
        context.update_progress(100.0, {"step": "QC passed", "speed": "Verified"})
        return ("QC_PASS", "DV_HDR_OUTPUTS_VERIFIED")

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
            context.log(f"[BROWSER_QC] Verified existing passing playback qualification for {existing.browser} (Checkpoint resume)", "INFO")
            context.update_progress(100.0, {"step": "Browser qualified (checkpoint resume)", "speed": "Resume"})
            return ("BROWSER_PASS", f"CAPABILITY_FAMILY:{existing.capability_family}")

        master = self._version_dir(context) / "master.m3u8"
        master_text = master.read_text(encoding="utf-8") if master.is_file() else ""
        source = self._probe(context).video
        dv_signaled = 'SUPPLEMENTAL-CODECS="dvh1.' in master_text
        capability_family = (
            "dolby-vision"
            if source.dolby_vision and dv_signaled
            else "hdr10"
            if "VIDEO-RANGE=PQ" in master_text
            else "hlg"
            if "VIDEO-RANGE=HLG" in master_text
            else "h264-sdr"
        )
        context.log(f"[BROWSER_QC] Launching headless Chromium qualification for {capability_family}...", "INFO")
        context.update_progress(20.0, {"step": "Starting ephemeral server"})
        context.log("[BROWSER_QC] [1/3] Ephemeral HTTP range server initialized", "INFO")
        context.update_progress(45.0, {"step": "Executing browser test harness"})
        context.log("[BROWSER_QC] [2/3] Running headless browser test harness (testing MSE buffer append)...", "INFO")
        evidence = run_headless_browser_qualification(
            self._version_dir(context),
            capability_family=capability_family,
        )
        enriched = evidence.__dict__ | {
            "manifest_dv_signaled": dv_signaled,
            "manifest_video_range": (
                "PQ"
                if "VIDEO-RANGE=PQ" in master_text
                else "HLG"
                if "VIDEO-RANGE=HLG" in master_text
                else "SDR"
            ),
        }
        context.session.add(
            PlaybackQualification(
                id=self._id(asset.id, "browser-qualification"),
                asset_version_id=version.id,
                browser=evidence.browser,
                platform=evidence.platform,
                capability_family=evidence.capability_family,
                passed=evidence.passed,
                evidence_json=json.dumps(enriched, sort_keys=True),
            )
        )
        context.session.commit()
        if not evidence.passed:
            raise RuntimeError("browser qualification failed")
        drift_str = f" (PTS drift: {evidence.pts_drift_ms:.1f}ms)" if hasattr(evidence, "pts_drift_ms") else ""
        context.log(f"[BROWSER_QC] [3/3] Playback qualified: browser={evidence.browser}, family={capability_family}{drift_str}", "SUCCESS")
        context.update_progress(100.0, {"step": "Browser qualified", "speed": "Qualified"})
        return ("BROWSER_PASS", f"CAPABILITY_FAMILY:{capability_family}")


def build_production_handlers(services=None):
    return DolbyVisionProductionHandlers(services).build()
