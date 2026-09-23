from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from app.analysis.subtitles import SubtitleCue, parse_subtitle, write_webvtt


@dataclass(frozen=True)
class SubtitleValidation:
    source_path: str
    webvtt_path: str
    cue_count: int
    valid: bool
    errors: tuple[str, ...]


def canonicalize_subtitle(source: Path, output: Path) -> SubtitleValidation:
    try:
        raw_cues = parse_subtitle(source)
        if not raw_cues:
            raise ValueError("subtitle file contains no cues")
        cues_list: list[SubtitleCue] = []
        for c in raw_cues:
            if not c.text.strip():
                continue
            start = max(0.0, c.start_seconds)
            end = c.end_seconds if c.end_seconds > start else start + 1.0
            cues_list.append(SubtitleCue(start, end, c.text.strip()))
        cues_list.sort(key=lambda c: (c.start_seconds, c.end_seconds))
        cues = tuple(cues_list)
        if not cues:
            raise ValueError("subtitle file contains no valid cues")
        _validate_monotonic_cues(cues)
        count = write_webvtt(cues, output)
    except (OSError, ValueError) as exc:
        return SubtitleValidation(str(source), str(output), 0, False, (str(exc),))
    return SubtitleValidation(str(source), str(output), count, True, ())


def _validate_monotonic_cues(cues: tuple[SubtitleCue, ...]) -> None:
    previous_start = -1.0
    for cue in cues:
        if cue.start_seconds < previous_start:
            raise ValueError("subtitle cues are not monotonic")
        previous_start = cue.start_seconds
