from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Any

from app.analysis.complexity import SceneComplexity


@dataclass(frozen=True)
class SceneRateAllocation:
    ordinal: int
    start_seconds: float
    end_seconds: float
    bitrate_bps: int
    complexity: float


def quiet_chunks(
    chunks: Sequence[tuple[float, float, int]],
    shots: Sequence[SceneRateAllocation],
    protected_centers: Sequence[float],
) -> dict[int, float]:
    """Select a bounded set of easy spans. Even a short busy shot vetoes a trial."""
    if not shots:
        return {}
    duration = sum(d for _, d, _ in chunks)
    budget = duration * .04
    ranked = []
    for index, (start, length, rate) in enumerate(chunks):
        end = start + length
        if length < 2 or length > budget:
            continue
        if any(start - 2 <= t <= end + 2 for t in protected_centers):
            continue
        covered = start
        peak = 0.
        for shot in shots:
            if shot.start_seconds >= end or shot.end_seconds <= start:
                continue
            if shot.start_seconds > covered + .001 or not 0 <= shot.complexity < .15:
                peak = 1.
                break
            peak = max(peak, shot.complexity)
            covered = max(covered, shot.end_seconds)
        if covered < end - .001:
            continue
        if 0 <= peak < .15:
            # Prefer the greatest potential byte savings, without changing
            # the chunk boundaries or the title-wide rate/peak headroom.
            fraction = .20 * (1 - peak / .15)
            ranked.append((length * rate * fraction, index, fraction))
    selected = {}
    for _, index, fraction in sorted(ranked, reverse=True):
        length = chunks[index][1]
        if length <= budget and len(selected) < 2:
            selected[index] = fraction
            budget -= length
    return selected


def allocate_scene_bitrates(
    scenes: tuple[SceneComplexity, ...],
    target_bitrate_bps: int,
) -> tuple[SceneRateAllocation, ...]:
    if target_bitrate_bps <= 0:
        raise ValueError("target bitrate must be positive")
    if not scenes:
        return ()

    durations = [scene.end_seconds - scene.start_seconds for scene in scenes]
    if any(duration <= 0 for duration in durations):
        raise ValueError("scene durations must be positive")

    raw_weights = [
        0.70 + 0.60 * min(max(scene.combined_score, 0.0), 1.0)
        for scene in scenes
    ]
    total_duration = sum(durations)
    weighted_mean = (
        sum(
            duration * weight
            for duration, weight in zip(durations, raw_weights, strict=True)
        )
        / total_duration
    )
    rates = [target_bitrate_bps * weight / weighted_mean for weight in raw_weights]

    minimum = min(150_000, target_bitrate_bps)
    maximum = max(target_bitrate_bps, int(target_bitrate_bps * 1.50))
    rounded = [
        min(max(int(rate // 1000) * 1000, minimum), maximum)
        for rate in rates
    ]

    weighted_total = sum(
        duration * bitrate
        for duration, bitrate in zip(durations, rounded, strict=True)
    )
    target_total = target_bitrate_bps * total_duration
    correction = target_total - weighted_total
    if correction:
        adjustment_index = max(
            range(len(scenes)),
            # Spread a rounding correction over the longest shot. When
            # all weights are below one, the old signed product chose a
            # tiny shot and could spuriously push it to the 1.5x limit.
            key=durations.__getitem__,
        )
        correction_per_second = correction / durations[adjustment_index]
        corrected = (
            round((rounded[adjustment_index] + correction_per_second) / 1000.0)
            * 1000
        )
        rounded[adjustment_index] = min(max(corrected, minimum), maximum)

    return tuple(
        SceneRateAllocation(
            ordinal=scene.ordinal,
            start_seconds=scene.start_seconds,
            end_seconds=scene.end_seconds,
            bitrate_bps=bitrate,
            complexity=scene.combined_score,
        )
        for scene, bitrate in zip(scenes, rounded, strict=True)
    )


def protect_uhd_samples(
    allocations: tuple[SceneRateAllocation, ...],
    target: int,
    minimum: int,
    offsets: list[float],
    span: float,
) -> tuple[SceneRateAllocation, ...]:
    """Keep the tested rate for every shot overlapping a measured sample."""
    result = []
    for scene in allocations:
        tested = any(
            scene.start_seconds < offset + span and scene.end_seconds > offset
            for offset in offsets
        )
        floor = target if tested else minimum
        result.append(replace(scene, bitrate_bps=floor) if scene.bitrate_bps < floor else scene)
    return tuple(result)


def serialize_scene_rates(allocations: tuple[SceneRateAllocation, ...]) -> str:
    return json.dumps(
        [
            {
                "ordinal": allocation.ordinal,
                "start": allocation.start_seconds,
                "end": allocation.end_seconds,
                "bitrate": allocation.bitrate_bps,
                "complexity": allocation.complexity,
            }
            for allocation in allocations
        ],
        separators=(",", ":"),
        sort_keys=True,
    )


def deserialize_scene_rates(payload: str) -> tuple[SceneRateAllocation, ...]:
    raw: Any = json.loads(payload)
    if not isinstance(raw, list):
        raise ValueError("scene rate plan must be a list")
    allocations: list[SceneRateAllocation] = []
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("scene rate entry must be an object")
        allocations.append(
            SceneRateAllocation(
                ordinal=int(item["ordinal"]),
                start_seconds=float(item["start"]),
                end_seconds=float(item["end"]),
                bitrate_bps=int(item["bitrate"]),
                complexity=float(item["complexity"]),
            )
        )
    return tuple(allocations)
