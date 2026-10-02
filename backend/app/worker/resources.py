from __future__ import annotations

import os
import platform
from dataclasses import dataclass


@dataclass(frozen=True)
class ResourceProfile:
    platform: str
    cpu_count: int
    process_slots: int
    prefers_videotoolbox: bool

    @property
    def ffmpeg_input_options(self) -> tuple[str, ...]:
        return ("-hwaccel", "videotoolbox") if self.prefers_videotoolbox else ()

    @property
    def encode_slots(self) -> int:
        """Parallel rendition encodes for this machine.

        VideoToolbox encodes run on fixed-function hardware and are
        CPU/RAM-light, so 3 parallel 4K encodes fit an 8 GB M2 Air.
        Software x264/x265 saturate cores instead: 2 slots on 8+ cores,
        otherwise strictly sequential.
        """
        if self.prefers_videotoolbox:
            return 3 if self.cpu_count >= 8 else 2
        return 2 if self.cpu_count >= 8 else 1

    @property
    def analysis_threads(self) -> int:
        """I/O-bound OpenCV workers (scene scoring, thumbnails)."""
        return max(2, min(4, self.cpu_count // 2 or 1))


def detect_profile() -> ResourceProfile:
    cpu_count = max(1, os.cpu_count() or 1)
    system = platform.system()
    is_macos = system == "Darwin"
    slots = 1 if is_macos else max(1, min(2, cpu_count // 2 or 1))
    # Kill-switch: VideoToolbox HW encode sessions go catatonic on long
    # 4K runs in this ffmpeg build (frames in, ~nothing out, hours lost;
    # proven across isolated 8s repros vs wedged 20+min chunk encodes).
    # Software x264/x265 is slower per frame but finishes reliably (all
    # zero-drift slice proofs ran software). Set
    # CINEMA_DISABLE_VIDEOTOOLBOX=1 to force software everywhere.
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
