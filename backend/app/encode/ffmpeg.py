from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from app.encode.planner import VideoRenditionSpec
from app.media.probe import snap_cfr_expr
from app.media.videotoolbox import VT_INPUT, download_filter


class EncodeCommandError(ValueError):
    pass


def _keyframe_expression(start_seconds: float = 0.0) -> str:
    # Each FFmpeg process restarts both t and n_forced at zero. Carry only
    # the phase within the HLS segment. Adding the full seek time would
    # force one keyframe per frame until every earlier cut was counted.
    interval = 6
    phase = round(start_seconds, 6) % interval
    clock = f"t+{phase:.6f}" if phase else "t"
    return f"expr:gte({clock},n_forced*{interval})"


def video_filter(spec: VideoRenditionSpec, cfr: str | None = None) -> str:
    """Apply the same scale and grade to encoder input and VMAF reference."""
    source_10bit = spec.source_10bit if spec.source_10bit is not None else spec.is_10bit or spec.tonemap_sdr
    vf_chain = download_filter(source_10bit)
    # A fractional input seek leaves the first PTS up to a full frame
    # after zero. Rebase before CFR output or FFmpeg duplicates frame 0.
    vf_chain += f",setpts=PTS-STARTPTS,scale={spec.width}:{spec.height}:flags=lanczos"
    if cfr:
        vf_chain += f",fps={cfr}:round=near:start_time=0,settb=AVTB,setpts=N/FRAME_RATE/TB"
    if spec.tonemap_sdr:
        # ITU-R BT.2408 compliant 3D LUT tone mapping (PQ/HLG BT.2020 -> BT.709 SDR)
        # preserves mid-tone brightness, avoids washed-out dark SDR modes, and performs
        # smooth highlight knee roll-off. format=yuv420p and setparams guarantee
        # correct BT.709 color tags and TV range for VideoToolbox.
        from app.encode.lut import ensure_lut_file

        lut_file = ensure_lut_file(spec.source_transfer)
        vf_chain += (
            f",lut3d=file='{lut_file.as_posix()}':interp=tetrahedral"
            ",format=yuv420p"
            ",setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv"
        )
    elif spec.dolby_vision_profile is None and (
        spec.color_primaries or spec.transfer or spec.matrix
    ):
        setparams_parts = []
        if spec.color_primaries:
            setparams_parts.append(f"color_primaries={spec.color_primaries}")
        if spec.transfer:
            setparams_parts.append(f"color_trc={spec.transfer}")
        if spec.matrix:
            setparams_parts.append(f"colorspace={spec.matrix}")
        setparams_parts.append("range=tv")
        vf_chain += ",setparams=" + ":".join(setparams_parts)

    return vf_chain


def build_video_command(
    source: Path,
    target: Path,
    spec: VideoRenditionSpec,
    use_videotoolbox: bool = True,
    forced_key_frames: Sequence[float] | None = None,
    fps: float | None = None,
    is_vfr: bool = False,
) -> list[str]:
    if spec.width <= 0 or spec.height <= 0:
        raise EncodeCommandError("video dimensions must be positive")
    if spec.max_bitrate_bps <= 0:
        raise EncodeCommandError("video bitrate must be positive")
    if spec.dolby_vision_profile is not None and spec.codec != "hevc":
        raise EncodeCommandError("Dolby Vision requires HEVC")

    if not use_videotoolbox or spec.codec not in ("h264", "hevc"):
        raise EncodeCommandError("Hardware H.264 or HEVC via VideoToolbox is required")
    if spec.dolby_vision_profile is not None:
        raise EncodeCommandError("VideoToolbox cannot encode Dolby Vision RPU metadata")
    encoder = f"{spec.codec}_videotoolbox"
    ten_bit = spec.is_10bit or spec.transfer in ("smpte2084", "arib-std-b67")
    codec_args = ["-allow_sw", "0", "-realtime", "0"]
    if spec.codec == "h264":
        codec_args += ["-profile:v", "high"]
    else:
        codec_args += [
            "-profile:v", "main10" if ten_bit else "main",
            "-spatial_aq", "1", "-tag:v", "hvc1",
        ]

    try:
        fps_float = float(fps) if fps else 0.0
    except (TypeError, ValueError):
        fps_float = 0.0
    fps_expr: str | None = None
    fps_rate = 0.0
    if fps_float > 0:
        fps_expr, fps_rate = snap_cfr_expr(str(fps_float), None)
    try:
        fps_int = int(round(fps_rate)) if fps_rate > 0 else 0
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
    # CFR normalization: fps filter rebuilds PTS from 0 on the CFR grid;
    # muxer uses start_at_zero (NO copyts — copyts preserves source PTS and
    # double-corrects with aresample first_pts=0 / setpts). Timebase pinned
    # so NTSC rates are exact.
    cfr_args = ["-fps_mode", "cfr", "-start_at_zero", "-avoid_negative_ts", "make_zero"]

    # A quiet stretch can lower the requested average without reducing
    # the room for a brief, detailed shot in the same encoder session.
    peak = spec.peak_bitrate_bps or spec.max_bitrate_bps * 2
    if peak < spec.max_bitrate_bps:
        raise EncodeCommandError("Peak rate must cover the average video target")
    rate_args = [
        "-b:v", str(spec.max_bitrate_bps),
        "-maxrate", str(peak),
        "-bufsize", str(int(peak * 1.75)),
    ]
    vf_chain = video_filter(spec, fps_expr if is_vfr else None)

    # Time-based 6s forcing: guarantees IDR on every Shaka cut regardless of
    # NTSC rounding or scene-cut phase. 2s GOP gives density, expr gives grid.
    force_key_args: list[str] = ["-force_key_frames", _keyframe_expression()]
    if forced_key_frames:
        timestamps = ",".join(f"{ts:.6f}" for ts in forced_key_frames)
        force_key_args = ["-force_key_frames", timestamps]
    command = [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-y",
        "-probesize", "100M",
        "-analyzeduration", "100M",
        *VT_INPUT,
        "-i",
        str(source),
        "-map",
        "0:V:0",
        "-map_chapters", "-1",
        "-vf",
        vf_chain,
        "-c:v",
        encoder,
        *rate_args,
        *codec_args,
        *gop_args,
        *cfr_args,
        "-an",
    ]

    for flag, value in (
        ("-color_primaries", spec.color_primaries),
        ("-color_trc", spec.transfer),
        ("-colorspace", spec.matrix),
    ):
        if value:
            command.extend([flag, value])

    # Feed VideoToolbox native bi-planar formats, avoiding a second
    # planar-to-interleaved chroma copy for each 8-bit input frame.
    command.extend(["-color_range", "tv", "-pix_fmt", "p010le" if ten_bit else "nv12"])
    command.extend(force_key_args)

    target.parent.mkdir(parents=True, exist_ok=True)
    # Shaka reads these local intermediates from disk. Moving moov to the
    # front would rewrite all sample, chunk and feature data before packaging.
    command.extend(["-f", "mp4", str(target)])
    return command


def build_video_segment_command(
    source: Path,
    target: Path,
    spec: VideoRenditionSpec,
    start_seconds: float,
    duration_seconds: float,
    use_videotoolbox: bool = True,
    fps: float | None = None,
    segment_index: int = 0,
    is_vfr: bool = False,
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
        fps=fps,
        is_vfr=is_vfr,
    )
    # INPUT seeking (before -i): fast keyframe seek; PTS rebuilt from 0 by
    # fps filter + settb/setpts + start_at_zero (no copyts anywhere on this
    # path, so no preserved source PTS). Output -ss would decode 50+ min.
    input_index = command.index("-i")  # before "-i <source>"
    command[input_index:input_index] = ["-ss", f"{start_seconds:.6f}"]
    # Chunk encodes re-read the same source header every spawn: drop the
    # 100M probe tax here (240 chunks x 100MB re-scans = 24GB of pure
    # overhead that made Rage crawl). Full/single-pass encodes keep it.
    # NOTE: output_index MUST be computed AFTER these deletions — deleting
    # 4 elements first then using a stale index planted `-t` AFTER the
    # output path (ignored by ffmpeg), making every chunk encode the whole
    # movie. That exact bug stalled VIDEO at Chunk 1/240.
    for _flag in ("-probesize", "-analyzeduration"):
        while _flag in command:
            _i = command.index(_flag)
            del command[_i : _i + 2]
    output_index = command.index(str(target))
    command[output_index:output_index] = ["-t", f"{duration_seconds:.6f}"]
    # A Matroska timestamp is rounded to milliseconds. For an NTSC chunk
    # its final -t boundary can include the first frame of the next chunk.
    # Bound CFR output by the number of frames between the two grid points.
    if fps and fps > 0 and not is_vfr:
        first = round(start_seconds * fps)
        end = round((start_seconds + duration_seconds) * fps)
        command[output_index:output_index] = ["-frames:v", str(max(1, end - first))]
    fki = command.index("-force_key_frames")
    command[fki + 1] = _keyframe_expression(start_seconds)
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
        "-fflags",
        "+genpts",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        str(concat_file),
        "-c",
        "copy",
        "-avoid_negative_ts",
        "make_zero",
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
    # Delivery is always 48kHz (planner enforces): 44.1k AAC frames
    # (1024/44100=23.22ms) never integer-align to 6s video segments, so
    # Shaka cuts walk ±ms per segment. aresample async=1:first_pts=0
    # re-times to the CFR grid and strips priming consistently; copyts
    # block rebuilds from 0 with no edit-list offsets.
    out_rate = 48000
    return [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-y",
        "-probesize", "100M",
        "-analyzeduration", "100M",
        "-i",
        str(source),
        "-map",
        f"0:a:{stream_index}",
        "-af",
        f"aresample={out_rate}:async=1000:min_hard_comp=0.040:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo" if channels <= 2 else f"aresample={out_rate}:async=1000:min_hard_comp=0.040:first_pts=0",
        "-c:a",
        "aac",
        "-profile:a", "aac_low",
        "-b:a",
        str(bitrate_bps),
        "-ac",
        str(channels),
        "-ar",
        str(out_rate),
        "-cutoff", "20000",
        "-start_at_zero",
        "-avoid_negative_ts",
        "make_zero",
        "-vn",
        "-f",
        "mp4",
        str(target),
    ]
