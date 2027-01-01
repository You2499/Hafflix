from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

DEFAULT_SEGMENT_DURATION = 6.0


@dataclass(frozen=True)
class CmafVideoInput:
    input_path: Path
    output_dir: Path
    stream_name: str


@dataclass(frozen=True)
class CmafAudioInput:
    input_path: Path
    output_dir: Path
    stream_name: str
    language: str


@dataclass(frozen=True)
class CmafPackagePlan:
    command: tuple[str, ...]
    output_dir: Path


def _validate_segment_duration(value: float) -> float:
    if value <= 0:
        raise ValueError("segment duration must be positive")
    return value


def build_shaka_command(
    videos: tuple[CmafVideoInput, ...],
    audios: tuple[CmafAudioInput, ...],
    output_dir: Path,
    segment_duration: float = DEFAULT_SEGMENT_DURATION,
) -> CmafPackagePlan:
    duration = _validate_segment_duration(segment_duration)
    if not videos and not audios:
        raise ValueError("at least one video or audio input is required")

    output_dir.mkdir(parents=True, exist_ok=True)
    command: list[str] = [
        "packager",
        f"--segment_duration={duration:g}",
        f"--fragment_duration={duration:g}",
        "--segment_sap_aligned=true",
        "--fragment_sap_aligned=true",
        "--generate_static_live_mpd=false",
    ]

    for video in videos:
        target_dir = output_dir / video.stream_name
        command.append(
            "in="
            f"{video.input_path},stream=video,playlist_name={target_dir / 'playlist.m3u8'},"
            f"init_segment={target_dir / 'init.mp4'},"
            f"segment_template={target_dir / 'seg-$Number$.m4s'}"
        )

    for audio in audios:
        target_dir = output_dir / audio.stream_name
        language = audio.language.strip()
        language_option = f",language={language}" if language and language != "und" else ""
        command.append(
            "in="
            f"{audio.input_path},stream=audio{language_option},"
            f"playlist_name={target_dir / 'playlist.m3u8'},"
            f"init_segment={target_dir / 'init.mp4'},"
            f"segment_template={target_dir / 'seg-$Number$.m4s'}"
        )

    command.append(f"--hls_master_playlist_output={output_dir / 'master.m3u8'}")
    return CmafPackagePlan(tuple(command), output_dir)
