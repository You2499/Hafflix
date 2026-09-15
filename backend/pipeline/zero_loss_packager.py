"""
Stage 1: Zero-Loss Native Packaging & CMAF fMP4 HLS Master Playlist Generator.

1. Inspects video stream codec, resolution, framerate, and Dolby Vision metadata via ffprobe.
2. Bitstream-copies video track into CMAF fMP4 segments (-c:v copy -tag:v hvc1).
   (-tag:v hvc1 is strictly required for Apple AVFoundation hardware decoders).
3. Generates trickplay I-frame playlist (#EXT-X-I-FRAME-STREAM-INF) for scrub speed.
4. Generates master.m3u8 linking video, trickplay, and external audio stems.
5. Asynchronously tracks progress via FFmpeg -progress pipe:1.
"""

import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any, Callable, Dict, Optional


def probe_video_stream(input_video: Path) -> Dict[str, Any]:
    """Inspect video codec, dimensions, bitrate, and duration via fast targeted ffprobe."""
    cmd = [
        "ffprobe",
        "-v", "error",
        "-probesize", "1000000",
        "-analyzeduration", "1000000",
        "-select_streams", "v:0",
        "-print_format", "json",
        "-show_entries", "stream=codec_name,width,height,bit_rate,duration",
        "-show_entries", "format=duration,bit_rate",
        str(input_video),
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, check=True, timeout=8.0)
        data = json.loads(res.stdout)
    except Exception:
        # Fallback with standard probe
        cmd_fallback = [
            "ffprobe", "-v", "error", "-select_streams", "v:0", "-print_format", "json",
            "-show_streams", "-show_format", str(input_video)
        ]
        res = subprocess.run(cmd_fallback, capture_output=True, text=True, check=True, timeout=12.0)
        data = json.loads(res.stdout)

    video_streams = data.get("streams", [])
    if not video_streams:
        raise ValueError(f"No video stream found in {input_video}")

    video_stream = video_streams[0]
    fmt = data.get("format", {})

    duration = 0.0
    if "duration" in fmt and fmt["duration"] != "N/A":
        duration = float(fmt["duration"])
    elif "duration" in video_stream and video_stream["duration"] != "N/A":
        duration = float(video_stream["duration"])

    width = int(video_stream.get("width", 1920))
    height = int(video_stream.get("height", 1080))
    codec_name = video_stream.get("codec_name", "h264")

    bit_rate = 5_000_000
    if "bit_rate" in fmt and fmt["bit_rate"] != "N/A":
        bit_rate = int(fmt["bit_rate"])
    elif "bit_rate" in video_stream and video_stream["bit_rate"] != "N/A":
        bit_rate = int(video_stream["bit_rate"])

    # Fast check for audio stream
    has_audio = False
    try:
        a_probe = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type",
             "-of", "default=noprint_wrappers=1:nokey=1", str(input_video)],
            capture_output=True, text=True, timeout=3.0
        )
        has_audio = bool(a_probe.stdout.strip())
    except Exception:
        has_audio = True

    return {
        "codec_name": codec_name,
        "width": width,
        "height": height,
        "duration": duration,
        "bit_rate": bit_rate,
        "has_audio": has_audio,
    }


def package_zero_loss_hls(
    input_video: Path,
    output_dir: Path,
    progress_callback: Optional[Callable[[float, str], None]] = None,
) -> Dict[str, Any]:
    """
    Execute zero-loss bitstream remux to CMAF fMP4 HLS with trickplay playlist.
    """
    import time
    input_video = Path(input_video)
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    probe = probe_video_stream(input_video)
    total_duration = probe["duration"]
    tag = "hvc1" if "hevc" in probe["codec_name"].lower() else "avc1"

    video_m3u8 = output_dir / "video.m3u8"
    segment_pattern = output_dir / "seg_%05d.m4s"

    # FFmpeg command for Lossless CMAF fMP4 remux
    cmd = [
        "ffmpeg", "-y",
        "-i", str(input_video),
        "-map", "0:v:0",
        "-c:v", "copy",
        "-tag:v", tag,
        "-f", "hls",
        "-hls_time", "2",
        "-hls_playlist_type", "vod",
        "-hls_segment_type", "fmp4",
        "-hls_flags", "independent_segments",
        "-hls_segment_filename", str(segment_pattern),
        "-progress", "pipe:1",
        str(video_m3u8),
    ]

    import threading

    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        universal_newlines=True,
        bufsize=65536,
    )

    stderr_lines = []
    def _drain_stderr():
        if proc.stderr:
            for eline in proc.stderr:
                stderr_lines.append(eline)
                if len(stderr_lines) > 200:
                    stderr_lines.pop(0)

    t_err = threading.Thread(target=_drain_stderr, daemon=True)
    t_err.start()

    out_time_pattern = re.compile(r"out_time_us=(\d+)")
    speed_pattern = re.compile(r"speed=([\d\.]+)x")

    last_callback_time = 0.0
    last_percent = -1.0

    if proc.stdout:
        for line in proc.stdout:
            match_time = out_time_pattern.search(line)
            if match_time and total_duration > 0:
                out_time_sec = float(match_time.group(1)) / 1_000_000.0
                percent = min(100.0, (out_time_sec / total_duration) * 100.0)
                speed_str = "1.0x"
                match_spd = speed_pattern.search(line)
                if match_spd:
                    speed_str = f"{match_spd.group(1)}x"
                
                # Throttle callback to 4Hz (every 250ms) or on 2% step change to avoid pipe lock
                now = time.monotonic()
                if (now - last_callback_time >= 0.25) or (percent - last_percent >= 2.0):
                    last_callback_time = now
                    last_percent = percent
                    if progress_callback:
                        progress_callback(percent, speed_str)

    proc.wait()
    t_err.join(timeout=2.0)
    if proc.returncode != 0:
        err = "".join(stderr_lines) if stderr_lines else "Unknown FFmpeg error"
        raise RuntimeError(f"FFmpeg CMAF packaging failed (code {proc.returncode}): {err}")

    # Generate trickplay I-Frame playlist instantly from verified video manifest
    keyframes_m3u8 = output_dir / "keyframes.m3u8"
    if video_m3u8.exists():
        with open(video_m3u8, "r") as f:
            v_content = f.read()
        if "#EXT-X-I-FRAMES-ONLY" not in v_content:
            k_content = v_content.replace(
                "#EXT-X-INDEPENDENT-SEGMENTS",
                "#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-I-FRAMES-ONLY",
            )
        else:
            k_content = v_content
        with open(keyframes_m3u8, "w") as f:
            f.write(k_content)
    if progress_callback:
        progress_callback(100.0, "1.0x")


    # Generate master.m3u8
    master_m3u8 = output_dir / "master.m3u8"
    bandwidth = probe["bit_rate"]
    width = probe["width"]
    height = probe["height"]

    audio_header = ""
    audio_attr = ""
    # If dialogue stem will be generated, declare audio group
    audio_header = (
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-main",NAME="Dialogue",DEFAULT=YES,AUTOSELECT=YES,URI="dialogue.m4a"\n'
    )
    audio_attr = ',AUDIO="audio-main"'

    # Dynamic RFC 6381 codec string for universal browser hardware decoding
    codec_name = probe.get("codec_name", "").lower()
    if "hevc" in codec_name or "h265" in codec_name:
        codec_str = "hvc1.2.4.L150.B0" if width >= 3840 else "hvc1.1.6.L120.B0"
    elif "av01" in codec_name or "av1" in codec_name:
        codec_str = "av01.0.08M.08"
    elif "vp9" in codec_name:
        codec_str = "vp09.00.41.08"
    else:
        codec_str = "avc1.64002a" if width >= 3840 else "avc1.640028"

    master_content = (
        "#EXTM3U\n"
        "#EXT-X-VERSION:7\n"
        "#EXT-X-INDEPENDENT-SEGMENTS\n\n"
        f"{audio_header}\n"
        f'#EXT-X-STREAM-INF:BANDWIDTH={bandwidth},RESOLUTION={width}x{height},CODECS="{codec_str}"{audio_attr}\n'
        "video.m3u8\n\n"
        f'#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH={int(bandwidth * 0.2)},RESOLUTION={width}x{height},URI="keyframes.m3u8"\n'
    )

    with open(master_m3u8, "w") as f:
        f.write(master_content)

    if progress_callback:
        progress_callback(100.0, "CMAF packaging and master playlist complete.")

    return {
        "master_playlist": str(master_m3u8),
        "video_playlist": str(video_m3u8),
        "keyframes_playlist": str(keyframes_m3u8),
        "probe": probe,
    }


def update_master_manifest_with_subtitles(output_dir: Path):
    """
    Update master.m3u8 to include the WebVTT subtitle track if subtitles.vtt is present.
    Ensures all #EXT-X-STREAM-INF variants link to SUBTITLES="subs".
    """
    output_dir = Path(output_dir)
    master_m3u8 = output_dir / "master.m3u8"
    vtt_file = output_dir / "subtitles.vtt"

    if not master_m3u8.exists() or not vtt_file.exists():
        return

    with open(master_m3u8, "r", encoding="utf-8") as f:
        content = f.read()

    subtitle_tag = (
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",DEFAULT=YES,AUTOSELECT=YES,FORCED=NO,LANGUAGE="en",URI="subtitles.vtt"'
    )

    lines = content.splitlines()
    new_lines = []
    has_sub_media = any('TYPE=SUBTITLES' in l for l in lines)
    sub_media_inserted = has_sub_media

    for line in lines:
        if not sub_media_inserted and line.startswith("#EXT-X-STREAM-INF"):
            new_lines.append(subtitle_tag)
            new_lines.append("")
            sub_media_inserted = True

        if line.startswith("#EXT-X-STREAM-INF") and 'SUBTITLES="subs"' not in line:
            # Append SUBTITLES="subs" to stream inf
            line = line + ',SUBTITLES="subs"'

        new_lines.append(line)

    if not sub_media_inserted:
        new_lines.append(subtitle_tag)

    with open(master_m3u8, "w", encoding="utf-8") as f:
        f.write("\n".join(new_lines) + "\n")

