from pathlib import Path

import pytest

from app.package.trickplay import build_iframe_playlist_plan


def test_iframe_plan_uses_deterministic_ten_second_all_intra_hls() -> None:
    plan = build_iframe_playlist_plan(Path("source.mp4"), Path("out"))
    command = list(plan.command)

    assert plan.playlist_path == Path("out/iframe.m3u8")
    assert command[command.index("-vf") + 1] == "fps=1/10:round=up,scale_vt=320:180,hwdownload,format=nv12"
    assert command[command.index("-c:v") + 1] == "h264_videotoolbox"
    assert command[command.index("-g") + 1] == "1"
    assert command[command.index("-keyint_min") + 1] == "1"
    assert command[command.index("-sc_threshold") + 1] == "0"
    assert command[command.index("-pix_fmt") + 1] == "yuv420p"
    assert command[command.index("-hls_time") + 1] == "10.0"
    assert command[command.index("-hls_playlist_type") + 1] == "vod"
    assert "independent_segments+iframes_only" in command
    assert command[command.index("-hls_segment_filename") + 1] == "out/iframe-%05d.ts"


def test_iframe_plan_rejects_invalid_dimensions_or_interval() -> None:
    with pytest.raises(ValueError, match="dimensions"):
        build_iframe_playlist_plan(Path("source.mp4"), Path("out"), width=0)
    with pytest.raises(ValueError, match="interval"):
        build_iframe_playlist_plan(Path("source.mp4"), Path("out"), interval_seconds=0)
