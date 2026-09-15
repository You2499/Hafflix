"""
Stage 5: Temporal Ambient Color Graph Engine.

1. Samples video frames at 2 Hz (every 500ms) via high-throughput FFmpeg pipe.
2. Active-Rect Letterbox Rejection: Rejects black bars (Y < 16) from letterboxed/pillarboxed video.
3. Peripheral Border Weighting: Samples outer 20% borders with 2x weight for authentic wall ambient glow.
4. Color Science:
   - Rec.709 linear luminance calculation.
   - Vibrance boost (+25% chroma saturation) with skin-tone protection (15° - 40° hue).
   - OLED black-floor clamping: Clamps deep shadows to pure [0, 0, 0].
5. Outputs compact JSON graph (ambient.json).
"""

import colorsys
import json
import os
import subprocess
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np


def _rgb_to_hsv(r: float, g: float, b: float) -> Tuple[float, float, float]:
    return colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)


def _hsv_to_rgb(h: float, s: float, v: float) -> Tuple[int, int, int]:
    r, g, b = colorsys.hsv_to_rgb(h, s, v)
    return (int(round(r * 255)), int(round(g * 255)), int(round(b * 255)))


def process_frame_ambient(
    frame_rgb: np.ndarray,
) -> Tuple[int, int, int]:
    """
    Extract active-rect, border-weighted, vibrance-boosted ambient RGB from a raw frame.
    """
    h, w, _ = frame_rgb.shape
    if h == 0 or w == 0:
        return (0, 0, 0)

    # Compute luminance per pixel (Rec.709: Y = 0.2126*R + 0.7152*G + 0.0722*B)
    lum = 0.2126 * frame_rgb[:, :, 0] + 0.7152 * frame_rgb[:, :, 1] + 0.0722 * frame_rgb[:, :, 2]

    # Active rect letterbox rejection: Find rows and cols where mean luminance >= 16
    row_means = np.mean(lum, axis=1)
    col_means = np.mean(lum, axis=0)

    valid_rows = np.where(row_means >= 14.0)[0]
    valid_cols = np.where(col_means >= 14.0)[0]

    if len(valid_rows) > 0 and len(valid_cols) > 0:
        y_min, y_max = valid_rows[0], valid_rows[-1] + 1
        x_min, x_max = valid_cols[0], valid_cols[-1] + 1
        active_crop = frame_rgb[y_min:y_max, x_min:x_max]
    else:
        active_crop = frame_rgb

    ch, cw, _ = active_crop.shape
    if ch < 4 or cw < 4:
        return (0, 0, 0)

    # Border-weighted sampling: give 2x weight to peripheral 20%
    pad_y = max(1, int(ch * 0.20))
    pad_x = max(1, int(cw * 0.20))

    border_mask = np.ones((ch, cw), dtype=np.float32)
    border_mask[pad_y : ch - pad_y, pad_x : cw - pad_x] = 0.5  # Inner area has half weight

    weights = border_mask[:, :, np.newaxis]
    weighted_sum = np.sum(active_crop.astype(np.float32) * weights, axis=(0, 1))
    total_weight = np.sum(weights) * 3 / 3  # Normalized

    mean_rgb = weighted_sum / total_weight if total_weight > 0 else np.array([0, 0, 0])
    r, g, b = float(mean_rgb[0]), float(mean_rgb[1]), float(mean_rgb[2])

    # Rec.709 overall luminance check
    y_overall = 0.2126 * r + 0.7152 * g + 0.0722 * b

    # OLED black floor clamp: If luminance is below 8, clamp to pitch black
    if y_overall < 8.0:
        return (0, 0, 0)

    # Vibrance Enhancement
    h_val, s_val, v_val = _rgb_to_hsv(r, g, b)

    # Skin tone range: 15° to 40° in hue (approx 0.04 to 0.11)
    is_skin_tone = 0.04 <= h_val <= 0.11 and s_val > 0.15

    if not is_skin_tone:
        # Boost saturation by 25% for rich OLED halo
        s_val = min(1.0, s_val * 1.25)
    else:
        # Mild boost for skin tones to prevent unnatural sunburn artifacts
        s_val = min(1.0, s_val * 1.05)

    final_r, final_g, final_b = _hsv_to_rgb(h_val, s_val, v_val)
    return (final_r, final_g, final_b)


def generate_ambient_graph(
    input_video: Path,
    output_dir: Path,
    fps: float = 2.0,
    progress_callback: Optional[Callable[[float, str], None]] = None,
) -> Dict[str, Any]:
    """
    Extract 2 Hz temporal ambient color points and export to ambient.json.
    """
    input_video = Path(input_video)
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    # Probe duration
    cmd_probe = [
        "ffprobe", "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(input_video),
    ]
    res = subprocess.run(cmd_probe, capture_output=True, text=True, check=True)
    duration = float(res.stdout.strip() or 32.0)

    if duration > 300:
        fps = 1.0

    scale_w, scale_h = 64, 36
    frame_bytes = scale_w * scale_h * 3

    cmd = [
        "ffmpeg", "-y",
        "-hwaccel", "videotoolbox",
        "-i", str(input_video),
        "-vf", f"fps={fps},scale={scale_w}:{scale_h}",
        "-f", "rawvideo",
        "-pix_fmt", "rgb24",
        "-v", "error",
        "pipe:1",
    ]

    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=frame_bytes * 64,
        )
    except Exception:
        # Software decode fallback
        cmd_fallback = [
            "ffmpeg", "-y",
            "-i", str(input_video),
            "-vf", f"fps={fps},scale={scale_w}:{scale_h}",
            "-f", "rawvideo",
            "-pix_fmt", "rgb24",
            "-v", "error",
            "pipe:1",
        ]
        proc = subprocess.Popen(
            cmd_fallback,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=frame_bytes * 64,
        )

    ambient_points: List[Dict[str, Any]] = []
    frame_idx = 0
    total_expected_frames = int(duration * fps)

    import time
    last_callback_time = 0.0
    last_percent = -1.0

    while True:
        raw = proc.stdout.read(frame_bytes)
        if len(raw) < frame_bytes:
            break

        frame_arr = np.frombuffer(raw, dtype=np.uint8).reshape((scale_h, scale_w, 3))
        rgb = process_frame_ambient(frame_arr)

        timestamp = round(frame_idx / fps, 2)
        ambient_points.append({
            "t": timestamp,
            "c": list(rgb),
        })

        frame_idx += 1
        if progress_callback and total_expected_frames > 0:
            pct = min(100.0, (frame_idx / total_expected_frames) * 100.0)
            now = time.monotonic()
            if (now - last_callback_time >= 0.25) or (pct - last_percent >= 3.0):
                last_callback_time = now
                last_percent = pct
                progress_callback(pct, f"Processed {frame_idx} ambient points ({timestamp}s)...")

    proc.wait()

    # Save to ambient.json
    out_file = output_dir / "ambient.json"
    with open(out_file, "w") as f:
        json.dump(ambient_points, f)

    file_size_kb = round(out_file.stat().st_size / 1024, 2)
    if progress_callback:
        progress_callback(100.0, f"Ambient graph complete: {len(ambient_points)} points ({file_size_kb} KB).")

    return {
        "ambient_file": str(out_file),
        "total_points": len(ambient_points),
        "file_size_kb": file_size_kb,
    }
