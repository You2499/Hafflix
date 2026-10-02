from pathlib import Path

import pytest

from app.encode.ffmpeg import EncodeCommandError, build_audio_copy_command, build_video_command
from app.encode.planner import _fps_factor, _complexity_factor, build_plan, mean_complexity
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
        720,
        1080,
        2160,
    }
    # AV1 is supported end to end but OFF by default (M2 MacBook Air has
    # no AV1 hardware encoder — software SVT-AV1 is too slow): pass
    # ("h264", "hevc", "av1") explicitly to opt in. Default 4K ladder:
    # 2 H.264 (720/1080, universal fallback, no 1440p/4K) + 2 HEVC
    # (1080/2160, quality pick plus Apple fallback).
    assert len(plan.video_renditions) == 4
    by_codec: dict[str, list[int]] = {}
    for item in plan.video_renditions:
        by_codec.setdefault(item.codec, []).append(item.width)
    assert sorted(by_codec["h264"]) == [1280, 1920]
    assert sorted(by_codec["hevc"]) == [1920, 3840]
    assert "av1" not in by_codec


def test_av1_ladder_opt_in() -> None:
    # AV1 is not accommodated: requesting it is rejected, never planned.
    with pytest.raises(ValueError, match="av1 is not accommodated"):
        build_plan(_source(), ("h264", "hevc", "av1"))


def test_1080p_source_is_never_upscaled() -> None:
    plan = build_plan(_source(height=1080))
    assert max(item.height for item in plan.video_renditions) == 1080
    assert all(item.width <= 1920 for item in plan.video_renditions)


def test_near_standard_source_earns_its_rung() -> None:
    # Mutiny-class master: 12 px shy of 3840 wide (0.3%). A fixed pixel
    # gate would cliff-edge at 17 px off — tolerance is proportional (~1%)
    # so any crop noise earns the rung while genuine upscales refuse.
    plan = build_plan(_source(width=3828, height=1908, transfer=None, hdr=False))
    widths = sorted({item.width for item in plan.video_renditions})
    assert 3840 in widths
    by_codec: dict[str, list[int]] = {}
    for item in plan.video_renditions:
        by_codec.setdefault(item.codec, []).append(item.width)
    assert sorted(by_codec["h264"]) == [1280, 1920]
    assert sorted(by_codec["hevc"]) == [1920, 3840]
    top = max(plan.video_renditions, key=lambda item: item.width)
    assert (top.width, top.height) == (3840, 1914)


def test_seventeen_pixels_off_still_earns_rung() -> None:
    plan = build_plan(_source(width=3823, height=1905, transfer=None, hdr=False))
    assert 3840 in {item.width for item in plan.video_renditions}


def test_beyond_one_percent_still_excluded() -> None:
    # 1900 px is 1.05% short of 1920 — past the line where upscaling
    # would spend real bits on invented pixels.
    plan = build_plan(_source(width=1900, height=1068, transfer=None, hdr=False))
    widths = {item.width for item in plan.video_renditions}
    assert 1920 not in widths
    assert max(item.height for item in plan.video_renditions) == 720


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

    # H.264 carries SDR only: HDR sources are tone-mapped to BT.709, so an
    # HLG source yields bt709 flags plus the tonemap filter — never HDR.
    assert spec.tonemap_sdr is True
    assert "-color_primaries" in command
    assert command[command.index("-color_primaries") + 1] == "bt709"
    assert "-color_trc" in command
    assert command[command.index("-color_trc") + 1] == "bt709"
    assert "-colorspace" in command
    assert command[command.index("-colorspace") + 1] == "bt709"
    assert "lut3d=file=" in command[command.index("-vf") + 1]
    assert "hlg_to_bt709.cube" in command[command.index("-vf") + 1]

    hevc_plan = build_plan(_source(), ("hevc",))
    hevc_spec = hevc_plan.video_renditions[-1]
    hevc_command = build_video_command(Path("in.mov"), Path("out.mp4"), hevc_spec)
    assert hevc_spec.tonemap_sdr is False
    assert hevc_command[hevc_command.index("-color_primaries") + 1] == "bt2020"
    assert hevc_command[hevc_command.index("-color_trc") + 1] == "arib-std-b67"
    assert hevc_command[hevc_command.index("-colorspace") + 1] == "bt2020nc"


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

    # 2s GOP density + forced 6s wall-clock keys: 30fps -> 60/30, 23.976 -> 48/24.
    assert modern[modern.index("-g") + 1] == "60"
    assert modern[modern.index("-keyint_min") + 1] == "30"
    assert film[film.index("-g") + 1] == "48"
    assert film[film.index("-keyint_min") + 1] == "24"
    assert legacy[legacy.index("-g") + 1] == "48"
    assert legacy[legacy.index("-keyint_min") + 1] == "24"
    # CFR + timestamp normalization rides every encode; 6s keys on grid.
    assert "-fps_mode" in film and "cfr" in film
    assert "-fps_mode" in film
    assert "-start_at_zero" in film
    assert "-force_key_frames" in film and "gte(t,n_forced*6)" in " ".join(film)
    # CFR bypass: fps filter only normalizes VFR/unknown rates (VT-safe).
    # CFR film sources ride -fps_mode + timebase pin without the filter.
    assert "fps=" not in " ".join(film)
    vfr_film = build_video_command(Path("in.mov"), Path("out.mp4"), spec, fps=23.976, is_vfr=True)
    assert "fps=" in " ".join(vfr_film)


def test_bitrate_ceiling_scales_with_fps_and_complexity() -> None:
    calm_24 = build_plan(_source(), ("hevc",), complexity_mean=0.0)
    busy_24 = build_plan(_source(), ("hevc",), complexity_mean=1.0)
    calm_top = [s for s in calm_24.video_renditions if s.height == 1080][0]
    busy_top = [s for s in busy_24.video_renditions if s.height == 1080][0]
    # Complex content earns headroom over calm content at the same fps.
    assert busy_top.max_bitrate_bps > calm_top.max_bitrate_bps
    # Unknown fps/complexity stay neutral and identical.
    assert _fps_factor(None) == 1.0
    assert _fps_factor(0) == 1.0
    assert _complexity_factor(None) == 1.0
    assert mean_complexity(None) is None
    assert mean_complexity([]) is None
    # fps curve: 24 -> 1.0, 60 -> capped 1.5x.
    assert _fps_factor(23.976) == 1.0
    assert _fps_factor(60.0) == 1.5
    # Complexity curve mirrors the quality-search multiplier (0.75..1.35).
    assert _complexity_factor(0.0) == 0.75
    assert _complexity_factor(1.0) == 1.35
    # Guardrails hold: floor 350k, ceiling 16M regardless of inputs.
    from app.encode.planner import _max_bitrate

    assert _max_bitrate(854, 480, "h264", 120.0, 1.0) <= 16_000_000
    assert _max_bitrate(854, 480, "h264", 24.0, 0.0) >= 350_000


def test_segment_command_places_duration_before_output_and_drops_probe_tax() -> None:
    # Regression: a stale output_index once planted -t AFTER the output
    # path (ffmpeg ignores it) so every chunk encoded the whole movie.
    from app.encode.ffmpeg import build_video_segment_command
    plan = build_plan(_source(), ("h264",))
    spec = plan.video_renditions[-1]
    cmd = build_video_segment_command(Path("in.mov"), Path("out.mp4"), spec, 12.0, 26.0, fps=23.976)
    assert "-probesize" not in cmd and "-analyzeduration" not in cmd
    ti = cmd.index("-t")
    oi = cmd.index(str(Path("out.mp4")))
    assert 0 < ti < oi, f"-t must precede output: {cmd}"
    assert cmd[ti + 1].startswith("26.")
    ssi = cmd.index("-ss")
    assert ssi < cmd.index("-i"), "chunk seek must be input seeking (fast)"
