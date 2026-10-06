"""Adaptive tint extraction from movie poster / artwork using Pillow.

Matches the frontend useAdaptiveTint hue-clustering algorithm:
- Resizes to 48x48
- Converts to HLS colorspace
- Buckets into 12 hue clusters (30° intervals)
- Filters pixels by saturation and luminance
- Weights clusters by frequency * (avg_saturation ** 1.25)
- Harmonizes the dominant cluster into an ambient luminous RGB string
"""

from __future__ import annotations

import colorsys
import logging
from pathlib import Path

from PIL import Image

log = logging.getLogger(__name__)


def extract_tint_from_image_path(image_path: Path | str | None) -> str | None:
    """Extract an authentic adaptive tint RGB string from an image on disk."""
    if not image_path:
        return None
    try:
        path = Path(image_path)
        if not path.is_file():
            return None

        with Image.open(path) as raw_img:
            img = raw_img.convert("RGB").resize((48, 48), Image.Resampling.BILINEAR)
            raw_bytes = img.tobytes()

        pixels = [
            (raw_bytes[i], raw_bytes[i + 1], raw_bytes[i + 2])
            for i in range(0, len(raw_bytes), 3)
        ]

        buckets: list[list[tuple[int, int, int, float, float]]] = [[] for _ in range(12)]

        for r, g, b in pixels:
            # colorsys: r, g, b in [0, 1] -> h, l, s in [0, 1]
            h, l, s = colorsys.rgb_to_hls(r / 255.0, g / 255.0, b / 255.0)
            if s > 0.10 and 0.12 < l < 0.88:
                b_idx = int(h * 12) % 12
                buckets[b_idx].append((r, g, b, s, l))

        best_bucket = None
        best_score = -1.0

        for b_list in buckets:
            if not b_list:
                continue
            avg_s = sum(p[3] for p in b_list) / len(b_list)
            score = len(b_list) * (avg_s ** 1.25)
            if score > best_score:
                best_score = score
                best_bucket = b_list

        if not best_bucket:
            return None

        r_avg = sum(p[0] for p in best_bucket) / len(best_bucket)
        g_avg = sum(p[1] for p in best_bucket) / len(best_bucket)
        b_avg = sum(p[2] for p in best_bucket) / len(best_bucket)

        h, l, s = colorsys.rgb_to_hls(r_avg / 255.0, g_avg / 255.0, b_avg / 255.0)
        final_s = min(0.90, max(0.40, s * 1.8))
        final_l = min(0.55, max(0.38, l))

        fr, fg, fb = colorsys.hls_to_rgb(h, final_l, final_s)
        return f"rgb({round(fr * 255)}, {round(fg * 255)}, {round(fb * 255)})"
    except Exception as exc:
        log.debug("[TINT_EXTRACTOR] Failed to extract tint from %s: %s", image_path, exc)
        return None
