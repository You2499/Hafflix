from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction


@dataclass(frozen=True)
class TimestampPolicy:
    max_negative_start_seconds: float = 0.050
    max_duration_delta_seconds: float = 0.250
    max_av_drift_seconds: float = 0.100


@dataclass(frozen=True)
class Timeline:
    duration_seconds: float
    start_seconds: float
    end_seconds: float
    time_base_num: int
    time_base_den: int
    video_start_seconds: float = 0.0
    audio_start_seconds: float = 0.0
    policy: TimestampPolicy = TimestampPolicy()

    @property
    def time_base_seconds(self) -> float:
        return float(Fraction(self.time_base_num, self.time_base_den))

    @property
    def duration_ticks(self) -> int:
        return seconds_to_ticks(
            self.duration_seconds,
            self.time_base_num,
            self.time_base_den,
        )

    @property
    def audio_video_drift_seconds(self) -> float:
        return abs(self.video_start_seconds - self.audio_start_seconds)

    def validate(self) -> None:
        if self.duration_seconds <= 0:
            raise ValueError("timeline duration must be positive")
        if self.start_seconds < -self.policy.max_negative_start_seconds:
            raise ValueError("timeline starts too far before zero")
        if self.end_seconds <= self.start_seconds:
            raise ValueError("timeline end must be after start")
        if self.time_base_num <= 0 or self.time_base_den <= 0:
            raise ValueError("invalid media time base")
        measured_duration = self.end_seconds - self.start_seconds
        if abs(measured_duration - self.duration_seconds) > self.policy.max_duration_delta_seconds:
            raise ValueError("timeline duration differs beyond policy")
        if self.audio_video_drift_seconds > self.policy.max_av_drift_seconds:
            raise ValueError("audio/video start times drift beyond policy")


def ticks_to_seconds(ticks: int, time_base_num: int, time_base_den: int) -> float:
    if time_base_num <= 0 or time_base_den <= 0:
        raise ValueError("invalid media time base")
    return float(Fraction(ticks * time_base_num, time_base_den))


def seconds_to_ticks(seconds: float, time_base_num: int, time_base_den: int) -> int:
    if time_base_num <= 0 or time_base_den <= 0:
        raise ValueError("invalid media time base")
    return round(seconds / float(Fraction(time_base_num, time_base_den)))


def rescale_timestamp(
    ticks: int,
    source_num: int,
    source_den: int,
    destination_num: int,
    destination_den: int,
) -> int:
    seconds = ticks_to_seconds(ticks, source_num, source_den)
    return seconds_to_ticks(seconds, destination_num, destination_den)


def canonical_timeline(
    duration_seconds: float,
    start_seconds: float,
    time_base_num: int,
    time_base_den: int,
    video_start_seconds: float = 0.0,
    audio_start_seconds: float = 0.0,
    policy: TimestampPolicy | None = None,
) -> Timeline:
    selected_policy = policy or TimestampPolicy()
    if start_seconds < -selected_policy.max_negative_start_seconds:
        raise ValueError("timeline starts too far before zero")
    normalized_start = max(start_seconds, 0.0)
    timeline = Timeline(
        duration_seconds=duration_seconds,
        start_seconds=normalized_start,
        end_seconds=normalized_start + duration_seconds,
        time_base_num=time_base_num,
        time_base_den=time_base_den,
        video_start_seconds=video_start_seconds,
        audio_start_seconds=audio_start_seconds,
        policy=selected_policy,
    )
    timeline.validate()
    return timeline
