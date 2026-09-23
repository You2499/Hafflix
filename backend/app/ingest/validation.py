from __future__ import annotations

from pathlib import Path

VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".mkv", ".ts", ".m2ts", ".webm"}
SUBTITLE_EXTENSIONS = {".vtt", ".srt", ".ass", ".ssa", ".smi"}


def safe_title(value: str) -> str:
    title = " ".join(value.strip().split())
    if not title:
        raise ValueError("title must not be blank")
    return title[:300]


def safe_extension(filename: str, allowed: set[str]) -> str:
    suffix = Path(filename).suffix.lower()
    if suffix not in allowed:
        raise ValueError(f"unsupported file extension: {suffix or '<none>'}")
    return suffix
