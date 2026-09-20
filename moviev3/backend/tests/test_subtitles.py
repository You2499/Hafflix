from pathlib import Path

import pytest

from app.analysis.subtitle_pipeline import canonicalize_subtitle
from app.analysis.subtitles import (
    SubtitleCue,
    parse_ass,
    parse_srt,
    parse_webvtt,
    write_webvtt,
)


def test_srt_timing_is_preserved() -> None:
    cues = parse_srt("1\n00:00:01,250 --> 00:00:02,750\nHello\n")
    assert cues[0].start_seconds == 1.25
    assert cues[0].end_seconds == 2.75


def test_webvtt_parsing_preserves_text_lines() -> None:
    cues = parse_webvtt("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nA\nB\n")
    assert cues[0].text == "A\nB"


def test_webvtt_parsing_mm_ss_format() -> None:
    cues = parse_webvtt("WEBVTT\n\n00:40.708 --> 00:44.830\nSub text line\n")
    assert round(cues[0].start_seconds, 3) == 40.708
    assert round(cues[0].end_seconds, 3) == 44.830
    assert cues[0].text == "Sub text line"


def test_ass_parser_does_not_apply_timing_offsets() -> None:
    cues = parse_ass("[Events]\nDialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,Hello")
    assert cues[0].start_seconds == 1.0
    assert cues[0].end_seconds == 2.5


def test_write_webvtt_rejects_non_monotonic_cues(tmp_path: Path) -> None:
    cues = (
        SubtitleCue(2.0, 3.0, "later"),
        SubtitleCue(1.0, 1.5, "earlier"),
    )
    with pytest.raises(ValueError, match="monotonic"):
        write_webvtt(cues, tmp_path / "captions.vtt")


def test_canonicalize_subtitle_writes_webvtt(tmp_path: Path) -> None:
    source = tmp_path / "captions.srt"
    target = tmp_path / "out" / "captions.vtt"
    source.write_text(
        "1\n00:00:00,500 --> 00:00:01,500\nHello\n",
        encoding="utf-8",
    )
    result = canonicalize_subtitle(source, target)
    assert result.valid is True
    assert result.cue_count == 1
    assert target.read_text(encoding="utf-8").startswith("WEBVTT")
