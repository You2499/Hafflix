from __future__ import annotations

import pytest

from app.media.timeline import (
    TimestampPolicy,
    canonical_timeline,
    rescale_timestamp,
    seconds_to_ticks,
    ticks_to_seconds,
)


def test_time_base_conversion_round_trips() -> None:
    ticks = seconds_to_ticks(2.5, 1, 90_000)
    assert ticks == 225_000
    assert ticks_to_seconds(ticks, 1, 90_000) == pytest.approx(2.5)


def test_rescale_timestamp_preserves_media_time() -> None:
    assert rescale_timestamp(225_000, 1, 90_000, 1, 1_000) == 2_500


def test_canonical_timeline_normalizes_small_negative_start() -> None:
    timeline = canonical_timeline(
        duration_seconds=120.0,
        start_seconds=-0.02,
        time_base_num=1,
        time_base_den=90_000,
        audio_start_seconds=0.04,
    )
    assert timeline.start_seconds == 0.0
    assert timeline.end_seconds == 120.0
    assert timeline.duration_ticks == 10_800_000
    assert timeline.audio_video_drift_seconds == pytest.approx(0.04)


def test_canonical_timeline_rejects_excessive_negative_start() -> None:
    with pytest.raises(ValueError, match="too far before zero"):
        canonical_timeline(
            duration_seconds=10.0,
            start_seconds=-0.2,
            time_base_num=1,
            time_base_den=1_000,
        )


def test_canonical_timeline_rejects_excessive_drift() -> None:
    policy = TimestampPolicy(max_av_drift_seconds=0.1)
    with pytest.raises(ValueError, match="drift"):
        canonical_timeline(
            duration_seconds=10.0,
            start_seconds=0.0,
            time_base_num=1,
            time_base_den=1_000,
            audio_start_seconds=0.2,
            policy=policy,
        )


def test_time_base_must_be_positive() -> None:
    with pytest.raises(ValueError, match="invalid media time base"):
        seconds_to_ticks(1.0, 0, 1_000)
