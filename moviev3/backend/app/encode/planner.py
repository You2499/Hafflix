from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from app.encode.audio import plan_audio_delivery
from app.encode.dolby_vision import build_dolby_vision_delivery
from app.media.probe import SourceProbe

VideoCodec = Literal["h264", "hevc"]

_RENDITION_LADDER = (
    (854, 480),
    (1280, 720),
    (1920, 1080),
    (2560, 1440),
    (3840, 2160),
)


@dataclass(frozen=True)
class VideoRenditionSpec:
    width: int
    height: int
    codec: VideoCodec
    quality_target: float
    max_bitrate_bps: int
    color_primaries: str | None = None
    transfer: str | None = None
    matrix: str | None = None
    dolby_vision_profile: int | None = None
    dolby_vision_level: int | None = None
    dolby_vision_compatibility_id: int | None = None


@dataclass(frozen=True)
class AudioDeliverySpec:
    codec: str
    channels: int
    sample_rate_hz: int
    bitrate_bps: int
    source_faithful: bool


@dataclass(frozen=True)
class EncodingPlan:
    video_renditions: tuple[VideoRenditionSpec, ...]
    audio_deliveries: tuple[AudioDeliverySpec, ...]
    preserve_hdr: bool
    preserve_dolby_vision: bool


def _ladder(source_width: int, source_height: int) -> tuple[tuple[int, int], ...]:
    if source_width <= 0 or source_height <= 0:
        return ()
    aspect = source_width / source_height
    is_standard_16_9 = abs(aspect - (16.0 / 9.0)) < 0.04

    ladder: list[tuple[int, int]] = []
    for base_w, base_h in _RENDITION_LADDER:
        if is_standard_16_9:
            if base_h <= source_height and base_w <= source_width:
                ladder.append((base_w, base_h))
        else:
            if base_w <= source_width:
                calc_h = int(round(base_w / aspect))
                calc_h = calc_h - (calc_h % 2)
                if calc_h <= source_height:
                    ladder.append((base_w, calc_h))
    if not ladder and source_width >= 480 and source_height >= 270:
        ladder.append((source_width - (source_width % 2), source_height - (source_height % 2)))
    return tuple(ladder)


def _max_bitrate(width: int, height: int, codec: VideoCodec) -> int:
    codec_multiplier = 1.0 if codec == "h264" else 0.82
    pixels = width * height
    return int(max(350_000, min(16_000_000, pixels * 6.5 * codec_multiplier)))


def build_plan(
    source: SourceProbe,
    target_codecs: tuple[VideoCodec, ...] = ("h264", "hevc"),
) -> EncodingPlan:
    if not target_codecs:
        raise ValueError("at least one target video codec is required")
    if any(codec not in {"h264", "hevc"} for codec in target_codecs):
        raise ValueError("unsupported target video codec")

    ladder = _ladder(source.video.width, source.video.height)
    if not ladder:
        raise ValueError("source resolution is too small for a VOD rendition")

    dv_delivery = build_dolby_vision_delivery(
        source.video.dolby_vision_profile,
        source.video.dolby_vision_level,
        source.video.dolby_vision_compatibility_id,
    )
    specs: list[VideoRenditionSpec] = []
    seen_codecs: set[VideoCodec] = set()
    for codec in target_codecs:
        if codec in seen_codecs:
            continue
        seen_codecs.add(codec)
        for width, height in ladder:
            # Storage policy: H.264 is the universal fallback, kept up to
            # 1080p. At 1440p and above every device from the last decade
            # plays HEVC, so the H.264 top rungs (pure duplication at the
            # highest bitrates) are not built.
            if codec == "h264" and width >= 2560:
                continue
            dv_profile = dv_delivery.profile if codec == "hevc" and dv_delivery else None
            dv_level = dv_delivery.level if codec == "hevc" and dv_delivery else None
            dv_compatibility = (
                dv_delivery.compatibility_id
                if codec == "hevc" and dv_delivery
                else None
            )
            specs.append(
                VideoRenditionSpec(
                    width=width,
                    height=height,
                    codec=codec,
                    quality_target=94.0,
                    max_bitrate_bps=_max_bitrate(width, height, codec),
                    color_primaries=source.video.color_primaries,
                    transfer=source.video.transfer,
                    matrix=source.video.matrix,
                    dolby_vision_profile=dv_profile,
                    dolby_vision_level=dv_level,
                    dolby_vision_compatibility_id=dv_compatibility,
                )
            )

    audio_specs: list[AudioDeliverySpec] = []
    for item in source.audio:
        delivery = plan_audio_delivery(item, browser_compatible=True)
        ch = min(item.channels, 6) if delivery.codec == "aac" else item.channels
        audio_specs.append(
            AudioDeliverySpec(
                codec=delivery.codec,
                channels=ch,
                sample_rate_hz=delivery.sample_rate_hz,
                bitrate_bps=delivery.bitrate_bps,
                source_faithful=delivery.source_faithful,
            )
        )
    # Stereo companion: when the source offers only multichannel audio,
    # boutique stereo-only gear (phones, laptops, some browsers) would
    # otherwise depend on live downmixing. A dedicated AAC-stereo delivery
    # becomes the default HLS group; surround stays as the alternate.
    # 144 kbps AAC-LC sits above every published stereo transparency point
    # with margin, replacing the previous 256 kbps (2x transparent).
    has_stereo = any(
        spec.codec == "aac" and (spec.channels or 2) <= 2 for spec in audio_specs
    )
    if not has_stereo:
        donor = next(
            (item for item in source.audio if (item.channels or 0) > 2), None
        )
        if donor is not None:
            audio_specs.append(
                AudioDeliverySpec(
                    codec="aac",
                    channels=2,
                    sample_rate_hz=donor.sample_rate or 48_000,
                    bitrate_bps=144_000,
                    source_faithful=False,
                )
            )
    audio = tuple(audio_specs)

    return EncodingPlan(
        video_renditions=tuple(specs),
        audio_deliveries=audio,
        preserve_hdr=source.video.hdr,
        preserve_dolby_vision=dv_delivery is not None,
    )
