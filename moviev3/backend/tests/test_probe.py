from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from app.media import probe


def _completed(stdout: str, returncode: int = 0, stderr: str = "") -> SimpleNamespace:
    return SimpleNamespace(stdout=stdout, stderr=stderr, returncode=returncode)


def test_probe_file_parses_video_color_audio_and_dolby_vision(monkeypatch) -> None:
    payload = {
        "format": {"format_name": "mov,mp4,m4a,3gp,3g2,mj2", "duration": "12.5"},
        "streams": [
            {
                "codec_type": "video",
                "codec_name": "hevc",
                "codec_tag_string": "dvh1",
                "width": 3840,
                "height": 2160,
                "avg_frame_rate": "30000/1001",
                "duration": "12.4",
                "color_primaries": "bt2020",
                "color_transfer": "smpte2084",
                "color_space": "bt2020nc",
                "profile": "Main 10",
                "pix_fmt": "yuv420p10le",
                "tags": {"language": "en"},
                "side_data_list": [],
            },
            {
                "codec_type": "audio",
                "codec_name": "aac",
                "channels": 2,
                "sample_rate": "48000",
                "bit_rate": "256000",
                "channel_layout": "stereo",
                "tags": {"language": "en"},
            },
        ],
    }
    monkeypatch.setattr(
        probe.subprocess,
        "run",
        lambda command, **_: _completed(probe.json.dumps(payload)),
    )

    result = probe.probe_file(Path("/tmp/source.mp4"))

    assert result.format_name.startswith("mov")
    assert result.duration_seconds == pytest.approx(12.5)
    assert result.video.width == 3840
    assert result.video.height == 2160
    assert result.video.fps == pytest.approx(30000 / 1001)
    assert result.video.hdr is True
    assert result.video.dolby_vision is True
    assert result.video.profile == "Main 10"
    assert result.video.pixel_format == "yuv420p10le"
    assert result.audio[0].index == 0
    assert result.audio[0].codec == "aac"
    assert result.audio[0].channels == 2
    assert result.audio[0].sample_rate == 48000
    assert result.audio[0].bitrate_bps == 256000
    assert result.audio[0].channel_layout == "stereo"
    assert result.audio[0].language == "en"


def test_probe_file_assigns_ffmpeg_audio_ordinals(monkeypatch) -> None:
    payload = {
        "format": {"format_name": "mov", "duration": "5"},
        "streams": [
            {"codec_type": "video", "codec_name": "h264", "width": 1280, "height": 720},
            {"codec_type": "audio", "codec_name": "aac", "channels": 2, "sample_rate": "48000"},
            {"codec_type": "subtitle", "codec_name": "subrip"},
            {"codec_type": "audio", "codec_name": "aac", "channels": 6, "sample_rate": "48000"},
        ],
    }
    monkeypatch.setattr(
        probe.subprocess,
        "run",
        lambda command, **_: _completed(probe.json.dumps(payload)),
    )

    result = probe.probe_file(Path("/tmp/source.mp4"))

    assert [stream.index for stream in result.audio] == [0, 1]


def test_probe_file_rejects_sources_without_video(monkeypatch) -> None:
    payload = {"format": {"format_name": "wav", "duration": "3"}, "streams": []}
    monkeypatch.setattr(
        probe.subprocess,
        "run",
        lambda command, **_: _completed(probe.json.dumps(payload)),
    )

    with pytest.raises(probe.ProbeError, match="no video stream"):
        probe.probe_file(Path("/tmp/audio-only.wav"))


def test_probe_file_surfaces_ffprobe_failures(monkeypatch) -> None:
    monkeypatch.setattr(
        probe.subprocess,
        "run",
        lambda command, **_: _completed("", returncode=1, stderr="invalid data found"),
    )

    with pytest.raises(probe.ProbeError, match="invalid data found"):
        probe.probe_file(Path("/tmp/broken.mp4"))
