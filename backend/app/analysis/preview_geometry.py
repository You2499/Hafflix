"""Detect repeated black mattes in preview tiles without modifying image data."""

from collections import Counter
from collections.abc import Sequence
from math import ceil

import numpy as np
from PIL import Image

Insets = tuple[int, int, int, int]
FULL: Insets = (0, 0, 0, 0)


def tile_size(width: int, height: int) -> tuple[int, int]:
    """Keep the longer side at 480 with even dimensions for VideoToolbox."""
    if width <= 0 or height <= 0:
        return 480, 270
    factor = 240 / max(width, height)
    return max(2, 2 * round(width * factor)), max(2, 2 * round(height * factor))


def measure_insets(image: Image.Image) -> Insets | None:
    # Require a strip of near-black pixels across the whole edge. The first
    # line with appreciable detail (including subtitles) protects that line.
    mask = np.asarray(image.convert("L")) > 14
    rows = np.flatnonzero(mask.sum(axis=1) >= max(2, ceil(image.width * 0.025)))
    cols = np.flatnonzero(mask.sum(axis=0) >= max(2, ceil(image.height * 0.025)))
    if not len(rows) or not len(cols):
        return None
    return (
        int(cols[0]),
        int(rows[0]),
        int(image.width - 1 - cols[-1]),
        int(image.height - 1 - rows[-1]),
    )


def preview_crops(measurements: Sequence[Insets | None], width: int, height: int) -> list[Insets]:
    """Keep matching mattes stable across dark shots. Never crop a fuller frame."""

    def axis(index: int, length: int) -> list[tuple[int, int]]:
        pairs = [(m[index], m[index + 2]) if m else None for m in measurements]
        votes = Counter(
            pair
            for pair in pairs
            if pair
            and min(pair) >= max(3, length * 0.015)
            and max(pair) <= length * 0.32
            and abs(pair[0] - pair[1]) <= 3
        )
        if not votes:
            return [(0, 0)] * len(pairs)
        a, b = votes.most_common(1)[0][0]
        support = sum(
            count for (x, y), count in votes.items() if abs(x - a) <= 1 and abs(y - b) <= 1
        )
        if support < max(3, ceil(len(pairs) * 0.5)):
            return [(0, 0)] * len(pairs)
        return [
            (a, b) if pair is None or (pair[0] >= a - 1 and pair[1] >= b - 1) else (0, 0)
            for pair in pairs
        ]

    horizontal = axis(0, width)
    vertical = axis(1, height)
    return [
        (left, top, right, bottom)
        for (left, right), (top, bottom) in zip(horizontal, vertical, strict=True)
    ]


def preview_index(
    entries: Sequence[str],
    measurements: Sequence[Insets | None],
    width: int,
    height: int,
    columns: int,
) -> str:
    # VTT comments keep original cue rectangles intact for existing players
    # and poster extraction. A crop persists until the next change.
    blocks = ["WEBVTT", f"NOTE preview-grid={columns},{width},{height}"]
    previous = FULL
    for entry, crop in zip(entries, preview_crops(measurements, width, height), strict=True):
        if crop != previous:
            blocks.append("NOTE preview-crop=" + ",".join(map(str, crop)))
            previous = crop
        blocks.append(entry)
    return "\n\n".join(blocks) + "\n"
