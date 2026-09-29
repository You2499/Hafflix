from __future__ import annotations

import json
import shutil
import subprocess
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


# ffprobe profile names to hvc1 template heads, verified against actual
# packaged boxes (Main -> "1.6", Main 10 -> "2.4"). Only the LEVEL travels
# from measurement; the head is stable per profile.
_HEVC_TEMPLATE_HEAD = {"Main": "1.6", "Main 10": "2.4"}


def measured_codecs(init_path: Path, fallback: str) -> str:
    """CODECS string measured from a packaged init segment.

    The hardcoded profile/level guesses mismatch real boxes (avc1.640028
    vs actual 64001F on low rungs; L123 vs actual L120/L150 on HEVC) and
    strict parsers stall on them. avcC bytes give the exact avc1 string;
    ffprobe's level corrects the hevc template. Never raises — returns
    the fallback on any failure.
    """
    try:
        if not init_path.is_file():
            return fallback
        data = init_path.read_bytes()
        marker = data.find(b"avcC")
        # avcC box: [size:4][type:4][configVer:1][profile:1][constraints:1][level:1]
        if marker > 0 and marker + 8 <= len(data):
            profile, constraints, level = data[marker + 5], data[marker + 6], data[marker + 7]
            return f"avc1.{profile:02X}{constraints:02X}{level:02X}"
        if b"hvcC" not in data:
            return fallback
        ffprobe = shutil.which("ffprobe")
        if not ffprobe:
            return fallback
        out = subprocess.run(
            [
                ffprobe, "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=codec_name,profile,level",
                "-of", "json", str(init_path),
            ],
            capture_output=True,
            timeout=30,
        )
        streams = json.loads(out.stdout or "{}").get("streams", [])
        if out.returncode != 0 or not streams:
            return fallback
        stream = streams[0]
        if (stream.get("codec_name") or "").lower() not in {"hevc", "h265"}:
            return fallback
        head = _HEVC_TEMPLATE_HEAD.get(str(stream.get("profile", "")))
        level = stream.get("level")
        if head is None or not isinstance(level, int) or level <= 0:
            return fallback
        return f"hvc1.{head}.L{level}.B0"
    except Exception:
        return fallback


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
