from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import os
import time
from typing import Any

import cv2
from PIL import Image

from app.analysis.thumbnails import ThumbnailChoice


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
    catches even that and substitutes a placeholder so one bad timestamp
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


def _extract_frame_at(source: str, time_seconds: float, width: int, height: int) -> Image.Image:
    """Single extract at an exact timestamp (no quality judgment)."""
    # For unit tests or mocks that monkeypatch cv2.VideoCapture:
    if getattr(cv2.VideoCapture, "__module__", "") != "cv2":
        capture = cv2.VideoCapture(source)
        try:
            if not capture.isOpened():
                raise RuntimeError("unable to open source for thumbnail extraction")
            capture.set(cv2.CAP_PROP_POS_MSEC, time_seconds * 1000.0)
            ok, frame = capture.read()
        finally:
            capture.release()
        if not ok:
            raise RuntimeError(f"unable to extract thumbnail at {time_seconds:.3f}s")
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        return Image.fromarray(rgb).resize((width, height), Image.Resampling.LANCZOS)

    # Fast input seek via ffmpeg (seeks to nearest keyframe in container header in ~20ms):
    # -threads 2: each worker decodes with 2 threads instead of grabbing all
    # cores (4 workers x auto-threads thrashed on 8-core boxes). Paired with
    # 6 workers below this packs ~12 decode threads onto the machine instead
    # of 4 workers fighting over the same cores.
    # -skip_frame nokey: emit the seek keyframe itself instead of decoding
    # forward to the exact timestamp. Thumbnails need a representative
    # picture, not a frame-accurate one, and skipping the 4K forward-decode
    # chain is the single biggest speedup here (typically 5-10x per extract
    # on HEVC). Worst case the picture is up to one keyframe interval early.
    try:
        import io
        import subprocess
        cmd = [
            "ffmpeg",
            "-hide_banner",
            "-nostdin",
            "-threads",
            "2",
            "-ss",
            f"{time_seconds:.3f}",
            "-skip_frame",
            "nokey",
            "-i",
            source,
            "-frames:v",
            "1",
            "-vf",
            f"scale={width}:{height}:flags=fast_bilinear",
            "-f",
            "image2",
            "-c:v",
            "bmp",
            "-",
        ]
        res = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=15,
        )
        if res.returncode == 0 and res.stdout:
            return Image.open(io.BytesIO(res.stdout)).convert("RGB")
    except Exception:
        pass

    capture = cv2.VideoCapture(source)
    try:
        if not capture.isOpened():
            raise RuntimeError("unable to open source for thumbnail extraction")
        capture.set(cv2.CAP_PROP_POS_MSEC, time_seconds * 1000.0)
        ok, frame = capture.read()
    finally:
        capture.release()
    if not ok:
        raise RuntimeError(f"unable to extract thumbnail at {time_seconds:.3f}s")
    rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
    return Image.fromarray(rgb).resize((width, height), Image.Resampling.LANCZOS)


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
    first_atlas_path = output_dir / ("thumb-atlas.webp" if total_sheets == 1 else "thumb-atlas-0.webp")
    vtt_path = output_dir / "thumbs.vtt"
    poster_path = output_dir / "poster.webp"

    # Reuse existing complete thumbnail atlas if already generated on disk
    if vtt_path.is_file() and vtt_path.stat().st_size > 0 and poster_path.is_file():
        sheet_files = [
            output_dir / ("thumb-atlas.webp" if total_sheets == 1 else f"thumb-atlas-{i}.webp")
            for i in range(total_sheets)
        ]
        if all(f.is_file() and f.stat().st_size > 0 for f in sheet_files):
            if on_log:
                on_log(f"Reusing verified thumbnail atlas on disk ({total_sheets} sheets, {len(choices)} thumbs)", "SUCCESS")
            if on_progress:
                on_progress(100.0, {"sheet": f"{total_sheets}/{total_sheets}", "frames": len(choices)})
            return first_atlas_path, vtt_path

    # Phase 1 — extract every frame in parallel. Each worker owns a
    # private capture (seeks dominate); assembly stays ordered below.
    # 6 workers x 2 threads each: extraction is one-ffmpeg-per-photo, so
    # throughput scales with worker count until the CPUs saturate. The old
    # cap of 4 left cores idle on 8-core boxes; beyond 6 the decoders just
    # thrash each other (each 4K HEVC decode is already multithreaded).
    workers = max(2, min(6, (os.cpu_count() or 4)))
    source_str = str(source)
    total_choices = len(choices)
    images: dict[int, Image.Image] = {}
    start_time = time.monotonic()
    last_progress_time = 0.0
    last_log_time = 0.0
    extracted = 0
    fallbacks = 0
    # EOF-aware nudges need the container duration. Prefer the caller's
    # memoized probe (zero extra ffprobe); fall back to one best-effort
    # probe here rather than failing past-EOF nudges blindly.
    resolved_duration = duration_seconds
    if resolved_duration is None:
        resolved_duration = _probe_duration_seconds(source_str)

    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="cinema-thumb") as pool:
        future_to_idx = {
            pool.submit(
                _extract_frame,
                source_str,
                choice.time_seconds,
                width,
                height,
                resolved_duration,
            ): idx
            for idx, choice in enumerate(choices)
        }
        for future in as_completed(future_to_idx):
            idx = future_to_idx[future]
            try:
                images[idx] = future.result()
            except Exception as exc:  # one bad frame must never fail the stage
                fallbacks += 1
                images[idx] = Image.new("RGB", (width, height), (16, 16, 16))
                choice_time = choices[idx].time_seconds
                # Throttle per-frame warnings: a dead source would otherwise
                # emit thousands of log rows. First few at WARNING, rest at
                # DEBUG, plus a summary after the loop.
                if on_log and fallbacks <= 3:
                    on_log(
                        f"[THUMBNAILS] Thumbnail at {choice_time:.3f}s unavailable "
                        f"({exc}); using placeholder ({fallbacks} so far)",
                        "WARNING",
                    )
                elif on_log and fallbacks == 4:
                    on_log(
                        "[THUMBNAILS] Further thumbnail fallbacks will be counted silently",
                        "WARNING",
                    )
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

    if fallbacks and on_log:
        on_log(
            f"[THUMBNAILS] {fallbacks}/{total_choices} thumbnails used placeholders "
            f"(undecodable timestamps skipped, atlas stays complete)",
            "WARNING",
        )

    # Phase 2 — assemble sheets in choice order (pixel-identical layout).
    # Poster = sharpest non-blank extracted frame by measured quality (the
    # extraction gate already scored every image; reusing it here beats the
    # old fixed 25%-index pick landing on a fade). Strict > keeps the
    # earliest frame on ties, so output stays deterministic.
    poster_image: Image.Image | None = None
    poster_score = float("-inf")

    for sheet_idx in range(total_sheets):
        sheet_choices = choices[sheet_idx * max_per_sheet : (sheet_idx + 1) * max_per_sheet]
        sheet_rows = max(1, (len(sheet_choices) + columns - 1) // columns)
        sheet_atlas = Image.new("RGB", (columns * width, sheet_rows * height))
        sheet_filename = "thumb-atlas.webp" if total_sheets == 1 else f"thumb-atlas-{sheet_idx}.webp"

        tiles: list[tuple[int, int, int, int]] = []
        for local_idx, choice in enumerate(sheet_choices):
            global_idx = sheet_idx * max_per_sheet + local_idx
            image = images[global_idx]
            x = (local_idx % columns) * width
            y = (local_idx // columns) * height
            sheet_atlas.paste(image, (x, y))
            tiles.append((global_idx, x, y, choice.time_seconds))

            measured = _frame_quality(image)
            if measured > poster_score:
                poster_score = measured
                poster_image = image.copy()

        sheet_path = output_dir / sheet_filename
        sheet_atlas.save(sheet_path, "WEBP", quality=82, method=6)
        # Version sprite URLs with the just-written mtime: sheets are
        # immutable-year cached, so a re-generated atlas must be a new
        # cache entry or scrub previews go stale.
        try:
            sheet_v = int(sheet_path.stat().st_mtime)
        except OSError:
            sheet_v = 0
        for global_idx, x, y, start_seconds in tiles:
            start_str = _format_vtt_time(start_seconds)
            next_time = (
                choices[global_idx + 1].time_seconds
                if global_idx + 1 < len(choices)
                else start_seconds + 2.0
            )
            end_str = _format_vtt_time(next_time)
            entries.append(
                f"{start_str} --> {end_str}\n"
                f"{sheet_filename}?v={sheet_v}#xywh={x},{y},{width},{height}"
            )
        if heartbeat:
            heartbeat()
        pct = round(((sheet_idx + 1) / total_sheets) * 100.0, 1)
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
        "WEBVTT\n\n" + "\n\n".join(entries) + "\n",
        encoding="utf-8",
    )
    return first_atlas_path, vtt_path
