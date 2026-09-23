from __future__ import annotations

from pathlib import Path

from app.analysis.subtitles import parse_webvtt


def validate_webvtt(path: Path, expected_count: int) -> tuple[bool, tuple[str, ...]]:
    if expected_count < 0:
        raise ValueError("expected subtitle cue count must be non-negative")
    if not path.is_file():
        return False, ("WebVTT file is missing",)
    try:
        cues = parse_webvtt(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return False, (f"WebVTT parse failed: {exc}",)

    errors: list[str] = []
    if len(cues) != expected_count:
        errors.append("WebVTT cue count changed")
    previous_start = -1.0
    for cue in cues:
        if cue.start_seconds < previous_start:
            errors.append("WebVTT cue ordering changed")
            break
        previous_start = cue.start_seconds
        if cue.end_seconds <= cue.start_seconds:
            errors.append("WebVTT contains invalid cue timing")
            break
        if not cue.text.strip():
            errors.append("WebVTT contains empty cue text")
            break
    return not errors, tuple(errors)
