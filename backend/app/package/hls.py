from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path


def av1_codecs(height: int, ten_bit: bool) -> str:
    """RFC 8216 `av01` codec string for our ladder.

    Profile 0 (Main), Main tier, 8-bit SDR or 10-bit HDR. Level is the
    minimum covering the rung at 24-30fps (720p→L4.0, 1080p+→L5.0, which
    also covers 1440p and our ≤2160p 4K). Understating breaks playback;
    overstating excludes weak decoders — so exactly minimal.
    """
    level = "04" if height <= 720 else "05"
    depth = "10" if ten_bit else "08"
    return f"av01.0.{level}M.{depth}"


@dataclass(frozen=True)
class HlsVideoVariant:
    uri: str
    bandwidth_bps: int
    average_bandwidth_bps: int
    width: int
    height: int
    codecs: str
    frame_rate: float
    video_range: str | None = None
    supplemental_codecs: str | None = None

    def validate(self) -> None:
        if self.bandwidth_bps <= 0 or self.average_bandwidth_bps <= 0:
            raise ValueError("HLS bandwidth values must be positive")
        if self.width <= 0 or self.height <= 0:
            raise ValueError("HLS resolution must be positive")
        if self.frame_rate <= 0:
            raise ValueError("HLS frame rate must be positive")
        if not self.uri or not self.codecs:
            raise ValueError("HLS variant URI and codecs are required")
        if self.video_range not in {None, "SDR", "HLG", "PQ"}:
            raise ValueError("unsupported HLS video range")
        if self.supplemental_codecs and not self.supplemental_codecs.startswith("dvh1."):
            raise ValueError("unsupported HLS supplemental codec")


@dataclass(frozen=True)
class HlsAudioGroup:
    group_id: str
    name: str
    uri: str
    language: str
    codecs: str
    channels: str
    default: bool = False
    autoselect: bool | None = None

    def validate(self) -> None:
        values = (
            self.group_id,
            self.name,
            self.uri,
            self.language,
            self.codecs,
            self.channels,
        )
        if not all(values):
            raise ValueError("HLS audio group fields are required")


@dataclass(frozen=True)
class HlsAuthor:
    variants: tuple[HlsVideoVariant, ...]
    audio_groups: tuple[HlsAudioGroup, ...] = ()

    def render_master(self) -> str:
        if not self.variants:
            raise ValueError("at least one HLS video variant is required")
        for variant in self.variants:
            variant.validate()
        for audio in self.audio_groups:
            audio.validate()

        lines = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-INDEPENDENT-SEGMENTS"]
        for audio in self.audio_groups:
            default = "YES" if audio.default else "NO"
            autoselect = (
                "YES"
                if (audio.autoselect if audio.autoselect is not None else audio.default)
                else "NO"
            )
            lines.append(
                "#EXT-X-MEDIA:TYPE=AUDIO,"
                f'GROUP-ID="{audio.group_id}",'
                f'NAME="{audio.name}",'
                f'LANGUAGE="{audio.language}",'
                f"DEFAULT={default},AUTOSELECT={autoselect},"
                f'CHANNELS="{audio.channels}",'
                f'CODECS="{audio.codecs}",'
                f'URI="{audio.uri}"'
            )

        variants = sorted(
            self.variants,
            key=lambda item: (item.bandwidth_bps, item.height, item.uri),
        )
        for variant in variants:
            codecs_list = [variant.codecs]
            if self.audio_groups:
                default_audio = next((a for a in self.audio_groups if a.default), self.audio_groups[0])
                if default_audio.codecs and default_audio.codecs not in variant.codecs:
                    codecs_list.append(default_audio.codecs)
            combined_codecs = ",".join(codecs_list)

            attributes = [
                f"BANDWIDTH={variant.bandwidth_bps}",
                f"AVERAGE-BANDWIDTH={variant.average_bandwidth_bps}",
                f"RESOLUTION={variant.width}x{variant.height}",
                f"FRAME-RATE={variant.frame_rate:.3f}",
                f'CODECS="{combined_codecs}"',
            ]
            if variant.supplemental_codecs:
                attributes.append(f'SUPPLEMENTAL-CODECS="{variant.supplemental_codecs}"')
            if self.audio_groups:
                attributes.append(f'AUDIO="{self.audio_groups[0].group_id}"')
            if variant.video_range:
                attributes.append(f"VIDEO-RANGE={variant.video_range}")
            lines.append("#EXT-X-STREAM-INF:" + ",".join(attributes))
            lines.append(variant.uri)
        return "\n".join(lines) + "\n"


def write_master(author: HlsAuthor, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(author.render_master(), encoding="utf-8")
