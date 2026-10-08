from __future__ import annotations

from pathlib import Path

import numpy as np

from app.analysis.complexity import SceneComplexity
from app.analysis.thumbnail_builder import build_thumbnail_atlas
from app.analysis.thumbnails import ThumbnailCandidate, perceptual_distance, select_thumbnails


def test_select_thumbnails_prefers_high_quality_per_scene() -> None:
    scenes = (
        SceneComplexity(1, 0.0, 10.0, 0.2, 0.2, 0.1, 0.2),
        SceneComplexity(2, 10.0, 20.0, 0.8, 0.8, 0.2, 0.8),
    )
    candidates = (
        ThumbnailCandidate(2.0, 0.2, 0.5),
        ThumbnailCandidate(5.0, 0.9, 0.5),
        ThumbnailCandidate(12.0, 0.8, 0.5),
    )
    chosen = select_thumbnails(scenes, candidates)
    assert [item.time_seconds for item in chosen] == [5.0, 12.0]


def test_select_thumbnails_enforces_spacing_deterministically() -> None:
    scene = SceneComplexity(1, 0.0, 20.0, 0.5, 0.5, 0.1, 0.5)
    candidates = (
        ThumbnailCandidate(2.0, 0.9, 0.5),
        ThumbnailCandidate(3.0, 0.8, 0.5),
        ThumbnailCandidate(6.0, 0.7, 0.5),
    )
    chosen = select_thumbnails((scene,), candidates, minimum_spacing_seconds=2.0)
    repeat = select_thumbnails((scene,), candidates, minimum_spacing_seconds=2.0)
    assert chosen == repeat
    assert [item.time_seconds for item in chosen] == [2.0]


def test_select_thumbnails_fills_long_gaps_with_midpoints() -> None:
    scenes = (
        SceneComplexity(1, 0.0, 5.0, 0.5, 0.5, 0.1, 0.5),
        SceneComplexity(2, 25.0, 30.0, 0.5, 0.5, 0.1, 0.5),
    )
    candidates = (
        ThumbnailCandidate(2.0, 0.9, 0.5),
        ThumbnailCandidate(27.0, 0.9, 0.5),
    )
    chosen = select_thumbnails(scenes, candidates, max_gap_seconds=8.0)
    times = [item.time_seconds for item in chosen]
    assert times[0] == 2.0
    assert times[-1] == 27.0
    assert all(b - a <= 8.0 for a, b in zip(times, times[1:]))
    # Legacy default stays per-scene-only.
    legacy = select_thumbnails(scenes, candidates)
    assert [item.time_seconds for item in legacy] == [2.0, 27.0]


def test_frame_quality_rejects_blank_frames() -> None:
    from PIL import Image

    from app.analysis.thumbnail_builder import _frame_quality

    assert _frame_quality(Image.new("RGB", (32, 32), (0, 0, 0))) == -1.0
    assert _frame_quality(Image.new("RGB", (32, 32), (255, 255, 255))) == -1.0
    assert _frame_quality(Image.new("RGB", (32, 32), (128, 128, 128))) == -1.0


def test_extract_frame_nudges_away_from_black() -> None:
    """A black pick must resolve to a later non-black nudge, not ship black."""
    import numpy as np

    from app.analysis.thumbnail_builder import _extract_frame
    from PIL import Image

    calls: list[float] = []

    def fake_at(source: str, time_seconds: float, width: int, height: int) -> Image.Image:
        calls.append(time_seconds)
        # Black at t=10 (the pick), bright checkerboard elsewhere.
        if abs(time_seconds - 10.0) < 0.01:
            return Image.new("RGB", (width, height), (0, 0, 0))
        rng = np.random.default_rng(7)
        return Image.fromarray(rng.integers(0, 255, (height, width, 3), dtype=np.uint8))

    import app.analysis.thumbnail_builder as builder

    original = builder._extract_frame_at
    builder._extract_frame_at = fake_at  # type: ignore[method-assign]
    try:
        image = _extract_frame("src", 10.0, 48, 27)
    finally:
        builder._extract_frame_at = original  # type: ignore[method-assign]
    assert len(calls) > 1
    assert np.asarray(image.convert("L"), dtype=np.float32).mean() > 12


def test_perceptual_distance_is_zero_for_identical_triplets() -> None:
    assert perceptual_distance((0.2, 0.3, 0.4), (0.2, 0.3, 0.4)) == 0.0


def test_build_thumbnail_atlas_writes_webp_and_vtt(tmp_path: Path, monkeypatch) -> None:
    class FakeCapture:
        def __init__(self, _: str) -> None:
            self.current_time = 0.0

        def isOpened(self) -> bool:
            return True

        def set(self, _: int, value: float) -> bool:
            self.current_time = value
            return True

        def read(self) -> tuple[bool, np.ndarray]:
            intensity = int(self.current_time) % 255
            frame = np.full((8, 8, 3), intensity, dtype=np.uint8)
            return True, frame

        def release(self) -> None:
            pass

    monkeypatch.setattr("app.analysis.thumbnail_builder.cv2.VideoCapture", FakeCapture)
    choices = (
        type("Choice", (), {"time_seconds": 0.0})(),
        type("Choice", (), {"time_seconds": 5.0})(),
    )

    atlas_path, vtt_path = build_thumbnail_atlas(
        tmp_path / "source.mp4",
        choices,
        tmp_path / "out",
        width=8,
        height=8,
        columns=2,
    )
    assert atlas_path.exists()
    assert atlas_path.suffix == ".webp"
    vtt = vtt_path.read_text(encoding="utf-8")
    assert vtt.startswith("WEBVTT\n")
    assert "#xywh=0,0,8,8" in vtt
    assert "#xywh=8,0,8,8" in vtt
