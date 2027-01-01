from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import subprocess
from functools import lru_cache
import time
from typing import Any

import cv2
from PIL import Image

from app.analysis.preview_geometry import measure_insets, preview_index
from app.analysis.thumbnails import ThumbnailChoice
from app.config import settings
from app.media.probe import probe_file
from app.media.videotoolbox import VT_INPUT, download_filter


def _format_vtt_time(seconds: float) -> str:
    total_ms = max(0, int(round(seconds * 1000)))
    hours = total_ms // 3600000
    minutes = (total_ms % 3600000) // 60000
    secs = (total_ms % 60000) // 1000
    ms = total_ms % 1000
    return f"{hours:02d}:{minutes:02d}:{secs:02d}.{ms:03d}"


def _frame_quality(image: Image.Image) -> float:
    """Quality score for one extracted thumbnail (higher is better).

    Rejects blank frames outright: near-black fades (mean < 12), blown-out
    white (mean > 243) and flat solid-color frames (std < 4) score -1.
    Everything else scores by Laplacian sharpness, so a blurry frame loses
    to a crisp nudge retry. Conservative by design: soft-but-legit content
    (animation, bokeh) still scores >= 0 and ships rather than retrying
    forever.
    """
    import numpy as np

    gray = np.asarray(image.convert("L"), dtype=np.float32)
    brightness = float(gray.mean())
    contrast = float(gray.std())
    if brightness < 12 or brightness > 243 or contrast < 4:
        return -1.0
    lap = cv2.Laplacian(gray, cv2.CV_32F)
    return float(lap.var())


# Nudge offsets (seconds) tried when a pick lands on a blank/blurry frame.
# Midpoints are advisory — a sharp frame 2-4s away beats a black frame
# on-time for scrub previews. Backward-first: a pick within 2s of EOF
# (e.g. the last scene midpoint) must retry inward, never outward past
# the container duration where no frame exists. Bounded: original + 4
# retries max, so bad frames cost at most 5 extracts and good frames
# (the vast majority) cost 1.
_NUDGE_OFFSETS = (0.0, -2.0, 2.0, -4.0, 4.0)

# Headroom kept from the probed container duration: timestamps at or
# past EOF have no decodable frame (ffmpeg exits non-zero, cv2 returns
# not-ok). Nudges landing in this zone are skipped without an extract.
_EOF_HEADROOM_SECONDS = 0.25


def _probe_duration_seconds(source: str) -> float | None:
    """Best-effort container duration for EOF-aware nudge clamping.

    Never raises: returns None when ffprobe is missing, slow, or the
    file is unreadable, in which case callers fall back to
    try-each-nudge resilience alone.
    """
    try:
        import subprocess

        try:
            from app.config import settings

            ffprobe = settings.ffprobe_binary
        except Exception:
            ffprobe = "ffprobe"
        res = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                source,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=15,
            text=True,
        )
        if res.returncode == 0 and res.stdout:
            duration = float(res.stdout.strip().split()[0])
            if duration > 0:
                return duration
    except Exception:
        pass
    return None


def _extract_frame(
    source: str,
    time_seconds: float,
    width: int,
    height: int,
    duration_seconds: float | None = None,
) -> Image.Image:
    """Best-of-N extract: keep the sharpest non-blank frame near the target.

    Never lets one bad nudge fail the extract: each attempt is isolated,
    out-of-range attempts (negative or past EOF) are skipped, and decode
    failures fall through to the next nudge. Raises only when every
    nudge fails (e.g. the source vanished mid-job); the atlas builder
    catches even that and uses the nearest decoded image so one bad timestamp
    can never fail a thousand-frame stage.
    """
    if time_seconds < 0:
        raise ValueError("thumbnail time must be non-negative")
    best: Image.Image | None = None
    best_score = float("-inf")
    seen: set[float] = set()
    last_error: Exception | None = None
    for offset in _NUDGE_OFFSETS:
        attempt = time_seconds + offset
        if attempt < 0 or attempt in seen:
            continue
        seen.add(attempt)
        if (
            duration_seconds is not None
            and duration_seconds > 0
            and attempt > duration_seconds - _EOF_HEADROOM_SECONDS
        ):
            continue
        try:
            image = _extract_frame_at(source, attempt, width, height)
        except Exception as exc:
            last_error = exc
            continue
        score = _frame_quality(image)
        if score > best_score:
            best, best_score = image, score
        if score >= 15.0:
            break
    if best is not None:
        return best
    # All nudges skipped (past-EOF clamp) or failed: retry once clamped
    # just inside EOF, where a decodable frame almost always exists.
    # This heals picks whose original timestamp itself sat past the
    # probed duration (scene rounding) without costing the common path.
    if duration_seconds is not None and duration_seconds > 1.0:
        clamped = max(0.0, duration_seconds - 0.5)
        if clamped not in seen:
            try:
                return _extract_frame_at(source, clamped, width, height)
            except Exception as exc:
                last_error = exc
    if last_error is not None:
        raise RuntimeError(
            f"unable to extract thumbnail at {time_seconds:.3f}s"
        ) from last_error
    raise RuntimeError(f"unable to extract thumbnail at {time_seconds:.3f}s")


@lru_cache(maxsize=8)
def _thumbnail_depth(source: str, mtime_ns: int) -> bool:
    return probe_file(Path(source)).video.is_10bit


def _extract_frame_at(source: str, time_seconds: float, width: int, height: int) -> Image.Image:
    """Seek and scale on VideoToolbox. Transfer only the thumbnail to Pillow."""
    depth = _thumbnail_depth(source, Path(source).stat().st_mtime_ns)
    cmd = [
        settings.ffmpeg_binary, "-v", "error", "-nostdin", *VT_INPUT,
        "-ss", f"{time_seconds:.3f}", "-i", source, "-map", "0:V:0", "-frames:v", "1",
        "-vf", f"scale_vt={width}:{height},{download_filter(depth)},format=rgb24",
        "-f", "rawvideo", "-",
    ]
    raw = subprocess.check_output(cmd, stderr=subprocess.PIPE, timeout=30)
    return Image.frombytes("RGB", (width, height), raw)


def build_thumbnail_atlas(
    source: Path,
    choices: tuple[ThumbnailChoice, ...],
    output_dir: Path,
    width: int = 480,
    height: int = 270,
    columns: int = 5,
    # 10 rows/sheet = 50 tiles ≈ 6.5MP per sheet. The old 20-row sheets were
    # ~13MP/1.2MB each: browsers had to fetch+decode the whole sheet to show
    # one CSS-cropped tile, so every sheet crossing janked mid-scrub.
    max_rows_per_sheet: int = 10,
    heartbeat: Callable[[], None] | None = None,
    on_log: Callable[[str, str], None] | None = None,
    on_progress: Callable[[float, dict[str, Any] | None], None] | None = None,
    duration_seconds: float | None = None,
) -> tuple[Path, Path]:
    if width <= 0 or height <= 0 or columns <= 0 or max_rows_per_sheet <= 0:
        raise ValueError("thumbnail dimensions, columns, and rows must be positive")
    output_dir.mkdir(parents=True, exist_ok=True)
    if not choices:
        atlas_path = output_dir / "thumb-atlas.webp"
        vtt_path = output_dir / "thumbs.vtt"
        atlas = Image.new("RGB", (width, height))
        atlas.save(atlas_path, "WEBP", quality=82)
        vtt_path.write_text("WEBVTT\n\n", encoding="utf-8")
        return atlas_path, vtt_path

    max_per_sheet = columns * max_rows_per_sheet
    total_sheets = max(1, (len(choices) + max_per_sheet - 1) // max_per_sheet)
    entries: list[str] = []
    measurements = []
    first_atlas_path = output_dir / ("thumb-atlas.webp" if total_sheets == 1 else "thumb-atlas-0.webp")
    vtt_path = output_dir / "thumbs.vtt"
    poster_path = output_dir / "poster.webp"

    # Reuse existing complete thumbnail atlas if already generated on disk
    if vtt_path.is_file() and vtt_path.stat().st_size > 0 and poster_path.is_file():
        sheet_files = [
            output_dir / ("thumb-atlas.webp" if total_sheets == 1 else f"thumb-atlas-{i}.webp")
            for i in range(total_sheets)
        ]
        saved = vtt_path.read_text(encoding="utf-8")
        if (saved.startswith(f"WEBVTT\n\nNOTE preview-grid={columns},{width},{height}\n")
                and saved.count("#xywh=") == len(choices)
                and all(f.is_file() and f.stat().st_size > 0 for f in sheet_files)):
            if on_log:
                on_log(f"Reusing verified thumbnail atlas on disk ({total_sheets} sheets, {len(choices)} thumbs)", "SUCCESS")
            if on_progress:
                on_progress(100.0, {"sheet": f"{total_sheets}/{total_sheets}", "frames": len(choices)})
            return first_atlas_path, vtt_path

    # Limit simultaneously open 4K decoder sessions on shared-memory Macs.
    workers = 2
    source_str = str(source)
    total_choices = len(choices)
    start_time = time.monotonic()
    last_progress_time = 0.0
    last_log_time = 0.0
    extracted = 0
    # EOF-aware nudges need the container duration. Prefer the caller's
    # memoized probe (zero extra ffprobe); fall back to one best-effort
    # probe here rather than failing past-EOF nudges blindly.
    resolved_duration = duration_seconds
    if resolved_duration is None:
        resolved_duration = _probe_duration_seconds(source_str)

    # Queue a single sprite sheet at a time. Futures retain their image
    # results, so a feature-length queue otherwise grows to hundreds of MB.
    poster_image: Image.Image | None = None
    poster_score = float("-inf")
    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="cinema-thumb") as pool:
        for sheet_idx in range(total_sheets):
            sheet_choices = choices[sheet_idx * max_per_sheet : (sheet_idx + 1) * max_per_sheet]
            images: dict[int, Image.Image] = {}
            future_to_idx = {
                pool.submit(
                    _extract_frame,
                    source_str,
                    choice.time_seconds,
                    width,
                    height,
                    resolved_duration,
                ): idx
                for idx, choice in enumerate(sheet_choices, start=sheet_idx * max_per_sheet)
            }
            for future in as_completed(future_to_idx):
                idx = future_to_idx.pop(future)
                try:
                    images[idx] = future.result()
                except Exception as exc:
                    if on_log:
                        on_log(f"Thumbnail {idx} unavailable after nearby seeks ({exc})", "WARNING")
                extracted += 1
                if heartbeat:
                    heartbeat()

                now = time.monotonic()
                elapsed = max(0.05, now - start_time)
                fps = extracted / elapsed
                rem_frames = total_choices - extracted
                stage_eta = max(0, int(rem_frames / max(0.01, fps)))
                pct = round((extracted / total_choices) * 100.0, 1)
                choice = choices[idx]
                mins = int(choice.time_seconds // 60)
                secs = int(choice.time_seconds % 60)
                hours = int(choice.time_seconds // 3600)
                time_str = f"{hours:02d}:{mins % 60:02d}:{secs:02d}"

                if on_progress and (now - last_progress_time >= 0.35 or extracted == 1 or extracted == total_choices):
                    last_progress_time = now
                    on_progress(
                        pct,
                        {
                            "frame": extracted,
                            "frames_total": total_choices,
                            "stage_percent": pct,
                            "fps": round(fps, 1),
                            "speed": f"{fps:.1f} fps",
                            "time": time_str,
                            "eta_seconds": stage_eta,
                            "step": f"Extracting frame {extracted}/{total_choices}",
                        },
                    )

                if on_log and (now - last_log_time >= 6.0 or extracted == 1 or extracted == total_choices):
                    last_log_time = now
                    on_log(
                        f"[THUMBNAILS] Extracted frame {extracted}/{total_choices} ({pct:.0f}%) | "
                        f"{fps:.1f} fps | ETA: {stage_eta}s",
                        "INFO",
                    )

            if not images:
                raise RuntimeError("Thumbnail extraction failed for a complete VideoToolbox sheet")
            # A damaged timestamp can share its nearest decoded neighbor.
            valid = tuple(images)
            for missing in set(range(sheet_idx * max_per_sheet, sheet_idx * max_per_sheet + len(sheet_choices))) - images.keys():
                nearest = min(valid, key=lambda k: (abs(choices[k].time_seconds - choices[missing].time_seconds), k))
                images[missing] = images[nearest]
            sheet_rows = max(1, (len(sheet_choices) + columns - 1) // columns)
            sheet_atlas = Image.new("RGB", (columns * width, sheet_rows * height))
            sheet_filename = "thumb-atlas.webp" if total_sheets == 1 else f"thumb-atlas-{sheet_idx}.webp"

            tiles: list[tuple[int, int, int, float]] = []
            for local_idx, choice in enumerate(sheet_choices):
                global_idx = sheet_idx * max_per_sheet + local_idx
                image = images[global_idx]
                measurements.append(measure_insets(image))
                x = (local_idx % columns) * width
                y = (local_idx // columns) * height
                sheet_atlas.paste(image, (x, y))
                tiles.append((global_idx, x, y, choice.time_seconds))

                measured = _frame_quality(image)
                if measured > poster_score:
                    poster_score = measured
                    poster_image = image.copy()

            sheet_path = output_dir / sheet_filename
            sheet_atlas.save(sheet_path, "WEBP", quality=82, method=4)
            sheet_atlas.close()
            # Version sprite URLs with the just-written mtime: sheets are
            # immutable-year cached, so a re-generated atlas must be a new
            # cache entry or scrub previews go stale.
            try:
                sheet_v = int(sheet_path.stat().st_mtime)
            except OSError:
                sheet_v = 0
            for global_idx, x, y, start_seconds in tiles:
                cue_start = ((choices[global_idx - 1].time_seconds + start_seconds) / 2
                             if global_idx else 0.0)
                start_str = _format_vtt_time(cue_start)
                next_time = ((choices[global_idx + 1].time_seconds + start_seconds) / 2
                             if global_idx + 1 < len(choices) else
                             resolved_duration if resolved_duration and resolved_duration > cue_start else start_seconds + 2.0)
                end_str = _format_vtt_time(next_time)
                entries.append(
                    f"{start_str} --> {end_str}\n"
                    f"{sheet_filename}?v={sheet_v}#xywh={x},{y},{width},{height}"
                )
            if heartbeat:
                heartbeat()
            pct = round((extracted / total_choices) * 100.0, 1)
            if on_progress:
                on_progress(pct, {
                    "sheet": f"{sheet_idx + 1}/{total_sheets}",
                    "frames": len(choices),
                    "step": f"Completed sheet {sheet_idx + 1}/{total_sheets}",
                })
            if on_log:
                on_log(
                    f"Generated thumbnail sprite sheet {sheet_idx + 1}/{total_sheets} ({pct:.0f}%)",
                    "INFO",
                )

    if poster_image is not None:
        poster_path = output_dir / "poster.webp"
        poster_image.save(poster_path, "WEBP", quality=85)

    vtt_path = output_dir / "thumbs.vtt"
    vtt_path.write_text(
        preview_index(entries, measurements, width, height, columns),
        encoding="utf-8",
    )
    return first_atlas_path, vtt_path
