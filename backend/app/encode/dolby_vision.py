from __future__ import annotations

import os
import subprocess
import threading
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

from app.config import settings

_SUPPORTED_PROFILES = {5, 8}
_COMPATIBILITY = {
    1: ("PQ", "db1p"),
    4: ("HLG", "db4h"),
}


@dataclass(frozen=True)
class DolbyVisionDelivery:
    profile: int
    level: int
    compatibility_id: int | None
    video_range: str
    codecs: str
    supplemental_codecs: str | None


def build_dolby_vision_delivery(
    profile: int | None,
    level: int | None,
    compatibility_id: int | None,
) -> DolbyVisionDelivery | None:
    if profile not in _SUPPORTED_PROFILES or level is None or level <= 0:
        return None
    if profile == 5:
        # HLS signals Profile 5 with an HEVC base + dvh1 supplemental (same
        # shape as Profile 8) so manifest QC (hvc1 base + PQ range) passes
        # and players that ignore the enhancement still decode the base.
        return DolbyVisionDelivery(
            profile=5,
            level=level,
            compatibility_id=None,
            video_range="PQ",
            codecs="hvc1.1.6.L123.B0",
            supplemental_codecs=f"dvh1.05.{level:02d}",
        )
    if compatibility_id not in _COMPATIBILITY:
        return None
    video_range, brand = _COMPATIBILITY[compatibility_id]
    codecs = f"dvh1.08.{level:02d}"
    return DolbyVisionDelivery(
        profile=8,
        level=level,
        compatibility_id=compatibility_id,
        video_range=video_range,
        codecs=codecs,
        supplemental_codecs=f"{codecs}/{brand}",
    )


def is_supported_dolby_vision_profile(profile: int | None) -> bool:
    return profile in _SUPPORTED_PROFILES


class DolbyVisionRpuError(RuntimeError):
    """Raised when an encode demands Dolby Vision RPU the decoder never
    delivered. Never let the raw x265 frame-0 crash reach the operator:
    RPU presence must be verified at plan time with probe_dolby_vision_rpu
    so DV specs are downgraded before any ffmpeg process spawns."""


def frame_lines_have_dovi_rpu(lines: Iterable[str]) -> bool:
    """True when ffprobe frame output proves decoded frames carry Dolby
    Vision RPU side data (what libx265 demands per frame). The
    stream-level 'DOVI configuration record' explicitly does NOT count:
    it only proves the container declares DV, which is exactly the false
    signal that crashed encodes (config present, zero frame RPU)."""
    for line in lines:
        lowered = line.lower()
        if "configuration" in lowered:
            continue
        if "rpu" in lowered and (
            "dolby" in lowered or "dovi" in lowered or "vision" in lowered
        ):
            return True
    return False


_RPU_CACHE: dict[tuple[str, int, int], bool] = {}
_RPU_CACHE_LOCK = threading.Lock()


def clear_dolby_vision_rpu_cache() -> None:
    with _RPU_CACHE_LOCK:
        _RPU_CACHE.clear()


def probe_dolby_vision_rpu(
    source: Path | str,
    frames: int = 90,
    timeout_seconds: int = 240,
    ffprobe_binary: str | None = None,
) -> bool:
    """Decode the first ``frames`` frames and report whether any carry Dolby
    Vision RPU side data. Fail-safe: ANY probe problem (missing file,
    ffprobe error, timeout) returns False so callers fall back to HDR10/SDR
    instead of gambling a full encode on unverified RPU. Results are cached
    per (path, size, mtime); sources are immutable after ingest."""
    try:
        resolved = os.path.realpath(source)
        file_stat = os.stat(resolved)
        cache_key = (resolved, file_stat.st_size, int(file_stat.st_mtime))
    except OSError:
        return False
    with _RPU_CACHE_LOCK:
        if cache_key in _RPU_CACHE:
            return _RPU_CACHE[cache_key]
    result = _probe_dolby_vision_rpu_uncached(
        source,
        frames=frames,
        timeout_seconds=timeout_seconds,
        ffprobe_binary=ffprobe_binary or settings.ffprobe_binary,
    )
    with _RPU_CACHE_LOCK:
        _RPU_CACHE[cache_key] = result
    return result


def _probe_dolby_vision_rpu_uncached(
    source: Path | str,
    frames: int,
    timeout_seconds: int,
    ffprobe_binary: str,
) -> bool:
    try:
        completed = subprocess.run(
            [
                ffprobe_binary,
                "-v",
                "error",
                "-show_frames",
                "-read_intervals",
                f"%+#{max(1, frames)}",
                "-select_streams",
                "v:0",
                str(source),
            ],
            capture_output=True,
            text=True,
            timeout=timeout_seconds,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    if completed.returncode != 0:
        return False
    return frame_lines_have_dovi_rpu(completed.stdout.splitlines())


# Fallback grades when a planned DV encode cannot receive RPU. Profile 8
# carries an HDR10-compatible base layer, so HDR10 (PQ) — or HLG when the
# compatibility ID says the base is HLG — preserves the grade. Profile 5
# (IPT, no compatible base) has no correct HDR fallback, so SDR.
HDR10_FALLBACK_COLORS = ("bt2020", "smpte2084", "bt2020nc")
HLG_FALLBACK_COLORS = ("bt2020", "arib-std-b67", "bt2020nc")


def dolby_vision_fallback_kind(
    profile: int | None, compatibility_id: int | None
) -> str | None:
    """Return 'hdr10', 'hlg' or 'sdr' when a DV profile needs a non-DV
    fallback, else None when the profile was never DV in the first place."""
    if profile == 8:
        return "hlg" if compatibility_id == 4 else "hdr10"
    if profile == 5:
        return "sdr"
    return None
