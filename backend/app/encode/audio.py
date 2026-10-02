from __future__ import annotations

from dataclasses import dataclass

from app.media.probe import SourceAudioFacts

PASSTHROUGH_CODECS = frozenset({"aac", "ac3", "eac3", "alac", "opus", "flac"})
BROWSER_NATIVE_CODECS = frozenset({"aac", "opus"})


@dataclass(frozen=True)
class AudioDelivery:
    codec: str
    channels: int
    sample_rate_hz: int
    bitrate_bps: int
    source_faithful: bool
    transcode_required: bool


def plan_audio_delivery(
    source: SourceAudioFacts,
    browser_compatible: bool,
) -> AudioDelivery:
    normalized = source.codec.lower()
    # Delivery grid is always 48kHz: 44.1k AAC (1024 spp = 23.22ms) never
    # integer-aligns to 6s video segments, so Shaka cuts walk per segment.
    # 44.1k sources (even AAC) must transcode to 48k instead of copying.
    rate = source.sample_rate or 48_000
    if rate != 48_000:
        return AudioDelivery(
            codec="aac",
            channels=source.channels,
            sample_rate_hz=48_000,
            bitrate_bps=448_000 if source.channels > 2 else 256_000,
            source_faithful=False,
            transcode_required=True,
        )
    if normalized in BROWSER_NATIVE_CODECS or (
        not browser_compatible and normalized in PASSTHROUGH_CODECS
    ):
        return AudioDelivery(
            codec=source.codec,
            channels=source.channels,
            sample_rate_hz=48_000,
            bitrate_bps=source.bitrate_bps or 256_000,
            source_faithful=True,
            transcode_required=False,
        )

    return AudioDelivery(
        codec="aac",
        channels=source.channels,
        sample_rate_hz=48_000,
        bitrate_bps=448_000 if source.channels > 2 else 256_000,
        source_faithful=False,
        transcode_required=True,
    )
