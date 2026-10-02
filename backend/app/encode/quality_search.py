from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass

from app.analysis.complexity import SceneComplexity

Metric = Callable[[int, float], float]


@dataclass(frozen=True)
class QualitySearchPolicy:
    target_vmaf: float = 92.0
    minimum_bitrate_bps: int = 500_000
    maximum_bitrate_bps: int = 28_000_000
    iterations: int = 3
    # Stop once within this VMAF distance of target: the bitrate curve is
    # log-flat near 92, so further bisection buys ~15-30% bits for ~0 score.
    early_stop_vmaf: float = 0.8

    def __post_init__(self) -> None:
        if not 0.0 <= self.target_vmaf <= 100.0:
            raise ValueError("target VMAF must be between 0 and 100")
        if self.minimum_bitrate_bps <= 0:
            raise ValueError("minimum bitrate must be positive")
        if self.maximum_bitrate_bps < self.minimum_bitrate_bps:
            raise ValueError("maximum bitrate must be at least the minimum")
        if self.iterations <= 0:
            raise ValueError("iterations must be positive")


@dataclass(frozen=True)
class QualitySearchResult:
    bitrate_bps: int
    vmaf: float
    complexity_multiplier: float
    # False when even the maximum bitrate misses the target: the cap is
    # shipped as-is and MUST be surfaced (log + job record), never silent.
    target_reached: bool = True


def complexity_multiplier(scenes: tuple[SceneComplexity, ...]) -> float:
    if not scenes:
        return 1.0
    mean = sum(scene.combined_score for scene in scenes) / len(scenes)
    bounded = min(max(mean, 0.0), 1.0)
    return 0.75 + bounded * 0.60


def search_bitrate(
    scenes: tuple[SceneComplexity, ...],
    metric: Metric,
    policy: QualitySearchPolicy | None = None,
) -> QualitySearchResult:
    policy = policy or QualitySearchPolicy()
    multiplier = complexity_multiplier(scenes)
    low = policy.minimum_bitrate_bps
    high = policy.maximum_bitrate_bps

    max_score = float(metric(high, multiplier))
    if not math.isfinite(max_score):
        raise ValueError("quality metric returned a non-finite VMAF score")
    if max_score < policy.target_vmaf:
        return QualitySearchResult(high, max_score, multiplier, target_reached=False)

    best_rate = high
    best_score = max_score
    if abs(best_score - policy.target_vmaf) <= policy.early_stop_vmaf:
        return QualitySearchResult(best_rate, best_score, multiplier)
    for _ in range(policy.iterations):
        if low >= high:
            break
        candidate = ((low + high) // 2) // 1000 * 1000
        candidate = min(max(candidate, low), high)
        score = float(metric(candidate, multiplier))
        if not math.isfinite(score):
            raise ValueError("quality metric returned a non-finite VMAF score")
        if score >= policy.target_vmaf:
            best_rate = candidate
            best_score = score
            high = max(low, candidate - 1000)
        else:
            low = min(high, candidate + 1000)
        if abs(best_score - policy.target_vmaf) <= policy.early_stop_vmaf:
            break

    return QualitySearchResult(best_rate, best_score, multiplier)
