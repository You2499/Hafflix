from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from app.analysis.complexity import SceneComplexity


@dataclass(frozen=True)
class SceneRateAllocation:
    ordinal: int
    start_seconds: float
    end_seconds: float
    bitrate_bps: int
    complexity: float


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
            key=lambda index: durations[index] * (raw_weights[index] - 1.0),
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
