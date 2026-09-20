from __future__ import annotations

from dataclasses import dataclass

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
