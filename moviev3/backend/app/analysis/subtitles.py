from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

_TIMESTAMP_HH = re.compile(r"^(\d+):(\d{2}):(\d{2})[,.](\d{3})$")
_TIMESTAMP_MM = re.compile(r"^(\d{2,}):(\d{2})[,.](\d{3})$")
_ASS_TIME = re.compile(r"^(\d+):(\d{2}):(\d{2})[.](\d{2})$")
_ASS_TAG = re.compile(r"\{[^}]*\}")


@dataclass(frozen=True)
class SubtitleCue:
    start_seconds: float
    end_seconds: float
    text: str

    def validate(self) -> None:
        if self.start_seconds < 0 or self.end_seconds <= self.start_seconds:
            raise ValueError("subtitle cue has invalid timing")
        if not self.text.strip():
            raise ValueError("subtitle cue has empty text")


def _parse_timestamp(value: str) -> float:
    normalized = value.strip().replace(",", ".")
    match_hh = _TIMESTAMP_HH.fullmatch(normalized)
    if match_hh:
        hours, minutes, seconds, millis = map(int, match_hh.groups())
        if minutes >= 60 or seconds >= 60:
            raise ValueError("subtitle timestamp contains invalid minute/second")
        return hours * 3600 + minutes * 60 + seconds + millis / 1000.0
    match_mm = _TIMESTAMP_MM.fullmatch(normalized)
    if match_mm:
        minutes, seconds, millis = map(int, match_mm.groups())
        if seconds >= 60:
            raise ValueError("subtitle timestamp contains invalid minute/second")
        return minutes * 60 + seconds + millis / 1000.0
    raise ValueError(f"invalid subtitle timestamp: {value.strip()}")


def _parse_ass_timestamp(value: str) -> float:
    match = _ASS_TIME.fullmatch(value.strip())
    if not match:
        raise ValueError(f"invalid ASS timestamp: {value.strip()}")
    hours, minutes, seconds, centiseconds = map(int, match.groups())
    if minutes >= 60 or seconds >= 60:
        raise ValueError("ASS timestamp contains invalid minute/second")
    return hours * 3600 + minutes * 60 + seconds + centiseconds / 100.0


def parse_webvtt(text: str) -> tuple[SubtitleCue, ...]:
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    cues: list[SubtitleCue] = []
    index = 0
    while index < len(lines):
        line = lines[index].strip()
        if not line or line == "WEBVTT":
            index += 1
            continue
        if line.startswith("NOTE"):
            index += 1
            while index < len(lines) and lines[index].strip():
                index += 1
            continue
        if "-->" not in line:
            index += 1
            if index >= len(lines):
                break
            line = lines[index].strip()
        if "-->" not in line:
            raise ValueError("invalid WebVTT cue timing")
        left, right = [part.strip() for part in line.split("-->", 1)]
        end = right.split()[0]
        start_seconds = _parse_timestamp(left)
        end_seconds = _parse_timestamp(end)
        index += 1
        text_lines: list[str] = []
        while index < len(lines) and lines[index].strip():
            text_lines.append(lines[index].rstrip())
            index += 1
        cue = SubtitleCue(start_seconds, end_seconds, "\n".join(text_lines))
        cue.validate()
        cues.append(cue)
    return tuple(cues)


def parse_srt(text: str) -> tuple[SubtitleCue, ...]:
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        return ()
    cues: list[SubtitleCue] = []
    for block in re.split(r"\n\s*\n", normalized):
        lines = block.split("\n")
        timing_index = next(
            (i for i, line in enumerate(lines) if "-->" in line),
            None,
        )
        if timing_index is None:
            continue
        start, end = [
            part.strip() for part in lines[timing_index].split("-->", 1)
        ]
        cue = SubtitleCue(
            _parse_timestamp(start),
            _parse_timestamp(end),
            "\n".join(lines[timing_index + 1 :]),
        )
        cue.validate()
        cues.append(cue)
    return tuple(cues)


def parse_ass(text: str) -> tuple[SubtitleCue, ...]:
    cues: list[SubtitleCue] = []
    for line in text.splitlines():
        if not line.startswith("Dialogue:"):
            continue
        fields = line.split(",", 9)
        if len(fields) < 9:
            raise ValueError("invalid ASS dialogue event")
        start = _parse_ass_timestamp(fields[1])
        end = _parse_ass_timestamp(fields[2])
        body = fields[-1].replace("\\N", "\n").replace("\\n", "\n")
        body = _ASS_TAG.sub("", body)
        cue = SubtitleCue(start, end, body)
        cue.validate()
        cues.append(cue)
    return tuple(cues)


def parse_subtitle(path: Path) -> tuple[SubtitleCue, ...]:
    for enc in ("utf-8-sig", "utf-8", "cp1252", "iso-8859-1"):
        try:
            text = path.read_text(encoding=enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        text = path.read_text(encoding="utf-8", errors="replace")

    suffix = path.suffix.lower()
    if suffix == ".vtt":
        return parse_webvtt(text)
    if suffix == ".srt":
        return parse_srt(text)
    if suffix in {".ass", ".ssa"}:
        return parse_ass(text)
    raise ValueError(f"unsupported subtitle format: {suffix}")


def _format_timestamp(seconds: float) -> str:
    milliseconds = round(seconds * 1000)
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    whole_seconds, millis = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{whole_seconds:02d}.{millis:03d}"


def write_webvtt(cues: tuple[SubtitleCue, ...], target: Path) -> int:
    target.parent.mkdir(parents=True, exist_ok=True)
    chunks = ["WEBVTT", ""]
    previous_start = -1.0
    for cue in cues:
        cue.validate()
        if cue.start_seconds < previous_start:
            raise ValueError("subtitle cues are not monotonic")
        previous_start = cue.start_seconds
        chunks.extend(
            [
                f"{_format_timestamp(cue.start_seconds)} --> "
                f"{_format_timestamp(cue.end_seconds)}",
                cue.text,
                "",
            ]
        )
    target.write_text("\n".join(chunks), encoding="utf-8")
    return len(cues)
