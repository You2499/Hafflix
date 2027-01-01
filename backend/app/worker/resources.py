from __future__ import annotations

import os
import platform
from dataclasses import dataclass

from app.media.videotoolbox import VT_INPUT


@dataclass(frozen=True)
class ResourceProfile:
    platform: str
    cpu_count: int
    process_slots: int
    prefers_videotoolbox: bool

    @property
    def ffmpeg_input_options(self) -> tuple[str, ...]:
        if not self.prefers_videotoolbox:
            raise RuntimeError("VideoToolbox is required for video decoding")
        return VT_INPUT

    @property
    def encode_slots(self) -> int:
        """Two independent HD streams can share the media engine."""
        return 2 if self.prefers_videotoolbox and self.cpu_count >= 6 else 1

    @property
    def analysis_threads(self) -> int:
        """I/O-bound OpenCV workers (scene scoring, thumbnails)."""
        return max(2, min(4, self.cpu_count // 2 or 1))


def detect_profile() -> ResourceProfile:
    cpu_count = max(1, os.cpu_count() or 1)
    system = platform.system()
    is_macos = system == "Darwin"
    slots = 1 if is_macos else max(1, min(2, cpu_count // 2 or 1))
    # A disabled hardware engine prevents ingest. No CPU transcode is scheduled.
    vt_disabled = os.getenv("CINEMA_DISABLE_VIDEOTOOLBOX", "").strip().lower() in (
        "1",
        "true",
        "yes",
    )
    return ResourceProfile(
        platform=system.lower(),
        cpu_count=cpu_count,
        process_slots=slots,
        prefers_videotoolbox=is_macos and not vt_disabled,
    )
