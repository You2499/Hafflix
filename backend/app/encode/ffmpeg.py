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
    elif spec.codec == "av1":
        # SVT-AV1, always software: Apple Silicon has no AV1 hardware
        # encoder (M1/M2/M3/M4 all lack one; M3+ only decodes AV1), so
        # 4K AV1 runs on CPU - on a fanless Air that is ~0.1x at slow
        # presets. Preset 8 is ~2.5-4x faster than 6 for ~3-5% more bits
        # at matched quality, which the VMAF-guided search absorbs into
        # the converged bitrate. Callers must still pass
        # use_videotoolbox=False (enforced in Encoder); the preset arg is
        # accepted for samples/tests.
        encoder = "libsvtav1"
        codec_args = ["-preset", preset or "8"]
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

    # Rate control: x264/x265 take capped VBR (-b:v == -maxrate with 2x
    # bufsize). SVT-AV1 REJECTS that shape ("Max Bitrate only supported
    # with CRF mode", "CBR not supported") — it takes -b:v alone as a VBR
    # target, verified by probe (2M target -> 2.19M actual). Same converged
    # search bitrate in, sane VBR out.
    if encoder == "libsvtav1":
        rate_args = ["-b:v", str(spec.max_bitrate_bps)]
    else:
        rate_args = [
            "-b:v", str(spec.max_bitrate_bps),
            "-maxrate", str(spec.max_bitrate_bps),
            "-bufsize", str(spec.max_bitrate_bps * 2),
        ]

    vf_chain = f"scale={spec.width}:{spec.height}:flags=lanczos"
    if spec.tonemap_sdr:
        # Tonemap maps PQ/HLG luminance into SDR gamma, but leaves
        # the frames' color properties stamped as bt2020/smpte2084.
        # libx264 takes VUI from the frames, silently overriding the
        # -color_* flags AND -x264-params (probed: matrix landed as
        # bt709 while transfer/primaries stayed smpte2084/bt2020).
        # setparams forces SDR frame properties so the file tags
        # match the SDR manifest the pipeline declares — without it
        # every HDR->SDR fallback fails the color-truth QC gate.
        vf_chain += (
            ",tonemap=hable:desat=0"
            ",setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv"
        )
    elif spec.dolby_vision_profile is None and (
        spec.color_primaries or spec.transfer or spec.matrix
    ):
        # Same disease on the HDR side, mirrored cause: libx265 takes VUI
        # primaries/transfer from the decoded frames, so a source whose
        # container tags lie (DV Profile 8 MKVs stamped bt709, or any
        # mislabeled master) ships PQ pixels tagged bt709 — only matrix
        # lands from the CLI flags. setparams forces the SPEC's tags
        # (the pipeline source of truth) onto the frames. No-op for
        # correctly tagged sources. Deliberately skipped for real Dolby
        # Vision encodes: frame properties there ride with the RPU.
        setparams_parts = []
        if spec.color_primaries:
            setparams_parts.append(f"color_primaries={spec.color_primaries}")
        if spec.transfer:
            setparams_parts.append(f"color_trc={spec.transfer}")
        if spec.matrix:
            setparams_parts.append(f"colorspace={spec.matrix}")
        setparams_parts.append("range=tv")
        vf_chain += ",setparams=" + ":".join(setparams_parts)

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
        vf_chain,
        "-c:v",
        encoder,
        *rate_args,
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

    # Explicit limited range on software encodes: previously implicit (and
    # correct by convention), but implicit is exactly how the VideoToolbox
    # tag-propagation bug hid. Software libx264/x265 honor all four tags.
    # CRITICAL: the generic -color_* CLI flags silently drop transfer and
    # primaries for libx264 in modern ffmpeg (only -colorspace lands), so
    # software color MUST ALSO ride -x264-params/-x265-params. Verified by
    # probe: without this, files measure transfer=unknown.
    if not use_videotoolbox:
        command.extend(["-color_range", "tv"])
    # Software x264/x265 need color on -x264-params (generic flags drop
    # transfer+primaries there). SVT-AV1 honors the generic flags; VT
    # propagates source tags by design.
    if not use_videotoolbox and spec.codec in ("h264", "hevc"):
        x26x = "x264" if spec.codec == "h264" else "x265"
        color_kv: list[str] = []
        if spec.color_primaries:
            color_kv.append(f"colorprim={spec.color_primaries}")
        if spec.transfer:
            color_kv.append(f"transfer={spec.transfer}")
        if spec.matrix:
            color_kv.append(f"colormatrix={spec.matrix}")
        color_kv.append("range=tv")
        command.extend([f"-{x26x}-params", ":".join(color_kv)])

    # SVT-AV1 drops generic color flags the same silent way (probed:
    # transfer=unknown). Color rides the av1_metadata bitstream filter
    # instead (ITU-T H.273 code points). Same values, guaranteed tagged.
    if encoder == "libsvtav1":
        _primaries_map = {"bt709": 1, "bt2020": 9}
        _transfer_map = {"bt709": 1, "smpte2084": 16, "arib-std-b67": 18}
        _matrix_map = {"bt709": 1, "bt2020nc": 9}
        av1_color = (
            "av1_metadata="
            f"color_primaries={_primaries_map.get(spec.color_primaries or '', 1)}"
            f":transfer_characteristics={_transfer_map.get(spec.transfer or '', 1)}"
            f":matrix_coefficients={_matrix_map.get(spec.matrix or '', 1)}"
            f":color_range=0"
        )
        command.extend(["-bsf:v", av1_color])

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
