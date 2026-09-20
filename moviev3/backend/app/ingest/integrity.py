from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

from app.config import settings
from app.storage.checksums import sha256_file


@dataclass(frozen=True)
class IntegrityReport:
    path: str
    sha256: str
    size_bytes: int
    stream_count: int
    video_stream_count: int
    audio_stream_count: int
    duration_seconds: float
    passed: bool
    failures: tuple[str, ...]


def validate_source(path: Path, expected_sha256: str | None = None) -> IntegrityReport:
    if not path.is_file():
        return IntegrityReport(
            str(path), "", 0, 0, 0, 0, 0.0, False, ("source file is missing",)
        )

    size_bytes = path.stat().st_size
    digest = sha256_file(path)
    failures: list[str] = []
    if expected_sha256 and digest != expected_sha256:
        failures.append("source checksum mismatch")

    command = [
        settings.ffprobe_binary,
        "-v",
        "error",
        "-show_streams",
        "-show_format",
        "-of",
        "json",
        str(path),
    ]
    try:
        result = subprocess.run(command, capture_output=True, text=True, check=False)
    except OSError as exc:
        failures.append(f"ffprobe unavailable: {exc}")
        return IntegrityReport(
            str(path), digest, size_bytes, 0, 0, 0, 0.0, False, tuple(failures)
        )

    if result.returncode != 0:
        failures.append(result.stderr.strip() or "ffprobe failed")
        return IntegrityReport(
            str(path), digest, size_bytes, 0, 0, 0, 0.0, False, tuple(failures)
        )

    try:
        payload = json.loads(result.stdout)
    except json.JSONDecodeError:
        failures.append("ffprobe returned invalid JSON")
        return IntegrityReport(
            str(path), digest, size_bytes, 0, 0, 0, 0.0, False, tuple(failures)
        )

    streams = payload.get("streams", [])
    video_streams = [stream for stream in streams if stream.get("codec_type") == "video"]
    audio_streams = [stream for stream in streams if stream.get("codec_type") == "audio"]
    duration = float((payload.get("format") or {}).get("duration") or 0.0)

    if not video_streams:
        failures.append("source contains no video stream")
    if duration <= 0:
        failures.append("source duration is not positive")
    if not audio_streams:
        failures.append("source contains no audio stream")

    return IntegrityReport(
        str(path),
        digest,
        size_bytes,
        len(streams),
        len(video_streams),
        len(audio_streams),
        duration,
        not failures,
        tuple(failures),
    )
