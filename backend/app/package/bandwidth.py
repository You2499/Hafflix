from __future__ import annotations

import re
from math import ceil, isfinite
from pathlib import Path

_EXTINF_RE = re.compile(r"#EXTINF:\s*([\d.]+)")


def measure_variant_bitrates(
    package_dir: Path, rendition_id: str
) -> tuple[int, int] | None:
    """Measure (peak, average) bitrate of a packaged CMAF variant.

    Parses ``package/<rendition_id>/playlist.m3u8`` for EXTINF durations and
    weighs them against the on-disk media segments. Returns ``(peak_bps, average_bps)`` or ``None`` when the variant
    cannot be measured (missing playlist/segments), in which case callers
    fall back to the planned encode ceiling.
    """
    playlist = package_dir / rendition_id / "playlist.m3u8"
    try:
        text = playlist.read_text(encoding="utf-8")
    except OSError:
        return None

    target = 0.0
    durations: list[float] = []
    segment_names: list[str] = []
    pending: float | None = None
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#EXT-X-TARGETDURATION:"):
            try:
                target = float(line.partition(":")[2])
            except ValueError:
                return None
            continue
        match = _EXTINF_RE.match(line)
        if match:
            try:
                pending = float(match.group(1))
            except ValueError:
                pending = None
            continue
        if pending is not None and not line.startswith("#"):
            filename = line.split("?", 1)[0]
            if Path(filename).name != filename or filename in {"", ".", ".."}:
                return None
            durations.append(pending)
            segment_names.append(filename)
            pending = None

    if not durations or not segment_names:
        return None

    if not all(isfinite(d) and d > 0 for d in durations):
        return None
    if not isfinite(target) or target <= 0:
        target = max(durations)
    try:
        sizes = [(playlist.parent / name).stat().st_size for name in segment_names]
    except OSError:
        return None
    if not all(sizes):
        return None

    # RFC 8216 §4.1 measures contiguous media windows. A tiny last
    # segment or a large initialization box must not dominate the ladder.
    average = ceil(8 * sum(sizes) / sum(durations))
    peak = average
    for first in range(len(sizes)):
        elapsed = 0.0
        size = 0
        for last in range(first, len(sizes)):
            elapsed += durations[last]
            if elapsed > 1.5 * target:
                break
            size += sizes[last]
            if elapsed >= 0.5 * target:
                peak = max(peak, ceil(8 * size / elapsed))
    return peak, average


def enforce_strict_ladder(values: list[int], minimum: int = 1) -> list[int]:
    """Force a strictly increasing ladder (ABR requires distinct ranks).

    Walks ascending values and bumps any entry that is not greater than its
    predecessor by at least 1% (min 8 kbps), preserving order while breaking
    ties such as the historic 16 Mbps cap collision on top rungs.
    """
    result: list[int] = []
    previous = minimum - 1
    for value in values:
        floor = previous + max(8000, previous // 100)
        result.append(max(value, floor, minimum))
        previous = result[-1]
    return result
