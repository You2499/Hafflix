from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

from app.config import settings


@dataclass(frozen=True)
class SourceVideoFacts:
    width: int
    height: int
    fps: float
    duration_seconds: float
    video_codec: str
    color_primaries: str | None
    transfer: str | None
    matrix: str | None
    hdr: bool
    dolby_vision: bool
    profile: str | None
    pixel_format: str | None
    dolby_vision_profile: int | None = None
    dolby_vision_level: int | None = None
    dolby_vision_compatibility_id: int | None = None

    @property
    def codec(self) -> str:
        return self.video_codec

    @property
    def primaries(self) -> str | None:
        return self.color_primaries


@dataclass(frozen=True)
class SourceAudioFacts:
    codec: str = "unknown"
    channels: int = 0
    sample_rate: int = 0
    language: str | None = None
    bitrate_bps: int | None = None
    channel_layout: str | None = None
    index: int = 0

    @property
    def sample_rate_hz(self) -> int:
        return self.sample_rate


@dataclass(frozen=True)
class SourceSubtitleFacts:
    index: int
    codec: str
    language: str | None = None
    title: str | None = None


@dataclass(frozen=True)
class SourceProbe:
    format_name: str
    duration_seconds: float
    video: SourceVideoFacts
    audio: tuple[SourceAudioFacts, ...]
    subtitles: tuple[SourceSubtitleFacts, ...] = ()


class ProbeError(RuntimeError):
    pass


def _float(value: object, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _optional_int(value: object) -> int | None:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return None


def _fps(value: str | None) -> float:
    if not value:
        return 0.0
    try:
        return float(Fraction(value))
    except (ValueError, ZeroDivisionError):
        return 0.0


def _dolby_vision_config(
    stream: dict[str, object],
) -> tuple[int | None, int | None, int | None]:
    side_data = [*(stream.get("side_data_list") or []), *(stream.get("coded_side_data") or [])]
    for item in side_data:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("side_data_type", "")).lower()
        if "dolby vision" not in kind and "dovi" not in kind:
            continue
        return (
            _optional_int(item.get("dv_profile")),
            _optional_int(item.get("dv_level")),
            _optional_int(item.get("dv_bl_signal_compatibility_id")),
        )
    return None, None, None


def probe_file(path: Path) -> SourceProbe:
    command = [
        settings.ffprobe_binary,
        "-v",
        "error",
        "-show_streams",
        "-show_format",
        "-of",
        "json",
        str(path),
    ]
    try:
        completed = subprocess.run(command, capture_output=True, text=True, check=False)
    except OSError as exc:
        raise ProbeError(f"unable to execute ffprobe: {exc}") from exc
    if completed.returncode != 0:
        raise ProbeError(completed.stderr.strip() or "ffprobe failed")
    try:
        payload = json.loads(completed.stdout)
    except json.JSONDecodeError as exc:
        raise ProbeError("ffprobe returned invalid JSON") from exc

    streams = payload.get("streams", [])
    non_cover_videos = [
        stream
        for stream in streams
        if stream.get("codec_type") == "video"
        and not (stream.get("disposition") or {}).get("attached_pic")
    ]
    videos = non_cover_videos or [stream for stream in streams if stream.get("codec_type") == "video"]
    if not videos:
        raise ProbeError("source contains no video stream")
    video = videos[0]
    if int(video.get("width") or 0) <= 0 or int(video.get("height") or 0) <= 0:
        raise ProbeError("source video dimensions are missing or invalid")
    side_data = [*(video.get("side_data_list") or []), *(video.get("coded_side_data") or [])]
    transfer = video.get("color_transfer")
    color_primaries = video.get("color_primaries")
    matrix = video.get("color_space")
    dv_profile, dv_level, dv_compatibility = _dolby_vision_config(video)
    dolby_vision = any(
        "dolby vision" in str(item.get("side_data_type", "")).lower()
        for item in side_data
        if isinstance(item, dict)
    ) or str(video.get("codec_tag_string", "")).lower() in {"dvh1", "dvhe", "dvav"}
    transfer_lower = str(transfer or "").lower()
    hdr = transfer_lower in {"smpte2084", "arib-std-b67"} or dolby_vision
    duration = _float(
        (payload.get("format") or {}).get("duration"),
        _float(video.get("duration")),
    )

    audio: list[SourceAudioFacts] = []
    for stream in streams:
        if stream.get("codec_type") != "audio":
            continue
        audio_index = len(audio)
        stream_tags = stream.get("tags") or {}
        layout = stream.get("channel_layout") or stream.get("ch_layout")
        if not layout:
            layouts = stream.get("channel_layouts") or stream.get("ch_layouts")
            if isinstance(layouts, list) and layouts:
                first = layouts[0]
                layout = first.get("name") if isinstance(first, dict) else str(first)
        audio.append(
            SourceAudioFacts(
                codec=str(stream.get("codec_name", "unknown")),
                channels=int(stream.get("channels") or 0),
                sample_rate=int(float(stream.get("sample_rate") or 0)),
                # Never inherit the VIDEO track language: an untagged audio
                # track is "und", not whatever the video claims.
                language=stream_tags.get("language"),
                bitrate_bps=int(stream["bit_rate"]) if stream.get("bit_rate") else None,
                channel_layout=layout,
                index=audio_index,
            )
        )

    subtitles: list[SourceSubtitleFacts] = []
    for stream in streams:
        if stream.get("codec_type") == "subtitle":
            st_tags = stream.get("tags") or {}
            subtitles.append(
                SourceSubtitleFacts(
                    index=int(stream.get("index") or len(subtitles)),
                    codec=str(stream.get("codec_name") or "unknown").lower(),
                    language=st_tags.get("language"),
                    title=st_tags.get("title"),
                )
            )

    return SourceProbe(
        format_name=str((payload.get("format") or {}).get("format_name", "unknown")),
        duration_seconds=duration,
        video=SourceVideoFacts(
            width=int(video.get("width") or 0),
            height=int(video.get("height") or 0),
            fps=_fps(video.get("avg_frame_rate") or video.get("r_frame_rate")),
            duration_seconds=_float(video.get("duration"), duration),
            video_codec=str(video.get("codec_name", "unknown")),
            color_primaries=color_primaries,
            transfer=transfer,
            matrix=matrix,
            hdr=hdr,
            dolby_vision=dolby_vision,
            profile=video.get("profile"),
            pixel_format=video.get("pix_fmt"),
            dolby_vision_profile=dv_profile,
            dolby_vision_level=dv_level,
            dolby_vision_compatibility_id=dv_compatibility,
        ),
        audio=tuple(audio),
        subtitles=tuple(subtitles),
    )
