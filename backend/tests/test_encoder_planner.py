import json
import sys
import subprocess
from pathlib import Path

import pytest

from app.encode.ffmpeg import (
    EncodeCommandError,
    build_audio_copy_command,
    build_video_command,
    build_video_segment_command,
)
from app.encode.planner import (
    VideoRenditionSpec,
    _complexity_factor,
    _fps_factor,
    build_plan,
    mean_complexity,
)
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
    assert [v.width for v in plan.video_renditions if v.codec == "hevc"] == [
        1280, 1920, 2560, 3840
    ]
    assert [v.width for v in plan.video_renditions if v.codec == "h264"] == [
        1280, 1920
    ]
    assert {v.quality_target for v in plan.video_renditions if v.width == 3840} == {94.0}
    assert all(v.tonemap_sdr and not v.is_10bit for v in plan.video_renditions if v.codec == "h264")


@pytest.mark.parametrize("w,h", [(3840, 2160), (2560, 1440), (3840, 1608), (1920, 1080)])
def test_each_family_has_its_own_quality_target(w, h):
    plan = build_plan(_source(width=w, height=h))
    for codec in ("h264", "hevc"):
        streams = [v for v in plan.video_renditions if v.codec == codec]
        assert [r.width for r in streams] == ([1280, 1920] if codec == "h264" else
                                             [r for r in (1280, 1920, 2560, 3840) if r <= w])
        assert streams[-1].quality_target == 94
        assert all(r.quality_target == 92 for r in streams[:-1])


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
    assert sorted(by_codec["hevc"]) == [1280, 1920, 2560, 3840]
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


def test_video_command_requires_videotoolbox() -> None:
    plan = build_plan(_source(), ("hevc",))
    spec = plan.video_renditions[-1]
    with pytest.raises(EncodeCommandError, match="VideoToolbox"):
        build_video_command(Path("in.mov"), Path("out.mp4"), spec, use_videotoolbox=False)
    hardware = build_video_command(Path("in.mov"), Path("out.mp4"), spec, use_videotoolbox=True)

    assert hardware[hardware.index("-allow_sw") + 1] == "0"
    assert hardware[hardware.index("-hwaccel_output_format") + 1] == "videotoolbox_vld"
    assert hardware[hardware.index("-c:v") + 1] == "hevc_videotoolbox"
    assert "+faststart" not in hardware
    assert hardware[hardware.index("-pix_fmt") + 1] == "p010le"


def test_video_command_propagates_exact_color_metadata() -> None:
    plan = build_plan(_source(), ("h264",))
    spec = plan.video_renditions[-1]
    command = build_video_command(Path("in.mov"), Path("out.mp4"), spec)

    assert command[command.index("-pix_fmt") + 1] == "nv12"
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


@pytest.mark.parametrize(("start", "end"), [(52332, 53828), (72509, 78154)])
def test_ntsc_join_excludes_next_chunks_first_frame(start: int, end: int) -> None:
    fps = 24000 / 1001
    spec = VideoRenditionSpec(3840, 2160, "hevc", 94, 28_000_000)
    cmd = build_video_segment_command(
        Path("source.mkv"), Path("out.mp4"), spec, start / fps, (end - start) / fps, fps=fps,
    )
    limit = cmd.index("-frames:v")
    assert cmd.index("-i") < limit < cmd.index("out.mp4")
    assert int(cmd[limit + 1]) == end - start


@pytest.mark.parametrize("offset", [0.0, 3.25, 5.9999999])
def test_late_chunk_keeps_only_the_phase_of_the_keyframe_grid(offset: float) -> None:
    spec = VideoRenditionSpec(3840, 2160, "hevc", 92.0, 5_692_000)

    def expression(start: float) -> str:
        cmd = build_video_segment_command(
            Path("in.mov"), Path("out.mp4"), spec, start, 60.0, use_videotoolbox=True
        )
        assert cmd[cmd.index("-ss") + 1] == f"{start:.6f}"
        return cmd[cmd.index("-force_key_frames") + 1]

    # Input seeking rounds to microseconds, including at a grid boundary.
    assert expression(7200 + offset) == expression(round(offset, 6) % 6)


@pytest.mark.skipif(sys.platform != "darwin", reason="requires VideoToolbox")
def test_segment_keyframes_stay_on_grid_without_replaying_past_cuts(tmp_path: Path) -> None:
    source = tmp_path / "source.mp4"
    target = tmp_path / "chunk.mp4"
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=320x180:r=24:d=73",
            "-c:v", "h264_videotoolbox", "-allow_sw", "0", "-b:v", "150000", str(source),
        ],
        check=True,
    )
    spec = VideoRenditionSpec(320, 180, "h264", 92.0, 150_000)
    command = build_video_segment_command(source, target, spec, 60.5, 12.0, fps=24)
    subprocess.run(command, check=True, capture_output=True)
    probe = subprocess.check_output(
        [
            "ffprobe", "-v", "error", "-show_entries", "packet=pts_time,flags",
            "-of", "json", str(target),
        ]
    )
    packets = json.loads(probe)["packets"]
    first_pts = min(float(p["pts_time"]) for p in packets)
    keys = {
        round((float(p["pts_time"]) - first_pts) * 24)
        for p in packets
        if "K" in p["flags"]
    }
    # The chunk opens with a keyframe, then hits movie times 66s and 72s
    # alongside the normal two-second GOPs. No catch-up burst at the start.
    assert {0, int(5.5 * 24), int(11.5 * 24)} <= keys
    assert not keys.intersection(range(1, 24))


@pytest.mark.parametrize(
    "codec,initial,upper", [("hevc", 42_042_440, 59_682_355)]
)
def test_uhd_ceiling_has_room_for_outliers(codec, initial, upper) -> None:
    from dataclasses import replace

    source = _source()
    source = replace(source, video=replace(source.video, fps=24000 / 1001))
    plan = build_plan(source, (codec,), complexity_mean=0.3349825528078774)
    top = plan.video_renditions[-1]
    assert top.max_bitrate_bps == initial
    assert top.uhd_limit_bps == upper
    assert all(v.uhd_limit_bps is None for v in plan.video_renditions[:-1])

def test_avc_only_request_can_never_reintroduce_uhd() -> None:
    plan = build_plan(_source(), ("h264",))
    assert [r.width for r in plan.video_renditions] == [1280, 1920]
    assert all(r.uhd_limit_bps is None for r in plan.video_renditions)
