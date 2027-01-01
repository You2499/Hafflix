from __future__ import annotations

from dataclasses import dataclass
from math import sqrt

from app.analysis.complexity import SceneComplexity


@dataclass(frozen=True)
class ThumbnailCandidate:
    time_seconds: float
    sharpness: float
    exposure: float

    def __post_init__(self) -> None:
        if self.time_seconds < 0:
            raise ValueError("thumbnail time must be non-negative")
        if not 0.0 <= self.sharpness <= 1.0:
            raise ValueError("sharpness must be between 0 and 1")
        if not 0.0 <= self.exposure <= 1.0:
            raise ValueError("exposure must be between 0 and 1")

    @property
    def quality_score(self) -> float:
        exposure_score = 1.0 - min(abs(self.exposure - 0.5) * 2.0, 1.0)
        return 0.75 * self.sharpness + 0.25 * exposure_score


@dataclass(frozen=True)
class ThumbnailChoice:
    time_seconds: float
    score: float


def select_thumbnails(
    scenes: tuple[SceneComplexity, ...],
    candidates: tuple[ThumbnailCandidate, ...],
    minimum_spacing_seconds: float = 2.0,
    max_gap_seconds: float | None = None,
) -> tuple[ThumbnailChoice, ...]:
    """One best thumb per scene, then optional gap-fill.

    Per-scene picks alone leave 15-20s dead zones inside long scenes where
    the seek preview goes stale (Invite: 360 cues / 6427s ≈ 18s avg). When
    ``max_gap_seconds`` is set, bisect any wider gap with synthetic
    midpoints (score 0.0) so scrub previews stay live. ``None`` (default)
    preserves the legacy per-scene-only behavior.
    """
    if minimum_spacing_seconds < 0:
        raise ValueError("minimum_spacing_seconds must be non-negative")
    if max_gap_seconds is not None and max_gap_seconds <= 0:
        raise ValueError("max_gap_seconds must be positive")

    by_scene: dict[int, list[ThumbnailCandidate]] = {}
    ordered = sorted(scenes, key=lambda s: s.start_seconds)
    cursor = 0
    for candidate in sorted(candidates, key=lambda c: c.time_seconds):
        while cursor + 1 < len(ordered) and candidate.time_seconds >= ordered[cursor + 1].start_seconds:
            cursor += 1
        if ordered and ordered[cursor].start_seconds <= candidate.time_seconds <= ordered[cursor].end_seconds:
            by_scene.setdefault(ordered[cursor].ordinal, []).append(candidate)

    selected: list[ThumbnailChoice] = []
    for scene in ordered:
        items = by_scene.get(scene.ordinal, [])
        span = scene.end_seconds - scene.start_seconds
        # Refresh long action shots more often than quiet ones.
        step = max_gap_seconds if max_gap_seconds else max(1.0, span)
        if max_gap_seconds and scene.motion_score >= 0.25:
            step = min(step, 4.0)
        windows: dict[int, list[ThumbnailCandidate]] = {}
        for item in items:
            slot = int((item.time_seconds - scene.start_seconds) / step) if max_gap_seconds else 0
            windows.setdefault(slot, []).append(item)
        for slot, group in windows.items():
            left = scene.start_seconds + step * slot
            center = (left + min(scene.end_seconds, left + step)) / 2
            options = [item for item in group if not selected or
                       item.time_seconds - selected[-1].time_seconds >= minimum_spacing_seconds]
            if options:
                best = max(options, key=lambda item: (item.quality_score, -abs(item.time_seconds - center)))
                selected.append(ThumbnailChoice(best.time_seconds, best.quality_score))

    selected.sort(key=lambda item: item.time_seconds)
    if max_gap_seconds is not None:
        return _fill_gaps(tuple(selected), max_gap_seconds, minimum_spacing_seconds)
    return tuple(selected)


def _fill_gaps(
    selected: tuple[ThumbnailChoice, ...],
    max_gap_seconds: float,
    minimum_spacing_seconds: float,
) -> tuple[ThumbnailChoice, ...]:
    """Bisect gaps wider than ``max_gap_seconds`` with midpoint fillers.

    Midpoints of a >2x-minimum gap always respect spacing; the loop halves
    the remainder each pass so it terminates. Fillers carry score 0.0 (never
    mistaken for quality picks) and keep time order.
    """
    if len(selected) < 2:
        return selected
    filled: list[ThumbnailChoice] = [selected[0]]
    for nxt in selected[1:]:
        filled.extend(_split_segment(filled[-1], nxt, max_gap_seconds, minimum_spacing_seconds))
        filled.append(nxt)
    return tuple(filled)


def _split_segment(
    start: ThumbnailChoice,
    end: ThumbnailChoice,
    max_gap_seconds: float,
    minimum_spacing_seconds: float,
) -> list[ThumbnailChoice]:
    """Fillers strictly between ``start`` and ``end`` (recursive bisection)."""
    gap = end.time_seconds - start.time_seconds
    if gap <= max_gap_seconds:
        return []
    mid_time = start.time_seconds + gap / 2.0
    if min(mid_time - start.time_seconds, end.time_seconds - mid_time) < minimum_spacing_seconds:
        return []
    mid = ThumbnailChoice(mid_time, 0.0)
    return [
        *_split_segment(start, mid, max_gap_seconds, minimum_spacing_seconds),
        mid,
        *_split_segment(mid, end, max_gap_seconds, minimum_spacing_seconds),
    ]


def perceptual_distance(
    a: tuple[float, float, float],
    b: tuple[float, float, float],
) -> float:
    return sqrt(sum((left - right) ** 2 for left, right in zip(a, b, strict=True)))
