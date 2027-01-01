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
    from PIL import Image

    monkeypatch.setattr(
        "app.analysis.thumbnail_builder._extract_frame_at",
        lambda src, t, w, h: Image.new("RGB", (w, h), (int(t), 100, 100)),
    )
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


def test_extract_frame_survives_past_eof_forward_nudge() -> None:
    """Regression: last-scene pick near EOF must not die on a +2s nudge past duration.

    Production failure: pick at 7566.762s (duration 7567.275s) scored blank,
    the +2.0s nudge at 7568.762s raised, and the whole 1671-frame stage
    aborted at 98% without ever trying the valid -2.0s nudge.
    """
    import app.analysis.thumbnail_builder as builder
    from app.analysis.thumbnail_builder import _extract_frame
    from PIL import Image

    duration = 7567.275
    pick = 7566.7625

    def fake_at(source: str, time_seconds: float, width: int, height: int) -> Image.Image:
        if time_seconds > duration - 0.25:
            raise RuntimeError(f"unable to extract thumbnail at {time_seconds:.3f}s")
        if abs(time_seconds - pick) < 0.01:
            return Image.new("RGB", (width, height), (0, 0, 0))
        rng = np.random.default_rng(7)
        return Image.fromarray(rng.integers(0, 255, (height, width, 3), dtype=np.uint8))

    original = builder._extract_frame_at
    builder._extract_frame_at = fake_at  # type: ignore[method-assign]
    try:
        image = _extract_frame("src", pick, 48, 27, duration_seconds=duration)
    finally:
        builder._extract_frame_at = original  # type: ignore[method-assign]
    assert np.asarray(image.convert("L"), dtype=np.float32).mean() > 12


def test_extract_frame_skips_failed_nudge_without_duration() -> None:
    """Without a probed duration, a raising nudge still falls through to the next one."""
    import app.analysis.thumbnail_builder as builder
    from app.analysis.thumbnail_builder import _extract_frame
    from PIL import Image

    def fake_at(source: str, time_seconds: float, width: int, height: int) -> Image.Image:
        if abs(time_seconds - 12.0) < 0.01:
            raise RuntimeError("unable to extract thumbnail at 12.000s")
        if abs(time_seconds - 10.0) < 0.01:
            return Image.new("RGB", (width, height), (0, 0, 0))
        rng = np.random.default_rng(7)
        return Image.fromarray(rng.integers(0, 255, (height, width, 3), dtype=np.uint8))

    original = builder._extract_frame_at
    builder._extract_frame_at = fake_at  # type: ignore[method-assign]
    try:
        image = _extract_frame("src", 10.0, 48, 27)
    finally:
        builder._extract_frame_at = original  # type: ignore[method-assign]
    assert np.asarray(image.convert("L"), dtype=np.float32).mean() > 12


def test_build_thumbnail_atlas_never_fails_on_single_bad_frame(tmp_path: Path) -> None:
    """One undecodable timestamp uses the nearest decoded tile; the stage still completes."""
    import app.analysis.thumbnail_builder as builder

    original_extract = builder._extract_frame

    def fake_extract(source: str, time_seconds: float, width: int, height: int, duration_seconds=None):
        if abs(time_seconds - 2.0) < 0.01:
            raise RuntimeError("unable to extract thumbnail at 2.000s")
        return original_extract(source, time_seconds, width, height, duration_seconds)

    original_at = builder._extract_frame_at
    # Make the surviving frame cheap and deterministic (avoid real ffmpeg).
    def fake_at(source: str, time_seconds: float, width: int, height: int):
        from PIL import Image

        rng = np.random.default_rng(3)
        return Image.fromarray(rng.integers(0, 255, (height, width, 3), dtype=np.uint8))

    builder._extract_frame = fake_extract  # type: ignore[method-assign]
    builder._extract_frame_at = fake_at  # type: ignore[method-assign]
    try:
        logs: list[tuple[str, str]] = []
        choices = (
            type("Choice", (), {"time_seconds": 1.0})(),
            type("Choice", (), {"time_seconds": 2.0})(),
        )
        atlas_path, vtt_path = build_thumbnail_atlas(
            tmp_path / "source.mp4",
            choices,
            tmp_path / "out",
            width=8,
            height=8,
            columns=2,
            duration_seconds=100.0,
            on_log=lambda msg, lvl="INFO": logs.append((lvl, msg)),
        )
    finally:
        builder._extract_frame = original_extract  # type: ignore[method-assign]
        builder._extract_frame_at = original_at  # type: ignore[method-assign]
    assert atlas_path.exists()
    assert vtt_path.exists()
    assert any(level == "WARNING" for level, _ in logs)


def test_atlas_encodes_each_sheet_before_fetching_the_next(tmp_path: Path, monkeypatch) -> None:
    from types import SimpleNamespace

    from PIL import Image

    checkpoints = []

    def extract(_source, t, width, height, _duration):
        checkpoints.append((t, (tmp_path / "thumb-atlas-0.webp").exists()))
        return Image.new("RGB", (width, height), (10, 15, 20))

    monkeypatch.setattr("app.analysis.thumbnail_builder._extract_frame", extract)
    choices = tuple(SimpleNamespace(time_seconds=float(i)) for i in range(5))
    _, index = build_thumbnail_atlas(
        tmp_path / "source.mp4", choices, tmp_path, width=8, height=8,
        columns=2, max_rows_per_sheet=1, duration_seconds=5,
    )
    assert sorted(checkpoints) == [(i, i >= 2) for i in range(5)]
    assert index.read_text().count("#xywh=") == 5
    assert (tmp_path / "thumb-atlas-2.webp").is_file()
