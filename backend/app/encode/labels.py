from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class RenditionTier:
    """Canonical display tier for one rendition width class.

    Tiers key off WIDTH (the planner's invariant — heights drift on
    non-16:9 sources, so height-keyed labels lie: 1276 is not 1440p-tall,
    but it is 1440p-class). True raster is always shown alongside.
    """

    key: str
    name: str
    short: str
    min_width: int


_TIERS: tuple[RenditionTier, ...] = (
    RenditionTier(key="t480", name="480p SD", short="480p", min_width=0),
    RenditionTier(key="t720", name="720p HD", short="720p", min_width=961),
    RenditionTier(key="t1080", name="1080p FHD", short="1080p", min_width=1601),
    RenditionTier(key="t1440", name="1440p QHD", short="1440p", min_width=2241),
    RenditionTier(key="t2160", name="2160p 4K", short="2160p", min_width=3201),
)

_CODEC_DISPLAY = {"h264": "H.264", "hevc": "HEVC", "av1": "AV1"}

_HDR_DISPLAY = {
    None: "SDR",
    "SDR": "SDR",
    "HDR10": "HDR10",
    "HLG": "HLG",
    "DOLBY_VISION": "Dolby Vision",
}


@dataclass(frozen=True)
class RenditionLabel:
    tier_key: str
    tier_name: str
    tier_short: str
    codec_label: str
    hdr_label: str
    display: str


def label_rendition(
    width: int,
    height: int,
    codec: str,
    hdr_format: str | None = None,
) -> RenditionLabel:
    """Single owner of user-facing rendition names.

    Display pattern: ``{Tier} · {Codec} ({W}x{H})`` — tier for scanning,
    true raster in parens so non-16:9 heights (956, 1276, 1040…) never lie.
    The frontend mirrors this table exactly (lib/formatters.ts).
    """
    tier = _TIERS[0]
    for candidate in _TIERS:
        if width >= candidate.min_width:
            tier = candidate
    codec_label = _CODEC_DISPLAY.get(codec.lower(), codec.upper())
    hdr_label = _HDR_DISPLAY.get(hdr_format, hdr_format or "SDR")
    return RenditionLabel(
        tier_key=tier.key,
        tier_name=tier.name,
        tier_short=tier.short,
        codec_label=codec_label,
        hdr_label=hdr_label,
        display=f"{tier.name} · {codec_label} ({width}x{height})",
    )
