from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class PlaybackQualificationEvidence:
    browser: str
    platform: str
    capability_family: str
    manifest_retrievable: bool
    first_frame: bool
    audio_start: bool
    subtitles_available: bool
    passed: bool


def qualify_playback(
    browser: str,
    platform: str,
    capability_family: str,
    manifest_retrievable: bool,
    first_frame: bool,
    audio_start: bool,
    subtitles_available: bool,
) -> PlaybackQualificationEvidence:
    signals = (
        manifest_retrievable,
        first_frame,
        audio_start,
        subtitles_available,
    )
    return PlaybackQualificationEvidence(
        browser=browser,
        platform=platform,
        capability_family=capability_family,
        manifest_retrievable=manifest_retrievable,
        first_frame=first_frame,
        audio_start=audio_start,
        subtitles_available=subtitles_available,
        passed=all(signals),
    )
