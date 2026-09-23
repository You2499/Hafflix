from __future__ import annotations

import re
from contextlib import suppress
from pathlib import Path

_EXTINF_RE = re.compile(r"#EXTINF:\s*([\d.]+)")


def measure_variant_bitrates(
    package_dir: Path, rendition_id: str
) -> tuple[int, int] | None:
    """Measure (peak, average) bitrate of a packaged CMAF variant.

    Parses ``package/<rendition_id>/playlist.m3u8`` for EXTINF durations and
    weighs them against the on-disk segment sizes (init.mp4 included in the
    total). Returns ``(peak_bps, average_bps)`` or ``None`` when the variant
    cannot be measured (missing playlist/segments), in which case callers
    fall back to the planned encode ceiling.
    """
    playlist = package_dir / rendition_id / "playlist.m3u8"
    try:
        text = playlist.read_text(encoding="utf-8")
    except OSError:
        return None

    durations: list[float] = []
    segment_names: list[str] = []
    pending: float | None = None
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        match = _EXTINF_RE.match(line)
        if match:
            try:
                pending = float(match.group(1))
            except ValueError:
                pending = None
            continue
        if pending is not None and not line.startswith("#"):
            durations.append(pending)
            segment_names.append(line.split("?", 1)[0])
            pending = None

    if not durations or not segment_names:
        return None

    total_bytes = 0
    peak_bps = 0
    total_duration = 0.0
    variant_dir = playlist.parent
    for name, duration in zip(segment_names, durations, strict=True):
        if duration <= 0:
            continue
        segment = (variant_dir / name).resolve()
        try:
            size = segment.stat().st_size
        except OSError:
            return None
        total_bytes += size
        total_duration += duration
        peak_bps = max(peak_bps, int((size * 8) / duration))

    init_mp4 = variant_dir / "init.mp4"
    with suppress(OSError):
        total_bytes += init_mp4.stat().st_size

    if total_duration <= 0 or total_bytes <= 0 or peak_bps <= 0:
        return None
    average_bps = int((total_bytes * 8) / total_duration)
    if average_bps <= 0:
        return None
    return max(peak_bps, average_bps), average_bps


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
