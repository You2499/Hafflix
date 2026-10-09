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
    # Action titles use a tighter 0.5 (see iterations_for_title).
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


def is_action_title(scenes: tuple[SceneComplexity, ...]) -> bool:
    """True for fast-cut / high-complexity features (Spider-Man class).

    Thresholds are deliberately coarse and stable: >=800 scenes (fast-cut
    action at ~5-6s mean) OR mean complexity >=0.40 (grainy/motion-heavy).
    Calm dialogue titles (300-400 scenes, ~0.27 mean) stay False.
    Sequential-safe: pure compute, no I/O.
    """
    if not scenes:
        return False
    if len(scenes) >= 800:
        return True
    mean = sum(scene.combined_score for scene in scenes) / len(scenes)
    return mean >= 0.40


def iterations_for_title(scenes: tuple[SceneComplexity, ...]) -> int:
    """5 guesses for action (narrow 0.5M-44M to ~1M), 3 otherwise.

    Cost is samples only (each eval is N x 3-4s VT encodes + VMAF) and
    runs strictly sequential (slots=1) so M2 Air thermals are unaffected
    beyond ~15-20 min extra on action titles. No parallel, no software.
    """
    return 5 if is_action_title(scenes) else 3


def early_stop_for_title(scenes: tuple[SceneComplexity, ...]) -> float:
    """Tighter stop for action (0.5) where the curve is steep on hard
    slices; loose 0.8 for calm where the curve is log-flat near 92."""
    return 0.5 if is_action_title(scenes) else 0.8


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
