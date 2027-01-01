from pathlib import Path

import numpy as np

from app.analysis.complexity import _SceneSamples
from app.analysis.scenes import SceneBoundary
from app.encode.vmaf import _weakest_second
from app.package.bandwidth import measure_variant_bitrates
from app.worker.vmaf_handlers import _sample_offsets


def test_motion_inside_long_static_shot_reaches_quality_search() -> None:
    samples = _SceneSamples(SceneBoundary(1, 0, 480), count=2, fps=2)
    for i in range(960):
        # Both ends are static. A rapid sequence occurs far from the midpoint.
        intensity = 255 if 60 < i < 65 and i % 2 else 0
        samples.add(i / 2, np.full((8, 8), intensity, dtype=np.uint8))
    result = samples.finish()
    assert result.peak_time == 31
    assert result.peak_motion == 1
    assert result.motion_score > 0.39
    assert len(samples.closest) == 2
    assert _sample_offsets([], [result.peak_time], 480)[0] == 29


def test_rolling_quality_detects_dip_across_second_boundary() -> None:
    frames = [{"metrics": {"vmaf": value}} for value in [98] * 36 + [75] * 24 + [98] * 36]
    assert _weakest_second(frames, 23.976) == 75
    assert _weakest_second(frames[:10], 24) is None


def test_measured_peak_uses_contiguous_segments_and_excludes_init(tmp_path: Path) -> None:
    directory = tmp_path / "video"
    directory.mkdir()
    (directory / "init.mp4").write_bytes(bytes(100_000))
    lines = ["#EXTM3U", "#EXT-X-TARGETDURATION:6"]
    for i, (duration, size) in enumerate([(6, 6000), (2, 4000), (2, 4000), (0.1, 1000)]):
        name = f"{i}.m4s"
        lines.extend([f"#EXTINF:{duration},", name])
        (directory / name).write_bytes(bytes(size))
    (directory / "playlist.m3u8").write_text("\n".join(lines))
    # The last 4.1s is the peak window. The 0.1s tail alone would give 80 kbps.
    assert measure_variant_bitrates(tmp_path, "video") == (17561, 11882)


def test_texture_peak_inside_a_long_shot_gets_a_distinct_window() -> None:
    samples = _SceneSamples(SceneBoundary(1, 0, 40), count=2, fps=2)
    for i in range(80):
        frame = np.zeros((16, 16), dtype=np.uint8)
        if i == 54:
            frame[::2, ::2] = 255
        samples.add(i / 2, frame)
    scene = samples.finish()
    assert scene.peak_detail > 0
    assert scene.detail_time == 27
    offsets = _sample_offsets([], [5.0, 15.0], 40.0, (5.0, scene.detail_time))
    assert offsets[:3] == [3, 13, 25]
    assert len(offsets) <= 7


def test_uhd_chunk_rate_keeps_peak_room_without_charging_every_scene_for_it() -> None:
    from dataclasses import replace

    from app.encode.encoder import Encoder
    from app.encode.ffmpeg import build_video_segment_command
    from app.encode.planner import VideoRenditionSpec
    from app.encode.scene_rate import SceneRateAllocation, protect_uhd_samples

    spec = VideoRenditionSpec(3840, 2160, "hevc", 94, 20_000_000, uhd_limit_bps=59_682_355)
    shots = (
        SceneRateAllocation(0, 0, 60, 16_000_000, 0.1),
        SceneRateAllocation(1, 60, 119, 16_000_000, 0.1),
        SceneRateAllocation(2, 119, 120, 28_000_000, 0.9),
        SceneRateAllocation(3, 120, 180, 16_000_000, 0.1),
    )
    shots = protect_uhd_samples(shots, 20_000_000, 500_000, [119.0], 4)
    assert [a.bitrate_bps for a in shots] == [16_000_000, 16_000_000, 28_000_000, 20_000_000]
    calm = Encoder._chunk_spec(spec, shots, 0, 60, 16_000_000)
    assert (calm.max_bitrate_bps, calm.peak_bitrate_bps) == (16_000_000, 40_000_000)
    mixed = Encoder._chunk_spec(spec, shots, 60, 60, 16_200_000)
    command = build_video_segment_command(Path("in.mp4"), Path("out.mp4"), mixed, 60, 60)
    graph = command[command.index("-vf") + 1]
    assert graph.index("setpts=PTS-STARTPTS") < graph.index("scale=")
    assert command[command.index("-b:v") + 1] == "20000000"
    assert command[command.index("-maxrate") + 1] == "56000000"
    assert command[command.index("-allow_sw") + 1] == "0"
    saturated = replace(spec, max_bitrate_bps=spec.uhd_limit_bps)
    capped = Encoder._chunk_spec(saturated, shots, 0, 60, 16_000_000)
    assert capped.max_bitrate_bps == spec.uhd_limit_bps
    assert capped.peak_bitrate_bps == 2 * spec.uhd_limit_bps
