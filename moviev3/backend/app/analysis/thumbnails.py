from __future__ import annotations

from dataclasses import dataclass
from math import sqrt

from app.analysis.complexity import SceneComplexity


@dataclass(frozen=True)
class ThumbnailCandidate:
    time_seconds: float
    sharpness: float
    exposure: float
    face_score: float = 0.0

    def __post_init__(self) -> None:
        if self.time_seconds < 0:
            raise ValueError("thumbnail time must be non-negative")
        if not 0.0 <= self.sharpness <= 1.0:
            raise ValueError("sharpness must be between 0 and 1")
        if not 0.0 <= self.exposure <= 1.0:
            raise ValueError("exposure must be between 0 and 1")
        if not 0.0 <= self.face_score <= 1.0:
            raise ValueError("face_score must be between 0 and 1")

    @property
    def quality_score(self) -> float:
        exposure_score = 1.0 - min(abs(self.exposure - 0.5) * 2.0, 1.0)
        return 0.60 * self.sharpness + 0.25 * exposure_score + 0.15 * self.face_score


@dataclass(frozen=True)
class ThumbnailChoice:
    time_seconds: float
    score: float


def select_thumbnails(
    scenes: tuple[SceneComplexity, ...],
    candidates: tuple[ThumbnailCandidate, ...],
    minimum_spacing_seconds: float = 2.0,
) -> tuple[ThumbnailChoice, ...]:
    if minimum_spacing_seconds < 0:
        raise ValueError("minimum_spacing_seconds must be non-negative")

    by_scene: dict[int, list[ThumbnailCandidate]] = {}
    for candidate in candidates:
        for scene in scenes:
            if scene.start_seconds <= candidate.time_seconds <= scene.end_seconds:
                by_scene.setdefault(scene.ordinal, []).append(candidate)
                break

    selected: list[ThumbnailChoice] = []
    for scene in scenes:
        items = sorted(
            by_scene.get(scene.ordinal, []),
            key=lambda item: (
                item.quality_score,
                -abs(item.time_seconds - (scene.start_seconds + scene.end_seconds) / 2),
                -item.time_seconds,
            ),
            reverse=True,
        )
        for candidate in items:
            if all(
                abs(candidate.time_seconds - item.time_seconds) >= minimum_spacing_seconds
                for item in selected
            ):
                selected.append(
                    ThumbnailChoice(candidate.time_seconds, candidate.quality_score)
                )
                break

    selected.sort(key=lambda item: item.time_seconds)
    return tuple(selected)


def perceptual_distance(
    a: tuple[float, float, float],
    b: tuple[float, float, float],
) -> float:
    return sqrt(sum((left - right) ** 2 for left, right in zip(a, b, strict=True)))
