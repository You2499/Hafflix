from __future__ import annotations

import pytest

from app.analysis.complexity import _sample_times
from app.analysis.scenes import SceneBoundary


def test_scene_sampling_is_deterministic() -> None:
    scene = SceneBoundary(1, 10.0, 20.0)
    assert _sample_times(scene, 3) == [10.0, 15.0, 20.0]


def test_scene_sampling_rejects_non_positive_samples() -> None:
    scene = SceneBoundary(1, 10.0, 20.0)
    with pytest.raises(ValueError, match="samples must be positive"):
        _sample_times(scene, 0)


def test_scene_boundary_is_immutable() -> None:
    boundary = SceneBoundary(1, 0.0, 1.0)
    assert boundary.start_seconds == 0.0
    with pytest.raises(AttributeError):
        boundary.start_seconds = 2.0  # type: ignore[misc]
