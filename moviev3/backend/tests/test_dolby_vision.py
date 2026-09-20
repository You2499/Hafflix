from pathlib import Path
from types import SimpleNamespace

import pytest

from app.domain.models import ProcessingStage
from app.encode.dolby_vision import build_dolby_vision_delivery
from app.encode.ffmpeg import EncodeCommandError, build_video_command
from app.encode.planner import VideoRenditionSpec, build_plan
from app.media import probe
from app.package.hls import HlsAuthor, HlsVideoVariant
from app.worker.dv_handlers import DolbyVisionProductionHandlers
from app.worker.pipeline import OfflinePipeline


def test_dolby_vision_profile_5_uses_hvc1_base_with_dvh1_supplemental() -> None:
    delivery = build_dolby_vision_delivery(5, 6, None)
    assert delivery is not None
    # HEVC base + dvh1 supplemental (HLS-recommended P5 shape): passes
    # manifest QC (hvc1 base + PQ) and keeps base-layer decode for
    # players that ignore the enhancement.
    assert delivery.codecs == "hvc1.1.6.L123.B0"
    assert delivery.video_range == "PQ"
    assert delivery.supplemental_codecs == "dvh1.05.06"


def test_dolby_vision_profile_8_1_has_base_and_supplemental_signals() -> None:
    delivery = build_dolby_vision_delivery(8, 6, 1)
    assert delivery is not None
    assert delivery.codecs == "dvh1.08.06"
    assert delivery.supplemental_codecs == "dvh1.08.06/db1p"
    assert delivery.video_range == "PQ"


def test_unknown_profile_8_compatibility_requires_fallback() -> None:
    assert build_dolby_vision_delivery(8, 6, None) is None
    assert build_dolby_vision_delivery(7, 6, 1) is None


def test_dolby_vision_encode_command_forces_software_hevc() -> None:
    spec = VideoRenditionSpec(
        width=1920,
        height=1080,
        codec="hevc",
        quality_target=94.0,
        max_bitrate_bps=5_000_000,
        color_primaries="bt2020",
        transfer="smpte2084",
        matrix="bt2020nc",
        dolby_vision_profile=8,
        dolby_vision_level=6,
        dolby_vision_compatibility_id=1,
    )
    command = build_video_command(
        Path("in.mp4"), Path("out.mp4"), spec, use_videotoolbox=True
    )
    assert command[command.index("-c:v") + 1] == "libx265"
    assert command[command.index("-dolbyvision") + 1] == "1"
    assert command[command.index("-tag:v") + 1] == "dvh1"
    assert command[command.index("-pix_fmt") + 1] == "yuv420p10le"


def test_dolby_vision_cannot_be_planned_for_h264() -> None:
    spec = VideoRenditionSpec(
        width=1280,
        height=720,
        codec="h264",
        quality_target=94.0,
        max_bitrate_bps=1_000_000,
        dolby_vision_profile=5,
        dolby_vision_level=6,
    )
    with pytest.raises(EncodeCommandError, match="requires HEVC"):
        build_video_command(Path("in.mp4"), Path("out.mp4"), spec)


def test_probe_extracts_dolby_vision_configuration(monkeypatch) -> None:
    payload = {
        "format": {"format_name": "mov,mp4,m4a,3gp,3g2,mj2", "duration": "12.5"},
        "streams": [
            {
                "codec_type": "video",
                "codec_name": "hevc",
                "codec_tag_string": "dvh1",
                "width": 3840,
                "height": 2160,
                "avg_frame_rate": "24/1",
                "duration": "12.5",
                "color_primaries": "bt2020",
                "color_transfer": "smpte2084",
                "color_space": "bt2020nc",
                "profile": "Main 10",
                "pix_fmt": "yuv420p10le",
                "coded_side_data": [
                    {
                        "side_data_type": "DOVI configuration record",
                        "dv_version_major": 1,
                        "dv_version_minor": 0,
                        "dv_profile": 8,
                        "dv_level": 6,
                        "dv_bl_signal_compatibility_id": 1,
                    }
                ],
            },
        ],
    }
    monkeypatch.setattr(
        probe.subprocess,
        "run",
        lambda command, **_: SimpleNamespace(
            stdout=probe.json.dumps(payload),
            stderr="",
            returncode=0,
        ),
    )
    result = probe.probe_file(Path("source.mp4"))
    assert result.video.dolby_vision is True
    assert result.video.dolby_vision_profile == 8
    assert result.video.dolby_vision_level == 6
    assert result.video.dolby_vision_compatibility_id == 1


def test_hls_variant_renders_dolby_vision_supplemental_codecs() -> None:
    variant = HlsVideoVariant(
        "video.m3u8",
        10_000_000,
        9_000_000,
        3840,
        2160,
        "hvc1.2.4.L150.B0",
        24.0,
        "PQ",
        "dvh1.08.06/db1p",
    )
    master = HlsAuthor((variant,)).render_master()
    assert 'CODECS="hvc1.2.4.L150.B0"' in master
    assert 'SUPPLEMENTAL-CODECS="dvh1.08.06/db1p"' in master
    assert "VIDEO-RANGE=PQ" in master


def _source(profile: int | None, level: int | None, compatibility: int | None):
    return SimpleNamespace(
        video=SimpleNamespace(
            width=3840,
            height=2160,
            fps=24.0,
            duration_seconds=10.0,
            video_codec="hevc",
            color_primaries="bt2020",
            transfer="smpte2084",
            matrix="bt2020nc",
            hdr=True,
            dolby_vision=profile is not None,
            profile="Main 10",
            pixel_format="yuv420p10le",
            dolby_vision_profile=profile,
            dolby_vision_level=level,
            dolby_vision_compatibility_id=compatibility,
        ),
        audio=(),
    )


def test_supported_dolby_vision_source_is_carried_to_hevc_plan() -> None:
    plan = build_plan(_source(8, 6, 1))
    assert plan.preserve_dolby_vision is True
    hevc = [item for item in plan.video_renditions if item.codec == "hevc"]
    assert hevc
    assert all(item.dolby_vision_profile == 8 for item in hevc)
    assert all(item.dolby_vision_level == 6 for item in hevc)
    assert all(item.dolby_vision_compatibility_id == 1 for item in hevc)


def test_unknown_dolby_vision_subprofile_falls_back_without_dv_flags() -> None:
    plan = build_plan(_source(8, 6, None))
    assert plan.preserve_dolby_vision is False
    assert all(item.dolby_vision_profile is None for item in plan.video_renditions)


def test_offline_pipeline_uses_dv_aware_production_handlers() -> None:
    pipeline = OfflinePipeline()
    video_handler = pipeline.handlers[ProcessingStage.VIDEO]
    qc_handler = pipeline.handlers[ProcessingStage.QC]
    assert isinstance(video_handler.__self__, DolbyVisionProductionHandlers)
    assert qc_handler.__self__.__class__ is DolbyVisionProductionHandlers
