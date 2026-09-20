from pathlib import Path

import pytest

from app.encode.ffmpeg import EncodeCommandError, build_audio_copy_command, build_video_command
from app.encode.planner import build_plan
from app.media.probe import SourceAudioFacts, SourceProbe, SourceVideoFacts


def _source(
    *,
    width: int | None = None,
    height: int = 2160,
    transfer: str | None = "arib-std-b67",
    hdr: bool = True,
    dolby_vision: bool = False,
) -> SourceProbe:
    actual_width = width if width is not None else (1920 if height == 1080 else 3840)
    return SourceProbe(
        format_name="mov",
        duration_seconds=60.0,
        video=SourceVideoFacts(
            width=actual_width,
            height=height,
            fps=29.97,
            duration_seconds=60.0,
            video_codec="hevc",
            color_primaries="bt2020",
            transfer=transfer,
            matrix="bt2020nc",
            hdr=hdr,
            dolby_vision=dolby_vision,
            profile="Main 10",
            pixel_format="yuv420p10le",
        ),
        audio=(
            SourceAudioFacts(
                codec="aac",
                channels=6,
                sample_rate=48000,
                language="en",
                bitrate_bps=384000,
                channel_layout="5.1",
            ),
        ),
    )


def test_2160p_source_gets_source_bounded_ladder() -> None:
    plan = build_plan(_source())
    assert {item.height for item in plan.video_renditions} == {
        480,
        720,
        1080,
        1440,
        2160,
    }
    # H.264 is the universal fallback up to 1080p; 1440p+ is HEVC-only,
    # so a 4K source yields 3 H.264 + 5 HEVC renditions instead of 10.
    assert len(plan.video_renditions) == 8
    assert all(
        not (item.codec == "h264" and item.width >= 2560)
        for item in plan.video_renditions
    )


def test_1080p_source_is_never_upscaled() -> None:
    plan = build_plan(_source(height=1080))
    assert max(item.height for item in plan.video_renditions) == 1080
    assert all(item.width <= 1920 for item in plan.video_renditions)


def test_4k_hlg_and_audio_source_metadata_are_preserved() -> None:
    plan = build_plan(_source(), ("hevc",))
    spec = plan.video_renditions[-1]
    audio = plan.audio_deliveries[0]

    assert plan.preserve_hdr is True
    assert plan.preserve_dolby_vision is False
    assert (spec.color_primaries, spec.transfer, spec.matrix) == (
        "bt2020",
        "arib-std-b67",
        "bt2020nc",
    )
    assert (audio.codec, audio.channels, audio.sample_rate_hz) == ("aac", 6, 48000)
    assert audio.source_faithful is True


def test_sdr_plan_does_not_invent_hdr() -> None:
    plan = build_plan(_source(transfer="bt709", hdr=False))
    assert plan.preserve_hdr is False
    assert all(item.transfer == "bt709" for item in plan.video_renditions)


def test_video_command_selects_software_or_videotoolbox_encoder() -> None:
    plan = build_plan(_source(), ("hevc",))
    spec = plan.video_renditions[-1]
    software = build_video_command(Path("in.mov"), Path("out.mp4"), spec)
    hardware = build_video_command(Path("in.mov"), Path("out.mp4"), spec, use_videotoolbox=True)

    assert software[software.index("-c:v") + 1] == "libx265"
    assert hardware[hardware.index("-c:v") + 1] == "hevc_videotoolbox"


def test_video_command_propagates_exact_color_metadata() -> None:
    plan = build_plan(_source(), ("h264",))
    spec = plan.video_renditions[-1]
    command = build_video_command(Path("in.mov"), Path("out.mp4"), spec)

    assert "-color_primaries" in command
    assert command[command.index("-color_primaries") + 1] == "bt2020"
    assert "-color_trc" in command
    assert command[command.index("-color_trc") + 1] == "arib-std-b67"
    assert "-colorspace" in command
    assert command[command.index("-colorspace") + 1] == "bt2020nc"


def test_audio_copy_command_preserves_stream_without_reencoding() -> None:
    command = build_audio_copy_command(Path("in.mov"), Path("audio.mp4"), stream_index=2)
    assert command[command.index("-map") + 1] == "0:a:2"
    assert command[command.index("-c:a") + 1] == "copy"


def test_invalid_codec_and_audio_index_are_rejected() -> None:
    with pytest.raises(ValueError, match="unsupported target video codec"):
        build_plan(_source(), ("vp9",))  # type: ignore[arg-type]
    with pytest.raises(EncodeCommandError, match="non-negative"):
        build_audio_copy_command(Path("in.mov"), Path("audio.mp4"), -1)


def test_video_command_derives_gop_from_source_fps() -> None:
    plan = build_plan(_source(), ("h264",))
    spec = plan.video_renditions[-1]
    modern = build_video_command(Path("in.mov"), Path("out.mp4"), spec, fps=30.0)
    film = build_video_command(Path("in.mov"), Path("out.mp4"), spec, fps=23.976)
    legacy = build_video_command(Path("in.mov"), Path("out.mp4"), spec)

    assert modern[modern.index("-g") + 1] == "60"
    assert modern[modern.index("-keyint_min") + 1] == "30"
    assert film[film.index("-g") + 1] == "48"
    assert film[film.index("-keyint_min") + 1] == "24"
    assert legacy[legacy.index("-g") + 1] == "48"
    assert legacy[legacy.index("-keyint_min") + 1] == "24"
