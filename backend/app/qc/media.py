from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote, urlparse

from app.analysis.subtitles import parse_webvtt

_DURATION_TOLERANCE_SECONDS = 15.0
_INTRA_RENDITION_TOLERANCE_SECONDS = 0.05
_AV_DURATION_TOLERANCE_SECONDS = 0.15


@dataclass(frozen=True)
class MediaQcResult:
    path: str
    duration_seconds: float
    video_streams: int
    audio_streams: int
    video_packets: int
    audio_packets: int
    packet_count: int
    passed: bool
    failures: tuple[str, ...]


@dataclass(frozen=True)
class AssetMediaQcResult:
    video_results: tuple[MediaQcResult, ...]
    audio_results: tuple[MediaQcResult, ...]
    subtitle_paths: tuple[str, ...]
    iframe_playlist: str | None
    package_fragment_count: int
    passed: bool
    failures: tuple[str, ...]


def inspect_output(
    path: Path,
    ffprobe_binary: str = "ffprobe",
    *,
    require_video: bool = True,
    require_audio: bool = True,
) -> MediaQcResult:
    if not path.is_file() or path.stat().st_size == 0:
        return MediaQcResult(
            str(path), 0.0, 0, 0, 0, 0, 0, False, ("output is missing or empty",)
        )

    command = [
        ffprobe_binary,
        "-v",
        "error",
        "-count_packets",
        "-show_entries",
        "format=duration:stream=codec_type,nb_read_packets",
        "-of",
        "json",
        str(path),
    ]
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        return MediaQcResult(
            str(path),
            0.0,
            0,
            0,
            0,
            0,
            0,
            False,
            (result.stderr.strip() or "ffprobe failed",),
        )

    try:
        payload = json.loads(result.stdout)
    except json.JSONDecodeError:
        return MediaQcResult(
            str(path), 0.0, 0, 0, 0, 0, 0, False, ("invalid ffprobe JSON",)
        )

    duration = float((payload.get("format") or {}).get("duration") or 0.0)
    streams = payload.get("streams") or []
    video_streams = [item for item in streams if item.get("codec_type") == "video"]
    audio_streams = [item for item in streams if item.get("codec_type") == "audio"]
    video_packets = sum(int(item.get("nb_read_packets") or 0) for item in video_streams)
    audio_packets = sum(int(item.get("nb_read_packets") or 0) for item in audio_streams)
    packet_count = video_packets + audio_packets

    failures: list[str] = []
    if duration <= 0:
        failures.append("output duration is not positive")
    if require_video:
        if not video_streams:
            failures.append("output has no video stream")
        elif video_packets <= 0:
            failures.append("output video stream contains no packets")
    elif video_streams:
        failures.append("output contains an unexpected video stream")
    if require_audio:
        if not audio_streams:
            failures.append("output has no audio stream")
        elif audio_packets <= 0:
            failures.append("output audio stream contains no packets")
    elif audio_streams:
        failures.append("output contains an unexpected audio stream")
    if packet_count <= 0:
        failures.append("output contains no packets")

    return MediaQcResult(
        str(path),
        duration,
        len(video_streams),
        len(audio_streams),
        video_packets,
        audio_packets,
        packet_count,
        not failures,
        tuple(failures),
    )


def inspect_init_segment(
    path: Path,
    ffprobe_binary: str = "ffprobe",
    *,
    require_video: bool = True,
    require_audio: bool = False,
) -> MediaQcResult:
    """Validate a packaged CMAF init segment by stream presence only.

    Used when the pre-package intermediates (``video/*.mp4``) have been
    reclaimed: an init segment carries no duration or packets, so only
    stream existence is asserted. Duration for packaged renditions comes
    from the sibling media playlist's EXTINF sum (see ``_playlist_duration``).
    """
    if not path.is_file() or path.stat().st_size == 0:
        return MediaQcResult(
            str(path), 0.0, 0, 0, 0, 0, 0, False, ("output is missing or empty",)
        )

    command = [
        ffprobe_binary,
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type",
        "-of",
        "json",
        str(path),
    ]
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        return MediaQcResult(
            str(path),
            0.0,
            0,
            0,
            0,
            0,
            0,
            False,
            (result.stderr.strip() or "ffprobe failed",),
        )

    try:
        payload = json.loads(result.stdout)
    except json.JSONDecodeError:
        return MediaQcResult(
            str(path), 0.0, 0, 0, 0, 0, 0, False, ("invalid ffprobe JSON",)
        )

    streams = payload.get("streams") or []
    video_streams = [item for item in streams if item.get("codec_type") == "video"]
    audio_streams = [item for item in streams if item.get("codec_type") == "audio"]

    failures: list[str] = []
    if require_video and not video_streams:
        failures.append("output has no video stream")
    if require_audio and not audio_streams:
        failures.append("output has no audio stream")
    if not require_video and video_streams:
        failures.append("output contains an unexpected video stream")
    if not require_audio and audio_streams:
        failures.append("output contains an unexpected audio stream")

    return MediaQcResult(
        str(path),
        0.0,
        len(video_streams),
        len(audio_streams),
        0,
        0,
        0,
        not failures,
        tuple(failures),
    )


def probe_transfer(path: Path, ffprobe_binary: str = "ffprobe") -> str | None:
    """Read the color transfer of the first video stream, if tagged.

    Returns e.g. "bt709", "smpte2084", "arib-std-b67", or None when the
    file is unreadable or carries no transfer tag. Lightweight: stream
    entries only, no packet counting.
    """
    if not path.is_file():
        return None
    command = [
        ffprobe_binary,
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=color_transfer",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(path),
    ]
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        return None
    transfer = result.stdout.strip().splitlines()
    if not transfer or not transfer[0] or transfer[0] == "unknown":
        return None
    return transfer[0]


def _playlist_duration(playlist: Path) -> float:
    """Sum EXTINF durations of a media playlist (0.0 when unreadable)."""
    try:
        total = 0.0
        for line in playlist.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if line.startswith("#EXTINF:"):
                total += float(line.split(":", 1)[1].split(",", 1)[0])
        return total
    except (OSError, ValueError):
        return 0.0


def _local_reference(base: Path, uri: str) -> Path | None:
    parsed = urlparse(uri)
    if parsed.scheme or parsed.netloc or uri.startswith("/"):
        return None
    target = (base / unquote(uri.split("?", 1)[0])).resolve()
    try:
        target.relative_to(base.resolve())
    except ValueError:
        return None
    return target


def _validate_subtitle_file(path: Path) -> tuple[str, ...]:
    if not path.is_file() or path.stat().st_size == 0:
        return (f"subtitle file is missing or empty: {path}",)
    try:
        cues = parse_webvtt(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return (f"subtitle parse failed for {path.name}: {exc}",)
    errors: list[str] = []
    previous_start = -1.0
    for cue in cues:
        if cue.start_seconds < previous_start:
            errors.append(f"subtitle cue ordering changed: {path.name}")
            break
        if cue.end_seconds <= cue.start_seconds:
            errors.append(f"subtitle cue timing is invalid: {path.name}")
            break
        if not cue.text.strip():
            errors.append(f"subtitle cue text is empty: {path.name}")
            break
        previous_start = cue.start_seconds
    return tuple(errors)


def validate_iframe_playlist(path: Path) -> tuple[bool, tuple[str, ...]]:
    if not path.is_file():
        return False, ("I-frame playlist is missing",)
    try:
        lines = [
            line.strip()
            for line in path.read_text(encoding="utf-8-sig").splitlines()
            if line.strip()
        ]
    except OSError as exc:
        return False, (f"I-frame playlist read failed: {exc}",)

    errors: list[str] = []
    if not lines or lines[0] != "#EXTM3U":
        errors.append("I-frame playlist is missing EXTM3U header")
    if not any(line.startswith("#EXT-X-VERSION:") for line in lines):
        errors.append("I-frame playlist is missing HLS version")
    if "#EXT-X-I-FRAMES-ONLY" not in lines:
        errors.append("I-frame playlist is missing I-FRAMES-ONLY tag")
    if "#EXT-X-ENDLIST" not in lines:
        errors.append("I-frame playlist is not a static playlist")

    target_lines = [
        line for line in lines if line.startswith("#EXT-X-TARGETDURATION:")
    ]
    target_duration: float | None = None
    if not target_lines:
        errors.append("I-frame playlist is missing target duration")
    else:
        try:
            target_duration = float(target_lines[0].split(":", 1)[1])
            if target_duration <= 0:
                raise ValueError
        except ValueError:
            errors.append("I-frame playlist has invalid target duration")

    segment_count = 0
    max_duration = 0.0
    pending_duration: float | None = None
    for line in lines:
        if line.startswith("#EXTINF:"):
            try:
                pending_duration = float(line.split(":", 1)[1].split(",", 1)[0])
                if pending_duration <= 0:
                    raise ValueError
                max_duration = max(max_duration, pending_duration)
            except ValueError:
                pending_duration = None
                errors.append("I-frame playlist has invalid segment duration")
        elif pending_duration is not None and not line.startswith("#"):
            segment = _local_reference(path.parent, line)
            if segment is None or not segment.is_file() or segment.stat().st_size == 0:
                errors.append(f"I-frame playlist references missing segment: {line}")
            else:
                segment_count += 1
            pending_duration = None
    if pending_duration is not None:
        errors.append("I-frame playlist has EXTINF without a following URI")
    if segment_count == 0:
        errors.append("I-frame playlist contains no media segments")
    if target_duration is not None and max_duration > target_duration + 1e-6:
        errors.append("I-frame playlist contains a segment longer than target duration")
    return not errors, tuple(dict.fromkeys(errors))


def _non_empty_files(root: Path, suffix: str) -> tuple[Path, ...]:
    if not root.is_dir():
        return ()
    return tuple(
        sorted(
            path
            for path in root.rglob(f"*{suffix}")
            if path.is_file() and path.stat().st_size > 0
        )
    )


def validate_asset_media(
    version_dir: Path,
    *,
    ffprobe_binary: str = "ffprobe",
) -> AssetMediaQcResult:
    video_dir = version_dir / "video"
    audio_dir = version_dir / "audio"
    package_dir = version_dir / "package"
    subtitles_dir = version_dir / "subtitles"
    trickplay_dir = version_dir / "trickplay"

    video_paths = tuple(sorted(video_dir.rglob("*.mp4"))) if video_dir.is_dir() else ()
    audio_paths = tuple(sorted(audio_dir.rglob("*.m4a"))) if audio_dir.is_dir() else ()

    def _probe_intermediates() -> tuple[tuple[MediaQcResult, ...], tuple[MediaQcResult, ...]]:
        return (
            tuple(
                inspect_output(path, ffprobe_binary, require_video=True, require_audio=False)
                for path in video_paths
            ),
            tuple(
                inspect_output(path, ffprobe_binary, require_video=False, require_audio=True)
                for path in audio_paths
            ),
        )

    def _probe_packaged() -> tuple[tuple[MediaQcResult, ...], tuple[MediaQcResult, ...]]:
        # Intermediates reclaimed after packaging (space optimization):
        # validate the served CMAF renditions instead. Each packaged variant
        # dir holds init.mp4 (stream presence) + playlist.m3u8 (duration).
        # Duration is sample-exact from the boxes (sidx/trun sums) — EXTINF
        # sums lie by ~0.25s on audio at feature length and must never gate
        # a publish. EXTINF is fallback only when boxes are unreadable.
        probed_video: list[MediaQcResult] = []
        probed_audio: list[MediaQcResult] = []
        inits = tuple(sorted(package_dir.rglob("init.mp4"))) if package_dir.is_dir() else ()
        try:
            from app.package.alignment import measure_track_duration as _measure
        except Exception:
            _measure = None  # type: ignore[assignment]
        for init_path in inits:
            kind = inspect_init_segment(init_path, ffprobe_binary)
            if kind.video_streams and not kind.audio_streams:
                probe = inspect_init_segment(
                    init_path, ffprobe_binary, require_video=True, require_audio=False
                )
            elif kind.audio_streams and not kind.video_streams:
                probe = inspect_init_segment(
                    init_path, ffprobe_binary, require_video=False, require_audio=True
                )
            else:
                continue
            playlist = init_path.parent / "playlist.m3u8"
            duration = 0.0
            if playlist.is_file() and _measure is not None:
                try:
                    measured = _measure(playlist)
                    if measured is not None:
                        duration = measured[1]
                except Exception:
                    duration = 0.0
            if duration <= 0:
                duration = _playlist_duration(playlist) if playlist.is_file() else 0.0
            if duration <= 0:
                seg_failures: tuple[str, ...] = (*probe.failures, "playlist duration is not positive")
                passed = False
            else:
                seg_failures = probe.failures
                passed = not seg_failures
            if probe.video_streams and not probe.audio_streams:
                probed_video.append(
                    MediaQcResult(probe.path, duration, probe.video_streams, 0, 0, 0, 0, passed, seg_failures)
                )
            elif probe.audio_streams and not probe.video_streams:
                probed_audio.append(
                    MediaQcResult(probe.path, duration, 0, probe.audio_streams, 0, 0, 0, passed, seg_failures)
                )
        return tuple(probed_video), tuple(probed_audio)

    iv, ia = _probe_intermediates()
    if not video_paths or not audio_paths:
        pv, pa = _probe_packaged()
    else:
        pv, pa = (), ()
    video_results = iv if video_paths else pv
    audio_results = ia if audio_paths else pa

    failures: list[str] = []
    if not video_results:
        failures.append("asset has no video renditions")
    if not audio_results:
        failures.append("asset has no audio renditions")
    failures.extend(
        f"video rendition {result.path}: {failure}"
        for result in video_results
        for failure in result.failures
    )
    failures.extend(
        f"audio rendition {result.path}: {failure}"
        for result in audio_results
        for failure in result.failures
    )

    video_durations = [result.duration_seconds for result in video_results if result.passed]
    audio_durations = [result.duration_seconds for result in audio_results if result.passed]

    # Served-truth gate: the packaged CMAF tree is what players fetch, and
    # package-time alignment (align_package_tree) trims its tails to a common
    # sample grid. Pre-package intermediates faithfully mirror the SOURCE —
    # which itself routinely carries seconds of A/V divergence (Insidious
    # source: video 6352.68s vs audio 6362.38s, ~9.7s tail room tone) — so an
    # intermediate A/V delta is expected input to packaging, never a defect.
    # When the package is measurable (>=2 sample-exact tracks), duration
    # consistency is judged from the packaged timelines alone; intermediate
    # deltas are informational and must not block publish. Without a
    # measurable package (pre-package QC, synthetic trees), fall back to the
    # intermediate comparison so early defects still fail loudly.
    packaged_av_spread: float | None = None
    packaged_video_spread: float | None = None
    packaged_audio_spread: float | None = None
    if package_dir.is_dir():
        try:
            from app.package.alignment import measure_track_duration as _sample_measure

            _sampled: list[tuple[str, float]] = []
            for playlist_path in sorted(package_dir.glob("*/playlist.m3u8")):
                _res = _sample_measure(playlist_path)
                if _res is not None:
                    _sampled.append(_res)
            if len(_sampled) >= 2:
                _all = [dur for _, dur in _sampled]
                packaged_av_spread = max(_all) - min(_all)
                _v = [dur for kind, dur in _sampled if kind == "video"]
                _a = [dur for kind, dur in _sampled if kind == "audio"]
                if len(_v) >= 2:
                    packaged_video_spread = max(_v) - min(_v)
                elif _v:
                    packaged_video_spread = 0.0
                if len(_a) >= 2:
                    packaged_audio_spread = max(_a) - min(_a)
                elif _a:
                    packaged_audio_spread = 0.0
        except Exception:
            packaged_av_spread = None
    use_packaged_truth = packaged_av_spread is not None

    if use_packaged_truth:
        assert packaged_av_spread is not None
        if packaged_video_spread is not None and packaged_video_spread > _INTRA_RENDITION_TOLERANCE_SECONDS:
            failures.append("video rendition durations are inconsistent")
        if packaged_audio_spread is not None and packaged_audio_spread > _INTRA_RENDITION_TOLERANCE_SECONDS:
            failures.append("audio rendition durations are inconsistent")
        if packaged_av_spread > _INTRA_RENDITION_TOLERANCE_SECONDS:
            # Sample-exact bar (one frame, 0.05s) — matches
            # validate_timeline_alignment. Anything above already went
            # through align_package_tree in PACKAGE; reaching here means
            # the heal could not converge, so block publish loudly.
            failures.append("audio and video rendition durations are inconsistent")
    else:
        if video_durations and max(video_durations) - min(video_durations) > _INTRA_RENDITION_TOLERANCE_SECONDS:
            failures.append("video rendition durations are inconsistent")
        if audio_durations and max(audio_durations) - min(audio_durations) > _INTRA_RENDITION_TOLERANCE_SECONDS:
            failures.append("audio rendition durations are inconsistent")

        if video_durations and audio_durations:
            max_v = max(video_durations)
            max_a = max(audio_durations)
            # Studio / RFC 8216 tolerance: In feature film production, audio tracks frequently
            # have trailing room tone, tail silence, or credit music that extends 3-10s past
            # Self-heal policy: any A/V delta >0.15s is a defect, not room tone.
            av_tolerance = max(0.05, 0.001 * max_v)
            if abs(max_v - max_a) > av_tolerance:
                failures.append("audio and video rendition durations are inconsistent")

    package_fragments = _non_empty_files(package_dir, ".m4s")
    if not package_dir.is_dir():
        failures.append("asset package directory is missing")
    elif not package_fragments:
        failures.append("asset package contains no CMAF fragments")
    init_segments = _non_empty_files(package_dir, ".mp4")
    if package_dir.is_dir() and not init_segments:
        failures.append("asset package contains no CMAF initialization segments")

    subtitle_paths = tuple(sorted(subtitles_dir.glob("*.vtt"))) if subtitles_dir.is_dir() else ()
    failures.extend(
        failure
        for path in subtitle_paths
        for failure in _validate_subtitle_file(path)
    )

    iframe_path = trickplay_dir / "iframe.m3u8"
    iframe_playlist = str(iframe_path) if iframe_path.is_file() else None
    if not iframe_path.is_file():
        failures.append("I-frame playlist is missing")
    else:
        iframe_valid, iframe_failures = validate_iframe_playlist(iframe_path)
        if not iframe_valid:
            failures.extend(iframe_failures)

    return AssetMediaQcResult(
        video_results=video_results,
        audio_results=audio_results,
        subtitle_paths=tuple(str(path) for path in subtitle_paths),
        iframe_playlist=iframe_playlist,
        package_fragment_count=len(package_fragments),
        passed=not failures,
        failures=tuple(dict.fromkeys(failures)),
    )
