from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Literal

from app.encode.audio import plan_audio_delivery
from app.encode.dolby_vision import (
    HDR10_FALLBACK_COLORS,
    HLG_FALLBACK_COLORS,
    build_dolby_vision_delivery,
    dolby_vision_fallback_kind,
)
from app.media.probe import SourceProbe

VideoCodec = Literal["h264", "hevc", "av1"]

_RENDITION_LADDER = (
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
    # True when an HDR source must be tone-mapped to SDR for this spec.
    # H.264 has no HDR story in HLS (players expect SDR, QC forbids
    # HDR10-on-AVC), so the H.264 fallback ladder for HDR titles is
    # genuine tone-mapped SDR, never relabeled PQ.
    tonemap_sdr: bool = False
    source_transfer: str | None = None
    min_bitrate_bps: int = 500_000
    is_10bit: bool = False
    source_10bit: bool | None = None
    # max_bitrate_bps starts as the search ceiling and becomes the chosen
    # average target for encoding. Keep the UHD upper bound independent.
    uhd_limit_bps: int | None = None
    peak_bitrate_bps: int | None = None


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
    # Near-standard tolerance: cropped/odd masters that land within ~1%
    # of a standard raster still earn that rung. A fixed pixel number
    # would just move the cliff (17px off fails a 16px gate); proportional
    # keeps the promise instead: ≤1% upscale is invisible at any rung size,
    # while genuine upscales (a 720p source asking for 1080p) still refuse.
    # Never invents more than 1% of pixels in either dimension.
    def _within(base: int, actual: int) -> bool:
        return base <= actual * 1.01

    ladder: list[tuple[int, int]] = []
    for base_w, base_h in _RENDITION_LADDER:
        if is_standard_16_9:
            if _within(base_h, source_height) and _within(base_w, source_width):
                # Snap to the standard raster: within tolerance the upscale
                # is a fraction of a percent and keeps rungs exact.
                ladder.append((base_w, base_h))
        else:
            if _within(base_w, source_width):
                calc_h = int(round(base_w / aspect))
                calc_h = calc_h - (calc_h % 2)
                if _within(calc_h, source_height):
                    ladder.append((base_w, calc_h))
    if not ladder and source_width >= 480 and source_height >= 270:
        ladder.append((source_width - (source_width % 2), source_height - (source_height % 2)))
    return tuple(ladder)


def _fps_factor(fps: float | None) -> float:
    """Frame-rate scaling: 60fps needs ~1.4-1.5x the bits of 24fps for the
    same perceptual quality. Unknown fps stays neutral (never punishes)."""
    if fps is None or not fps > 0:
        return 1.0
    return min(max(fps / 24.0, 1.0), 1.5)


def _complexity_factor(mean: float | None) -> float:
    """Content-complexity scaling on the same curve as the quality search
    (quality_search.complexity_multiplier): grainy action earns headroom,
    calm animation gets a lower ceiling. None stays neutral."""
    if mean is None or not mean >= 0:
        return 1.0
    bounded = min(max(mean, 0.0), 1.0)
    return 0.75 + bounded * 0.60


def _min_bitrate() -> int:
    """Baseline lower search bound for VMAF bisection (500 kbps)."""
    return 500_000


def dynamic_floor_bps(
    width: int,
    height: int,
    fps: float | None = None,
    complexity_mean: float | None = None,
    scene_count: int | None = None,
) -> int:
    """Reserve 0.08 bits/pixel/frame for cut-heavy or complex titles."""
    baseline = _min_bitrate()
    is_action = (scene_count or 0) >= 800 or (complexity_mean or 0.0) >= 0.40
    if not is_action or width <= 0 or height <= 0:
        return baseline
    pixels = width * height
    rate = fps if fps and fps > 0 else 24.0
    return int(max(baseline, pixels * 0.08 * min(rate, 30.0)))


def _max_bitrate(
    width: int,
    height: int,
    codec: VideoCodec,
    fps: float | None = None,
    complexity_mean: float | None = None,
) -> int:
    codec_multiplier = 1.0 if codec == "h264" else (0.58 if codec == "av1" else 0.82)
    pixels = width * height
    ceiling = (
        pixels * 6.5 * codec_multiplier * _fps_factor(fps) * _complexity_factor(complexity_mean)
    )
    return int(max(500_000, ceiling))


def mean_complexity(complexities: list[float] | tuple[float, ...] | None) -> float | None:
    """Mean scene complexity for ceiling scaling; None when unavailable."""
    if not complexities:
        return None
    values = [c for c in complexities if isinstance(c, (int, float)) and c == c]
    if not values:
        return None
    return sum(values) / len(values)


def build_plan(
    source: SourceProbe,
    target_codecs: tuple[VideoCodec, ...] = ("hevc", "h264"),
    complexity_mean: float | None = None,
    scene_count: int | None = None,
) -> EncodingPlan:
    if not target_codecs:
        raise ValueError("at least one target video codec is required")
    # AV1 is not planned and will never be accommodated: rejected here so
    # it can never be scheduled even if a caller requests it.
    if any(codec not in {"h264", "hevc"} for codec in target_codecs):
        raise ValueError("unsupported target video codec (av1 is not accommodated)")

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
    source_hdr = (source.video.transfer or "") in ("smpte2084", "arib-std-b67")
    for codec in target_codecs:
        if codec in seen_codecs:
            continue
        seen_codecs.add(codec)
        # Use each family's actual top rung, including on cropped/QHD sources.
        family = ladder
        if codec == "h264":
            family = tuple((w, h) for w, h in ladder if w <= 1920 and h <= 1080)
            if len(family) < min(2, len(ladder)) and source.video.height > 1080:
                # Fit tall masters inside the same HD boxes, preserving aspect.
                ratio = source.video.width / source.video.height
                family = tuple((max(2, round(h * ratio / 2) * 2), h) for h in (720, 1080)
                               if h <= source.video.height and h * ratio <= 1920)
        for width, height in family:
            # HDR discipline: H.264 carries SDR only. For HDR sources the
            # fallback rungs are tone-mapped to BT.709 SDR at encode time
            # (see ffmpeg tonemap_sdr); the manifest then correctly
            # signals SDR and QC's HDR10-must-be-HEVC rule stays green.
            tonemap = codec == "h264" and (
                source_hdr or source.video.dolby_vision_profile is not None
            )
            if tonemap:
                primaries, transfer, matrix = "bt709", "bt709", "bt709"
            else:
                primaries, transfer, matrix = (
                    source.video.color_primaries,
                    source.video.transfer,
                    source.video.matrix,
                )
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
                    quality_target=94.0 if (width, height) == family[-1] else 92.0,
                    source_10bit=source.video.is_10bit,
                    min_bitrate_bps=dynamic_floor_bps(
                        width,
                        height,
                        source.video.fps,
                        complexity_mean,
                        scene_count,
                    ),
                    max_bitrate_bps=_max_bitrate(
                        width,
                        height,
                        codec,
                        source.video.fps,
                        complexity_mean,
                    ),
                    uhd_limit_bps=(
                        _max_bitrate(width, height, codec, source.video.fps, 1.0)
                        if width >= 3840 else None
                    ),
                    color_primaries=primaries,
                    transfer=transfer,
                    matrix=matrix,
                    dolby_vision_profile=dv_profile,
                    dolby_vision_level=dv_level,
                    dolby_vision_compatibility_id=dv_compatibility,
                    tonemap_sdr=tonemap,
                    source_transfer=source.video.transfer if tonemap else None,
                    is_10bit=getattr(source.video, "is_10bit", False) if codec == "hevc" else False,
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
                source_faithful=delivery.source_faithful and ch == item.channels,
            )
        )
    # Stereo companion: when the source offers only multichannel audio,
    # boutique stereo-only gear (phones, laptops, some browsers) would
    # otherwise depend on live downmixing. A dedicated AAC-stereo delivery
    # becomes the default HLS group; surround stays as the alternate.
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
                    sample_rate_hz=48_000,
                    bitrate_bps=256_000,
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


def build_verified_plan(
    source: SourceProbe,
    source_path: Path | str | None = None,
    target_codecs: tuple[VideoCodec, ...] = ("hevc", "h264"),
    complexity_mean: float | None = None,
    on_dolby_vision_fallback: Callable[[int, str], None] | None = None,
    scene_count: int | None = None,
) -> EncodingPlan:
    """Plan only grades the hardware worker can actually deliver.

    VideoToolbox cannot re-inject Dolby Vision RPU metadata. P8.1 and
    P8.4 have independently playable bases. Never relabel P5 IPT as PQ.
    """
    profile = source.video.dolby_vision_profile
    compatibility = source.video.dolby_vision_compatibility_id
    if profile is None:
        return build_plan(source, target_codecs, complexity_mean, scene_count)
    if profile != 8 or compatibility not in (1, 4):
        raise ValueError(f"Dolby Vision P{profile} has no supported VideoToolbox base layer")
    fallback = dolby_vision_fallback_kind(profile, compatibility)
    if on_dolby_vision_fallback:
        on_dolby_vision_fallback(profile, fallback or "hdr10")
    primaries, transfer, matrix = (
        HLG_FALLBACK_COLORS if fallback == "hlg" else HDR10_FALLBACK_COLORS
    )
    hdr_video = replace(
        source.video,
        color_primaries=primaries,
        transfer=transfer,
        matrix=matrix,
        hdr=True,
        dolby_vision=False,
        dolby_vision_profile=None,
        dolby_vision_level=None,
        dolby_vision_compatibility_id=None,
    )
    return build_plan(
        replace(source, video=hdr_video), target_codecs, complexity_mean, scene_count
    )
