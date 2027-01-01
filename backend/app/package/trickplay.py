from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from app.media.videotoolbox import VT_INPUT, download_filter


@dataclass(frozen=True)
class IFramePlaylistPlan:
    playlist_path: Path
    command: tuple[str, ...]

    def validate(self) -> None:
        if not self.playlist_path.name.endswith(".m3u8"):
            raise ValueError("I-frame playlist must use an M3U8 path")
        if not self.command or self.command[0] != "ffmpeg":
            raise ValueError("I-frame playlist command must invoke ffmpeg")


# Scrub-preview cadence: 10 s is the Roku/Netflix norm. 2 s granularity is
# imperceptible on a scrub bar and costs ~5x the segments for zero UX gain.
TRICKPLAY_INTERVAL_SECONDS = 10.0


def build_iframe_playlist_plan(
    source: Path,
    output_dir: Path,
    width: int = 320,
    height: int = 180,
    interval_seconds: float = TRICKPLAY_INTERVAL_SECONDS,
    version_token: str | None = None,
    ten_bit: bool = False,
) -> IFramePlaylistPlan:
    if width <= 0 or height <= 0:
        raise ValueError("I-frame rendition dimensions must be positive")
    if interval_seconds <= 0:
        raise ValueError("I-frame interval must be positive")

    output_dir.mkdir(parents=True, exist_ok=True)
    playlist = output_dir / "iframe.m3u8"
    segment_pattern = (
        f"iframe-{version_token}-%05d.ts"
        if version_token
        else "iframe-%05d.ts"
    )
    command = (
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-y",
        *VT_INPUT,
        "-i",
        str(source),
        "-map",
        "0:V:0",
        "-vf",
        f"fps=1/{interval_seconds:g}:round=up,scale_vt={width}:{height},{download_filter(ten_bit)}",
        "-c:v",
        "h264_videotoolbox",
        "-allow_sw", "0",
        "-bf", "0",
        "-b:v", "160000",
        "-g",
        "1",
        "-keyint_min",
        "1",
        "-sc_threshold",
        "0",
        "-pix_fmt",
        "yuv420p",
        "-an",
        "-f",
        "hls",
        "-hls_time",
        str(interval_seconds),
        "-hls_playlist_type",
        "vod",
        "-hls_flags",
        "independent_segments+iframes_only",
        "-hls_segment_filename",
        str(output_dir / segment_pattern),
        str(playlist),
    )
    plan = IFramePlaylistPlan(playlist, command)
    plan.validate()
    return plan
