from __future__ import annotations

from dataclasses import dataclass

from app.media.probe import SourceAudioFacts


@dataclass(frozen=True)
class AudioQcResult:
    passed: bool
    failures: tuple[str, ...]


def validate_audio_delivery(
    source: tuple[SourceAudioFacts, ...],
    output: tuple[SourceAudioFacts, ...],
    *,
    allow_compatibility_transcode: bool = True,
) -> AudioQcResult:
    failures: list[str] = []
    if not source:
        return AudioQcResult(not output, ("unexpected output audio rendition",) if output else ())
    if not output:
        return AudioQcResult(False, ("no output audio rendition",))
    if len(output) != len(source):
        failures.append("audio track count changed")

    for index, item in enumerate(source[: len(output)]):
        delivered = output[index]
        if item.language and delivered.language and item.language != delivered.language:
            failures.append(f"audio language changed at track {index}")
        if delivered.channels <= 0 or delivered.sample_rate <= 0:
            failures.append(f"audio parameters invalid at track {index}")
        if delivered.codec.lower() != item.codec.lower() and not allow_compatibility_transcode:
            failures.append(f"audio codec changed at track {index}")
        if delivered.channels > item.channels:
            failures.append(f"audio channel count increased at track {index}")

    return AudioQcResult(not failures, tuple(failures))
