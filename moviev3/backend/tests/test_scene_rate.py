from __future__ import annotations

import pytest

from app.analysis.complexity import SceneComplexity
from app.encode.scene_rate import allocate_scene_bitrates


def _scene(ordinal: int, start: float, end: float, complexity: float) -> SceneComplexity:
    return SceneComplexity(
        ordinal=ordinal,
        start_seconds=start,
        end_seconds=end,
        motion_score=complexity,
        detail_score=complexity,
        cut_density=0.0,
        combined_score=complexity,
    )


def test_complex_scenes_receive_more_bits_than_simple_scenes() -> None:
    scenes = (
        _scene(0, 0.0, 10.0, 0.1),
        _scene(1, 10.0, 20.0, 0.9),
    )

    allocations = allocate_scene_bitrates(scenes, 1_000_000)

    assert allocations[0].bitrate_bps < 1_000_000
    assert allocations[1].bitrate_bps > 1_000_000
    assert allocations[0].bitrate_bps < allocations[1].bitrate_bps


def test_duration_weighted_average_stays_close_to_target() -> None:
    scenes = (
        _scene(0, 0.0, 5.0, 0.1),
        _scene(1, 5.0, 25.0, 0.9),
    )

    allocations = allocate_scene_bitrates(scenes, 2_000_000)
    total_duration = sum(scene.end_seconds - scene.start_seconds for scene in scenes)
    weighted_average = sum(
        scene_duration * allocation.bitrate_bps
        for scene_duration, allocation in zip(
            (scene.end_seconds - scene.start_seconds for scene in scenes),
            allocations,
            strict=True,
        )
    ) / total_duration

    assert abs(weighted_average - 2_000_000) <= 1_000


def test_empty_scenes_return_no_allocations() -> None:
    assert allocate_scene_bitrates((), 1_000_000) == ()


@pytest.mark.parametrize("target", [0, -1])
def test_target_bitrate_must_be_positive(target: int) -> None:
    with pytest.raises(ValueError, match="target bitrate"):
        allocate_scene_bitrates((), target)
