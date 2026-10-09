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
    is_vfr: bool = False,
) -> list[str]:
    if spec.width <= 0 or spec.height <= 0:
        raise EncodeCommandError("video dimensions must be positive")
    if spec.max_bitrate_bps <= 0:
        raise EncodeCommandError("video bitrate must be positive")
    if spec.dolby_vision_profile is not None and spec.codec != "hevc":
        raise EncodeCommandError("Dolby Vision requires HEVC")

    # Decode always in software: VT HW decode fails on 10-bit HEVC
    # (error -78) in this ffmpeg build, and HW frames break fps/scale
    # filters. Encode uses VT HW (fast). Proven: sw-decode+VT-encode does
    # 5s in 1.8s; HW decode writes 0 bytes.
    hwaccel_args: list[str] = []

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
            is_10 = getattr(spec, "is_10bit", False) or spec.transfer in ("smpte2084", "arib-std-b67")
            vt_profile = "main10" if is_10 else "main"
            codec_args = ["-profile:v", vt_profile, "-realtime", "0", "-spatial_aq", "1", "-tag:v", "hvc1"]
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

    # GOP: 2s density (seekable, resilient) + forced 6s wall-clock keys so
    # Shaka cuts always land on IDR. 6s GOP (144@24) is brittle under
    # scene-cut phase noise and still 6.006s vs 6.000s for NTSC — same slope,
    # worse snap distance. 2s GOP + expr forcing is Apple/DASH-IF compliant.
    # NTSC table snap: rounded tags (23.976/29.97/59.94) must map to exact
    # rationals, never Fraction(float).limit_denominator (2997/125 drifts).
    _NTSC_TABLE = (
        (24000 / 1001, "24000/1001"),
        (24.0, "24"),
        (25.0, "25"),
        (30000 / 1001, "30000/1001"),
        (30.0, "30"),
        (50.0, "50"),
        (60000 / 1001, "60000/1001"),
        (60.0, "60"),
    )
    def _snap_cfr(f: float) -> tuple[str, float]:
        for rate, expr in _NTSC_TABLE:
            if abs(f - rate) < 0.05:
                return expr, rate
        r = round(f)
        return (str(r), float(r)) if r > 0 else ("24", 24.0)
    try:
        fps_float = float(fps) if fps else 0.0
    except (TypeError, ValueError):
        fps_float = 0.0
    fps_expr: str | None = None
    fps_rate = 0.0
    if fps_float > 0:
        fps_expr, fps_rate = _snap_cfr(fps_float)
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

    # Rate control: x264/x265 take capped VBR (-b:v == -maxrate with 2x
    # bufsize). SVT-AV1 REJECTS that shape ("Max Bitrate only supported
    # with CRF mode", "CBR not supported") — it takes -b:v alone as a VBR
    # target, verified by probe (2M target -> 2.19M actual). Same converged
    # search bitrate in, sane VBR out.
    if encoder == "libsvtav1":
        rate_args = ["-b:v", str(spec.max_bitrate_bps)]
    else:
    # Constrained VBR: allow 2.0x peak burst headroom for high-complexity/action
    # scenes with a 3.5x VBV buffer, rather than clamping maxrate == b:v (which
    # forces CBR and starves action scenes). HW-only (VideoToolbox + x264/x265
    # share this path; SVT-AV1 takes -b:v alone above). Larger VBV lets a 12M
    # average spike to 24M for a 6s swing segment then fall back for dialogue
    # — same average, correct distribution. Sequential-safe, no extra spawns.
        max_burst_bps = int(spec.max_bitrate_bps * 2.0)
        buffer_size_bps = int(spec.max_bitrate_bps * 3.5)
        rate_args = [
            "-b:v", str(spec.max_bitrate_bps),
            "-maxrate", str(max_burst_bps),
            "-bufsize", str(buffer_size_bps),
        ]

    vf_chain = f"scale={spec.width}:{spec.height}:flags=lanczos"
    # fps filter ONLY when normalizing (VFR or unknown rate). CFR sources
    # bypass: filter is a no-op for them, breaks VT HW (error -78), and costs
    # full-res conversion. -fps_mode cfr + timebase pin still apply always.
    _need_cfr_filter = bool(fps_expr) and (is_vfr or not fps_float)
    if _need_cfr_filter and fps_expr:
        vf_chain += f",fps={fps_expr}:round=near:start_time=0,settb=AVTB,setpts=N/FRAME_RATE/TB"
    elif use_videotoolbox and fps_expr and not is_vfr:
        # CFR on HW: no filter needed; decoder already outputs CFR.
        pass
    if spec.tonemap_sdr:
        # ITU-R BT.2408 compliant 3D LUT tone mapping (PQ/HLG BT.2020 -> BT.709 SDR)
        # preserves mid-tone brightness, avoids washed-out dark SDR modes, and performs
        # smooth highlight knee roll-off. format=yuv420p and setparams guarantee
        # correct BT.709 color tags and TV range across both software and hardware encoders.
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

    # Time-based 6s forcing: guarantees IDR on every Shaka cut regardless of
    # NTSC rounding or scene-cut phase. 2s GOP gives density, expr gives grid.
    force_key_args: list[str] = ["-force_key_frames", "expr:gte(t,n_forced*6)"]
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

    # Explicit limited range on software encodes: previously implicit (and
    # correct by convention), but implicit is exactly how the VideoToolbox
    # tag-propagation bug hid. Software libx264/x265 honor all four tags.
    # CRITICAL: the generic -color_* CLI flags silently drop transfer and
    # primaries for libx264 in modern ffmpeg (only -colorspace lands), so
    # software color MUST ALSO ride -x264-params/-x265-params. Verified by
    # probe: without this, files measure transfer=unknown.
    # Explicit limited range: required across both software and hardware encoders.
    # Omitting on VideoToolbox drops the range tag in VUI causing washed-out/milky
    # blacks in web players.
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
    elif getattr(spec, "is_10bit", False) or spec.transfer in ("smpte2084", "arib-std-b67"):
        pix_fmt = "p010le" if use_videotoolbox else "yuv420p10le"
        command.extend(["-pix_fmt", pix_fmt])
    else:
        command.extend(["-pix_fmt", "yuv420p"])

    command.extend(force_key_args)

    target.parent.mkdir(parents=True, exist_ok=True)
    command.extend(["-movflags", "+faststart", "-f", "mp4", str(target)])
    return command


def build_video_segment_command(
    source: Path,
    target: Path,
    spec: VideoRenditionSpec,
    start_seconds: float,
    duration_seconds: float,
    use_videotoolbox: bool = False,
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
    # Chunk-relative 6s forcing keeps wall-clock grid across chunks.
    command[output_index:output_index] = ["-t", f"{duration_seconds:.6f}"]
    # Replace global expr with chunk-relative offset so keys stay on k*6 wall clock.
    try:
        fki = command.index("-force_key_frames")
        command[fki + 1] = f"expr:gte((t+{start_seconds:.6f}),n_forced*6)"
    except ValueError:
        pass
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
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
        str(target),
    ]
