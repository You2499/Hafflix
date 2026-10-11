from __future__ import annotations

from pathlib import Path
from typing import Any
import pytest

from app.api.assets import (
    _detect_tail_fade_credits,
    _match_span_ends,
    _suggest_credits_start,
)


def test_detect_tail_fade_credits_short_or_missing() -> None:
    assert _detect_tail_fade_credits(None, 100.0) is None
    assert _detect_tail_fade_credits(Path("/nonexistent/dir"), 7200.0) is None
    assert _detect_tail_fade_credits(Path("."), 60.0) is None


def test_match_span_ends_with_fallback_spans() -> None:
    # When scenes has no low complexity tail, _analyze_tail returns None.
    # Fallback spans passed from suggestion should resolve the stinger end.
    scenes = [
        (0.0, 100.0, 0.40),
        (100.0, 200.0, 0.35),
        (200.0, 300.0, 0.45),
    ]
    starts = [{"start_seconds": 220.0, "end_seconds": None}]
    fallback_spans = [{"start_seconds": 210.0, "end_seconds": 240.0}]

    resolved = _match_span_ends(scenes, starts, fallback_spans=fallback_spans)
    assert len(resolved) == 1
    assert resolved[0]["start_seconds"] == 220.0
    assert resolved[0]["end_seconds"] == 240.0


def test_match_span_ends_preserves_explicit_end() -> None:
    scenes = [
        (0.0, 100.0, 0.40),
        (100.0, 200.0, 0.35),
    ]
    starts = [{"start_seconds": 150.0, "end_seconds": 180.0}]
    fallback_spans = [{"start_seconds": 140.0, "end_seconds": 200.0}]

    resolved = _match_span_ends(scenes, starts, fallback_spans=fallback_spans)
    assert len(resolved) == 1
    assert resolved[0]["start_seconds"] == 150.0
    assert resolved[0]["end_seconds"] == 180.0


def test_detect_tail_fade_mocked_luminance(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    # Simulate a 7200s movie:
    # 6800-6900s: bright narrative (YAVG ~80)
    # 6900-6920s: fade to black (80 -> 20)
    # 6920-7200s: black screen credits with text (YAVG ~22)
    fake_samples = []
    for t in range(6700, 6900, 5):
        fake_samples.append((float(t), 80.0))
    # Fade
    fake_samples.append((6905.0, 50.0))
    fake_samples.append((6910.0, 25.0))
    fake_samples.append((6915.0, 18.0))
    # Credits
    for t in range(6920, 7200, 5):
        fake_samples.append((float(t), 20.0))

    monkeypatch.setattr(
        "app.api.assets._probe_trickplay_luminance",
        lambda *args, **kwargs: fake_samples,
    )

    result = _detect_tail_fade_credits(tmp_path, 7200.0)
    assert result is not None
    assert result["confidence"] == "high"
    # Transition should be detected right around 6910s
    assert 6905.0 <= result["suggested_start_seconds"] <= 6915.0
    assert result["tail_run_seconds"] >= 250.0


def test_detect_tail_fade_with_stinger(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    # Simulate a movie with a mid-credits stinger:
    # 6900s: credits start (YAVG 18)
    # 7050-7090s: mid-credit scene (40s burst at YAVG 75 <= 180s)
    # 7090-7200s: credits resume (YAVG 18)
    fake_samples = []
    for t in range(6700, 6900, 5):
        fake_samples.append((float(t), 90.0))
    for t in range(6900, 7050, 5):
        fake_samples.append((float(t), 18.0))
    for t in range(7050, 7090, 5):
        fake_samples.append((float(t), 75.0))
    for t in range(7090, 7200, 5):
        fake_samples.append((float(t), 18.0))

    monkeypatch.setattr(
        "app.api.assets._probe_trickplay_luminance",
        lambda *args, **kwargs: fake_samples,
    )

    result = _detect_tail_fade_credits(tmp_path, 7200.0)
    assert result is not None
    assert result["confidence"] == "high"
    assert abs(result["suggested_start_seconds"] - 6900.0) <= 2.0
    assert result["post_credit_candidate_seconds"] == 7050.0
    assert len(result["stinger_spans"]) == 1
    assert result["stinger_spans"][0]["start_seconds"] == 7050.0
    assert result["stinger_spans"][0]["end_seconds"] == 7085.0
