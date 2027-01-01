from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

from app.config import settings


def snap_cfr_expr(avg: str | None, r: str | None) -> tuple[str, float]:
    """Pick the closest rate. Exact 24 and 30 also fall inside NTSC tolerance."""
    for raw in (avg, r):
        try:
            base = float(Fraction(raw or "0"))
        except (ValueError, ZeroDivisionError):
            continue
        if base > 0:
            break
    else:
        return "24", 24.0
    rates = ("24000/1001", "24", "25", "30000/1001", "30", "50", "60000/1001", "60")
    closest = min(rates, key=lambda label: abs(float(Fraction(label)) - base))
    rate = float(Fraction(closest))
    if abs(base - rate) < 0.05:
        return closest, rate
    return str(max(1, round(base))), float(max(1, round(base)))


def is_vfr(avg: str | None, r: str | None, nb_frames=None, duration=None) -> bool:
    try:
        from fractions import Fraction
        a = float(Fraction(avg)) if avg else 0.0
        rr = float(Fraction(r)) if r else 0.0
        if a and rr and abs(a-rr)/max(a,rr) > 0.005:
            return True
        if nb_frames and duration and a:
            expect = float(nb_frames)/float(duration)
            if abs(expect-a)/max(a,1e-6) > 0.01:
                return True
    except Exception:
        pass
    return False


@dataclass(frozen=True)
class SourceVideoFacts:
    width: int
    height: int
    fps: float
    duration_seconds: float
    fps_exact: str = "24"
    r_frame_rate: str | None = None
    avg_frame_rate: str | None = None
    vfr: bool = False
    start_time_seconds: float | None = None
    video_codec: str = "unknown"
    color_primaries: str | None = None
    transfer: str | None = None
    matrix: str | None = None
    hdr: bool = False
    dolby_vision: bool = False
    profile: str | None = None
    pixel_format: str | None = None
    dolby_vision_profile: int | None = None
    dolby_vision_level: int | None = None
    dolby_vision_compatibility_id: int | None = None
    bitrate_bps: int | None = None

    @property
    def codec(self) -> str:
        return self.video_codec

    @property
    def primaries(self) -> str | None:
        return self.color_primaries

    @property
    def is_10bit(self) -> bool:
        if self.pixel_format and "10" in self.pixel_format:
            return True
        if self.profile and "10" in self.profile:
            return True
        return bool(self.hdr or self.dolby_vision)


@dataclass(frozen=True)
class SourceAudioFacts:
    codec: str = "unknown"
    channels: int = 0
    sample_rate: int = 0
    language: str | None = None
    bitrate_bps: int | None = None
    channel_layout: str | None = None
    index: int = 0
    start_time_seconds: float | None = None

    @property
    def sample_rate_hz(self) -> int:
        return self.sample_rate


@dataclass(frozen=True)
class SourceSubtitleFacts:
    index: int
    codec: str
    language: str | None = None
    title: str | None = None
    start_time_seconds: float | None = None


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


def _probe_container(path: Path) -> dict:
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

    return payload


@dataclass(frozen=True)
class DeliveredAudio:
    duration_seconds: float
    audio: tuple[SourceAudioFacts, ...]


def probe_audio(path: Path) -> DeliveredAudio:
    payload = _probe_container(path)
    tracks = [s for s in payload.get("streams", []) if s.get("codec_type") == "audio"]
    if len(tracks) != 1:
        raise ProbeError("Invalid delivered audio track count")
    track = tracks[0]
    duration = _float(track.get("duration"), _float(payload.get("format", {}).get("duration"), 0.0))
    return DeliveredAudio(duration, (SourceAudioFacts(
        codec=track.get("codec_name", "unknown"), channels=int(track.get("channels") or 0),
        sample_rate=int(track.get("sample_rate") or 0),
    ),))


def probe_file(path: Path) -> SourceProbe:
    payload = _probe_container(path)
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
    def _st(s):
        try:
            v = (s or {}).get("start_time")
            return float(v) if v is not None else None
        except Exception:
            return None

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
                start_time_seconds=_st(stream),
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
                    start_time_seconds=_st(stream),
                )
            )

    _avg = video.get("avg_frame_rate")
    _r = video.get("r_frame_rate")
    _expr, _rate = snap_cfr_expr(_avg if isinstance(_avg, str) else None, _r if isinstance(_r, str) else None)
    _vfr = is_vfr(_avg if isinstance(_avg, str) else None, _r if isinstance(_r, str) else None, video.get("nb_frames"), video.get("duration") or duration)
    _fmt_br = (payload.get("format") or {}).get("bit_rate")
    _vid_br = video.get("bit_rate") or _fmt_br
    _video_bitrate = int(_vid_br) if _vid_br and str(_vid_br).isdigit() else None
    return SourceProbe(
        format_name=str((payload.get("format") or {}).get("format_name", "unknown")),
        duration_seconds=duration,
        video=SourceVideoFacts(
            width=int(video.get("width") or 0),
            height=int(video.get("height") or 0),
            fps=_rate or _fps(_avg or _r),
            fps_exact=_expr,
            r_frame_rate=_r if isinstance(_r, str) else None,
            avg_frame_rate=_avg if isinstance(_avg, str) else None,
            vfr=_vfr,
            start_time_seconds=_st(video),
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
            bitrate_bps=_video_bitrate,
        ),
        audio=tuple(audio),
        subtitles=tuple(subtitles),
    )
