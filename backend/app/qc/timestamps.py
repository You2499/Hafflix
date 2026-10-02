from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class TimestampQcResult:
    duration_delta_seconds: float
    audio_video_drift_seconds: float
    passed: bool
    failures: tuple[str, ...]


def validate_timestamps(
    source_duration: float,
    output_duration: float,
    audio_video_drift_seconds: float,
    max_duration_delta_seconds: float = 0.05,
    max_av_drift_seconds: float = 0.05,
) -> TimestampQcResult:
    if source_duration <= 0 or output_duration <= 0:
        failures = ["source and output durations must be positive"]
        return TimestampQcResult(0.0, abs(audio_video_drift_seconds), False, tuple(failures))
    if max_duration_delta_seconds < 0 or max_av_drift_seconds < 0:
        raise ValueError("timestamp QC tolerances must be non-negative")

    delta = abs(source_duration - output_duration)
    drift = abs(audio_video_drift_seconds)
    failures: list[str] = []
    if delta > max_duration_delta_seconds:
        failures.append("output duration diverges from source")
    if drift > max_av_drift_seconds:
        failures.append("audio/video drift exceeds policy")
    return TimestampQcResult(delta, drift, not failures, tuple(failures))
