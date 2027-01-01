"""Check the final Shaka video fragments, including shots outside the search set."""
from __future__ import annotations

import math
import shutil
import subprocess
import tempfile
from pathlib import Path
from struct import unpack_from

from app.encode.ffmpeg import video_filter
from app.encode.planner import VideoRenditionSpec
from app.encode.vmaf import run_vmaf
from app.config import settings
from app.media.probe import SourceProbe, snap_cfr_expr


def source_frame_count(path: Path, probe: SourceProbe) -> int | None:
    """Count demuxed access units for CFR AVC/HEVC in Matroska without decoding."""
    video = probe.video
    if (video.vfr or video.codec not in {"h264", "hevc"}
            or "matroska" not in probe.format_name.split(",")):
        return None
    # The container duration includes the audio tail. Multiplying by fps
    # would have hidden duplicated frames in a 24000/1001 feature.
    result = subprocess.run(
        [settings.ffprobe_binary, "-v", "error", "-select_streams", "V:0",
         "-count_packets", "-show_entries", "stream=nb_read_packets",
         "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
        capture_output=True, text=True, check=True, timeout=240,
    )
    value = result.stdout.strip()
    if not value.isdigit() or int(value) <= 0:
        raise ValueError("Could not count source video packets")
    return int(value)


def presentation_frames(path: Path, probe: SourceProbe) -> tuple[int, int]:
    """Expected output length and rounding tolerance on the normalized CFR grid."""
    video = probe.video
    if not video.start_time_seconds:
        exact = source_frame_count(path, probe)
        if exact is not None:
            return exact, 0
    # ffprobe applies container edit lists. Discard preroll and account for
    # display reordering before rebasing, as the hardware filter graph does.
    result = subprocess.run(
        [settings.ffprobe_binary, "-v", "error", "-select_streams", "V:0",
         "-show_packets", "-show_entries", "packet=pts_time,duration_time,flags",
         "-of", "csv=p=0", str(path)],
        capture_output=True, text=True, check=True, timeout=240,
    )
    fps = video.fps or 24.0
    first, end = math.inf, -math.inf
    for line in result.stdout.splitlines():
        fields = line.split(",", 3)
        if not line or len(fields) < 3 or "D" in fields[2]:
            continue
        if fields[0] == "N/A":
            raise ValueError("Video packet has no presentation timestamp")
        pts = float(fields[0])
        duration = float(fields[1]) if fields[1] != "N/A" else 0.0
        if not math.isfinite(pts) or not math.isfinite(duration) or duration < 0:
            raise ValueError("Invalid video presentation timestamp")
        first = min(first, pts)
        end = max(end, pts + (duration or 1 / fps))
    if end <= first or not math.isfinite(end - first):
        raise ValueError("Could not measure the source presentation timeline")
    return max(1, round((end - first) * fps)), 1


def check_frame_count(expected: int | None, actual: int, label: str, tolerance: int = 0) -> None:
    if expected is not None and abs(actual - expected) > tolerance:
        raise ValueError(f"{label} has {actual} packaged frames, expected {expected} from the source")


def _boxes(data: bytes):
    offset = 0
    while offset < len(data):
        size, kind = unpack_from(">I4s", data, offset)
        if size < 8 or size + offset > len(data):
            raise ValueError("Truncated CMAF header")
        yield kind, data[offset+8:offset+size]
        offset += size


def sample_sync(path: Path) -> list[bool]:
    """Read only the moof. Shaka uses one video traf per fragment."""
    with path.open("rb") as f:
        while True:
            header = f.read(8)
            if len(header) != 8:
                raise ValueError(f"Missing moof in {path.name}")
            size, kind = unpack_from(">I4s", header)
            if not 8 <= size <= 2_000_000:
                raise ValueError(f"Invalid header in {path.name}")
            if kind == b"moof":
                data = f.read(size - 8)
                break
            f.seek(size - 8, 1)
    result = []
    for kind, traf in _boxes(data):
        if kind != b"traf":
            continue
        default = None
        for tag, box in _boxes(traf):
            flags = unpack_from(">I", box)[0]
            if tag == b"tfhd" and flags & 32:
                pos = 8 + 8 * bool(flags & 1) + 4 * (flags & 26).bit_count()
                default = unpack_from(">I", box, pos)[0]
            if tag != b"trun":
                continue
            count = unpack_from(">I", box, 4)[0]
            if not 0 < count <= 10000:
                raise ValueError("Invalid fragment frame count")
            pos = 8 + 4 * bool(flags & 1)
            first = None
            if flags & 4:
                first = unpack_from(">I", box, pos)[0]
                pos += 4
            for i in range(count):
                pos += 4 * (flags & 0x300).bit_count()
                sample = first if i == 0 and first is not None else default
                if flags & 0x400:
                    sample = unpack_from(">I", box, pos)[0]
                    pos += 4
                pos += 4 * bool(flags & 0x800)
                if sample is None:
                    raise ValueError(f"Missing sample flags in {path.name}")
                result.append(not (sample & 0x10000))
    if not result or not result[0]:
        raise ValueError(f"Missing independent first frame in {path.name}")
    return result


def inspect_grid(folder: Path) -> tuple[list[tuple[Path, int, int]], int]:
    grid = []
    offset = run = longest = 0
    for line in (folder / "playlist.m3u8").read_text().splitlines():
        name = line.strip()
        if not name or name.startswith("#"):
            continue
        if Path(name).name != name or not name.endswith(".m4s"):
            raise ValueError("Expected a local CMAF media fragment")
        flags = sample_sync(folder / name)
        for sync in flags:
            run = run + 1 if sync else 0
            longest = max(longest, run)
            if run > 20:
                raise ValueError(f"Abnormal sync-frame run in {folder.name}/{name}")
        grid.append((folder / name, offset, len(flags)))
        offset += len(flags)
    if not grid:
        raise ValueError("No video segments")
    return grid, longest


def sample_centers(motion, detail, joins, analysis, rotation: int) -> list[float]:
    """Rotate priorities across rungs. Prefer textured dark frames over fades."""
    dark = []
    for item in analysis:
        if item.startswith("PREVIEW:"):
            _, _, at, sharpness, light, _ = item.split(":")
            if 0.035 <= float(light) <= 0.22 and float(sharpness) > 0.05:
                dark.append((float(sharpness), float(at)))
    groups = [motion, detail, [t for _, t in sorted(dark, reverse=True)[:12]], joins]
    shift = rotation % len(groups)
    groups = groups[shift:] + groups[:shift]
    return [group[i] for i in range(max(map(len, groups))) for group in groups if i < len(group)]


def verify_windows(
    source: Path, spec: VideoRenditionSpec, grid: list[tuple[Path, int, int]],
    fps: float, vfr: bool, centers: list[float], search_starts: list[float],
    ffmpeg: str, heartbeat, cancelled, *, worst_search: float | None = None,
    previous: tuple[float, ...] = (),
) -> list[dict]:
    # Read a few complete random-access fragments instead of asking the HLS
    # demuxer to seek through a long feature or decoding from the beginning.
    duration = sum(count for _, _, count in grid) / fps
    limit = 3 if spec.quality_target >= 94 else 2
    chosen: list[float] = []
    length = min(3.0, duration)
    candidates = [*centers, *(duration*f for f in (.53, .91, .17, .72, .33))]
    for excluded in (previous, ()):
        for t in candidates:
            if len(chosen) >= limit:
                break
            start = round(min(max(t - length / 2, 0), duration - length) * fps) / fps
            if all(start + length <= a or start >= a + 4
                   for a in [*search_starts, *chosen, *excluded]):
                chosen.append(start)
    # For very short inputs there can be no independent holdout.
    if not chosen:
        chosen.append(max(0, (duration - length)/2))
    results = []
    with tempfile.TemporaryDirectory(prefix="cinema-qc-") as tmp:
        clip = Path(tmp) / "sample.mp4"
        plan = [(start, length, "holdout") for start in chosen]
        if worst_search is not None:
            span = min(4.0, duration)
            plan.append((min(max(worst_search, 0), duration - span), span, "search_recheck"))
        for start, length, role in plan:
            if cancelled():
                raise RuntimeError("Quality verification cancelled")
            heartbeat()
            first = round(start * fps)
            start = first / fps
            pieces = [(path, frame) for path, frame, count in grid
                      if frame + count > first and frame < first + length * fps + 1]
            with clip.open("wb") as dest:
                for path in [grid[0][0].parent / "init.mp4", *(p for p, _ in pieces)]:
                    with path.open("rb") as src:
                        shutil.copyfileobj(src, dest, length=512 * 1024)
            score = run_vmaf(
                source, clip, ffmpeg_binary=ffmpeg, width=spec.width, height=spec.height,
                duration_seconds=length, fps=fps, ten_bit=spec.is_10bit,
                # Seek a fraction of a frame early to accommodate the
                # source timebase rounding an exact frame boundary down.
                reference_start=max(0., (first - 0.25) / fps),
                distorted_start=max(0., (first - pieces[0][1] - 0.25) / fps),
                reference_filter=video_filter(spec, snap_cfr_expr(str(fps), None)[0] if vfr else None),
            )
            if score.frames < max(1, int(fps * length) - 2):
                raise ValueError(f"Truncated packaged sample at {start:.3f}s")
            results.append({
                "role": role, "timestamp": round(start, 3), "frames": score.frames, "mean": score.score,
                "weakest_second": score.weakest_second, "uhd_mean": score.uhd_score,
                "uhd_weakest_second": score.uhd_weakest,
                "score": score.guarded_score,
                "independent": all(start + length <= a or start >= a + 4 for a in search_starts),
            })
    return results
