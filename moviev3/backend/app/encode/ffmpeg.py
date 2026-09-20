from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from app.encode.planner import VideoRenditionSpec


class EncodeCommandError(ValueError):
    pass


def build_video_command(
    source: Path,
    target: Path,
    spec: VideoRenditionSpec,
    use_videotoolbox: bool = False,
    forced_key_frames: Sequence[float] | None = None,
    preset: str | None = None,
    fps: float | None = None,
) -> list[str]:
    if spec.width <= 0 or spec.height <= 0:
        raise EncodeCommandError("video dimensions must be positive")
    if spec.max_bitrate_bps <= 0:
        raise EncodeCommandError("video bitrate must be positive")
    if spec.dolby_vision_profile is not None and spec.codec != "hevc":
        raise EncodeCommandError("Dolby Vision requires HEVC")

    hwaccel_args: list[str] = []
    if use_videotoolbox:
        hwaccel_args = ["-hwaccel", "videotoolbox"]

    if spec.codec == "h264":
        encoder = "h264_videotoolbox" if use_videotoolbox else "libx264"
        codec_args = (
            ["-profile:v", "high", "-realtime", "0"]
            if use_videotoolbox
            else ["-profile:v", "high", *(["-preset", preset] if preset else [])]
        )
    elif spec.codec == "hevc":
        if spec.dolby_vision_profile is not None:
            encoder = "libx265"
            codec_args = list(["-preset", preset] if preset else [])
        elif use_videotoolbox:
            encoder = "hevc_videotoolbox"
            codec_args = ["-realtime", "0", "-spatial_aq", "1", "-tag:v", "hvc1"]
        else:
            encoder = "libx265"
            codec_args = ["-tag:v", "hvc1", *(["-preset", preset] if preset else [])]
    else:
        raise EncodeCommandError(f"unsupported video codec: {spec.codec}")

    # GOP ceiling is derived from the source frame rate (~2 s) so segments
    # stay GOP-aligned at any fps; scene-cut detection stays ON so the
    # encoder opens new GOPs on real cuts and varies quantization per scene
    # (in-rung content adaptivity: static dialogue costs fewer bits than
    # action under the same maxrate ceiling). Falls back to the historic
    # 48/24 when fps is unknown.
    try:
        fps_int = int(round(float(fps))) if fps else 0
    except (TypeError, ValueError):
        fps_int = 0
    if fps_int <= 0:
        gop, keyint_min = 48, 24
    else:
        gop, keyint_min = max(24, fps_int * 2), max(12, fps_int)
    gop_args = [
        "-g",
        str(gop),
        "-keyint_min",
        str(keyint_min),
        "-sc_threshold",
        "40",
        "-flags",
        "+cgop",
    ]

    command = [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-y",
        *hwaccel_args,
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-vf",
        f"scale={spec.width}:{spec.height}:flags=lanczos",
        "-c:v",
        encoder,
        "-b:v",
        str(spec.max_bitrate_bps),
        "-maxrate",
        str(spec.max_bitrate_bps),
        "-bufsize",
        str(spec.max_bitrate_bps * 2),
        *codec_args,
        *gop_args,
        "-an",
    ]

    for flag, value in (
        ("-color_primaries", spec.color_primaries),
        ("-color_trc", spec.transfer),
        ("-colorspace", spec.matrix),
    ):
        if value:
            command.extend([flag, value])

    if spec.dolby_vision_profile is not None:
        command.extend(
            [
                "-pix_fmt",
                "yuv420p10le",
                "-dolbyvision",
                "1",
                "-tag:v",
                "dvh1",
            ]
        )
    elif spec.transfer in ("smpte2084", "arib-std-b67"):
        command.extend(["-pix_fmt", "yuv420p10le"])
    else:
        command.extend(["-pix_fmt", "yuv420p"])

    if forced_key_frames:
        timestamps = ",".join(f"{ts:.6f}" for ts in forced_key_frames)
        command.extend(["-force_key_frames", timestamps])

    target.parent.mkdir(parents=True, exist_ok=True)
    command.extend(["-f", "mp4", str(target)])
    return command


def build_video_segment_command(
    source: Path,
    target: Path,
    spec: VideoRenditionSpec,
    start_seconds: float,
    duration_seconds: float,
    use_videotoolbox: bool = False,
) -> list[str]:
    if start_seconds < 0:
        raise EncodeCommandError("scene start must be non-negative")
    if duration_seconds <= 0:
        raise EncodeCommandError("scene duration must be positive")
    command = build_video_command(
        source,
        target,
        spec,
        use_videotoolbox=use_videotoolbox,
    )
    input_index = command.index("-i")
    command[input_index:input_index] = ["-ss", f"{start_seconds:.6f}"]
    output_index = command.index(str(target))
    command[output_index:output_index] = ["-t", f"{duration_seconds:.6f}"]
    return command


def build_video_concat_command(
    concat_file: Path,
    target: Path,
) -> list[str]:
    target.parent.mkdir(parents=True, exist_ok=True)
    return [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        str(concat_file),
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
        str(target),
    ]


def build_audio_copy_command(
    source: Path,
    target: Path,
    stream_index: int = 0,
) -> list[str]:
    if stream_index < 0:
        raise EncodeCommandError("audio stream index must be non-negative")
    target.parent.mkdir(parents=True, exist_ok=True)
    return [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-y",
        "-i",
        str(source),
        "-map",
        f"0:a:{stream_index}",
        "-c:a",
        "copy",
        "-vn",
        "-f",
        "mp4",
        str(target),
    ]


def build_audio_transcode_command(
    source: Path,
    target: Path,
    channels: int,
    sample_rate_hz: int,
    bitrate_bps: int,
    stream_index: int = 0,
) -> list[str]:
    if channels <= 0 or sample_rate_hz <= 0 or bitrate_bps <= 0:
        raise EncodeCommandError("audio delivery parameters must be positive")
    if stream_index < 0:
        raise EncodeCommandError("audio stream index must be non-negative")
    target.parent.mkdir(parents=True, exist_ok=True)
    return [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-y",
        "-i",
        str(source),
        "-map",
        f"0:a:{stream_index}",
        "-c:a",
        "aac",
        "-b:a",
        str(bitrate_bps),
        "-ac",
        str(channels),
        "-ar",
        str(sample_rate_hz),
        "-vn",
        "-f",
        "mp4",
        str(target),
    ]
