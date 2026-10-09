from __future__ import annotations

import os
import queue
import shutil
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path
import time
from typing import Any, Callable

import cv2
import numpy as np

from app.analysis.scenes import SceneBoundary


@dataclass(frozen=True)
class SceneComplexity:
    ordinal: int
    start_seconds: float
    end_seconds: float
    motion_score: float
    detail_score: float
    cut_density: float
    combined_score: float


def _sample_times(scene: SceneBoundary, samples: int) -> list[float]:
    if samples < 1:
        raise ValueError("samples must be positive")
    if scene.end_seconds <= scene.start_seconds:
        raise ValueError("scene end must be after scene start")
    if samples == 1:
        return [scene.start_seconds]
    step = (scene.end_seconds - scene.start_seconds) / (samples - 1)
    return [scene.start_seconds + step * index for index in range(samples)]


def _normalized_detail(frames: list[np.ndarray]) -> float:
    laplacian_variances = [cv2.Laplacian(frame, cv2.CV_64F).var() for frame in frames]
    return float(np.clip(np.mean(laplacian_variances) / 1500.0, 0.0, 1.0))


def _normalized_motion(frames: list[np.ndarray]) -> float:
    if len(frames) < 2:
        return 0.0
    differences = [
        np.mean(cv2.absdiff(first, second)) / 255.0
        for first, second in pairwise(frames)
    ]
    return float(np.clip(np.mean(differences) * 3.0, 0.0, 1.0))


def _finalize_scores(
    scene: SceneBoundary, frames: list[np.ndarray]
) -> SceneComplexity:
    """Shared scoring formula for both the fast and legacy paths."""
    if not frames:
        return SceneComplexity(
            ordinal=scene.ordinal,
            start_seconds=scene.start_seconds,
            end_seconds=scene.end_seconds,
            motion_score=0.0,
            detail_score=0.0,
            cut_density=0.0,
            combined_score=0.0,
        )
    detail_score = _normalized_detail(frames)
    motion_score = _normalized_motion(frames)
    duration = scene.end_seconds - scene.start_seconds
    cut_density = float(np.clip(1.0 / max(duration, 0.25), 0.0, 1.0))
    combined_score = float(
        np.clip(
            0.50 * motion_score + 0.35 * detail_score + 0.15 * cut_density,
            0.0,
            1.0,
        )
    )
    return SceneComplexity(
        ordinal=scene.ordinal,
        start_seconds=scene.start_seconds,
        end_seconds=scene.end_seconds,
        motion_score=motion_score,
        detail_score=detail_score,
        cut_density=cut_density,
        combined_score=combined_score,
    )


def _score_single_scene(
    capture: cv2.VideoCapture, scene: SceneBoundary, samples_per_scene: int
) -> SceneComplexity:
    """Pure compute on a caller-owned capture — safe on worker threads."""
    frames: list[np.ndarray] = []
    for time_seconds in _sample_times(scene, samples_per_scene):
        capture.set(cv2.CAP_PROP_POS_MSEC, time_seconds * 1000.0)
        ok, frame = capture.read()
        if ok:
            h, w = frame.shape[:2]
            if w > 640:
                frame = cv2.resize(
                    frame, (640, int(h * 640 / w)), interpolation=cv2.INTER_AREA
                )
            frames.append(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY))

    return _finalize_scores(scene, frames)


def _decode_fps() -> float:
    """Dense sampling rate for the single-pass fast path.

    2 fps is the sweet spot: an average ~6s scene yields ~12 candidate
    frames to pick the 2 nearest samples from (nearest-neighbour error
    <= 0.25s — irrelevant for a content-ranking signal), while a 110-minute
    feature decodes to ~13k tiny 640px frames. Override with
    ``CINEMA_COMPLEXITY_FPS`` if a title ever needs denser sampling.
    """
    try:
        fps = float(os.getenv("CINEMA_COMPLEXITY_FPS", "2.0"))
    except ValueError:
        return 2.0
    return min(5.0, max(1.0, fps))


def _source_dimensions(source: Path) -> tuple[int, int]:
    """Native (w, h) without decoding a frame — property reads only."""
    capture = cv2.VideoCapture(str(source))
    try:
        if not capture.isOpened():
            raise RuntimeError("unable to open source for complexity analysis")
        width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
    finally:
        capture.release()
    if width <= 0 or height <= 0:
        raise RuntimeError("unable to determine source dimensions")
    return width, height


def _read_exact(stream: Any, size: int) -> bytes | None:
    """Read exactly ``size`` bytes from a pipe; None on EOF (no partial)."""
    chunks: list[bytes] = []
    remaining = size
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            if not chunks:
                return None
            return None
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def _score_scenes_fast_single_pass(
    source: Path,
    scenes: tuple[SceneBoundary, ...],
    samples_per_scene: int,
    ffmpeg_binary: str,
    use_hwaccel: bool,
    cancel: Callable[[], bool] | None,
    heartbeat: Callable[[], None] | None,
    on_log: Callable[[str, str], None] | None,
    on_progress: Callable[[float, dict[str, Any] | None], None] | None,
) -> tuple[SceneComplexity, ...]:
    """Score every scene from ONE sequential hardware decode — no seeks.

    The legacy path issued ~2 timestamp seeks per scene against full-res
    4K HEVC in software: on long GOPs each seek decodes hundreds of
    throwaway frames, so cost grows as O(scenes x GOP length) and a
    1,025-scene fast-cut action title takes ~8 hours at 0.1 scenes/sec.

    This path instead runs a single ``-hwaccel videotoolbox`` ffmpeg decode
    at ``fps=2,scale=640px`` straight to gray rawvideo and picks, per scene,
    the decoded frames nearest to that scene's ideal sample times. Seeking
    (and its GOP penalty) disappears entirely; short scenes whose ideals
    collapse onto one decoded frame naturally score a single sample
    (motion 0) instead of paying for a second seek. A 110-minute 4K feature
    decodes in ~7 minutes — roughly a 60x speedup.
    """
    fps = _decode_fps()
    native_w, native_h = _source_dimensions(source)
    target_w = 640
    # Mirror ffmpeg's scale=640:-2 rounding so the filter output always
    # matches the rawvideo frame size we parse below: force exact dims.
    target_h = max(2, (round(native_h * target_w / native_w) // 2) * 2)
    if target_w >= native_w:
        target_w, target_h = native_w, native_h

    ordered = tuple(sorted(scenes, key=lambda scene: scene.start_seconds))
    ideals: dict[int, list[float]] = {
        scene.ordinal: _sample_times(scene, samples_per_scene) for scene in ordered
    }
    frame_size = target_w * target_h
    tolerance = 0.5 / fps

    cmd = [ffmpeg_binary, "-hide_banner", "-nostdin"]
    if use_hwaccel:
        cmd += ["-hwaccel", "videotoolbox"]
    cmd += [
        "-i",
        str(source),
        "-vf",
        f"fps={fps:g},scale={target_w}:{target_h}",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "gray",
        "-",
    ]

    total_scenes = len(ordered)
    by_ordinal: dict[int, SceneComplexity] = {}
    buckets: dict[int, list[tuple[float, np.ndarray]]] = {}
    start_time = time.monotonic()
    last_progress_time = 0.0
    last_log_time = 0.0
    completed = 0
    decoded = 0

    def _report(scored: SceneComplexity) -> None:
        nonlocal completed, last_progress_time, last_log_time
        completed += 1
        now = time.monotonic()
        elapsed = max(0.05, now - start_time)
        scenes_per_sec = completed / elapsed
        rem_scenes = total_scenes - completed
        stage_eta = max(0, int(rem_scenes / max(0.01, scenes_per_sec)))
        pct = round((completed / total_scenes) * 100.0, 1)

        mins = int(scored.start_seconds // 60)
        secs = int(scored.start_seconds % 60)
        hours = int(scored.start_seconds // 3600)
        time_str = f"{hours:02d}:{mins % 60:02d}:{secs:02d}"

        if on_progress and (
            now - last_progress_time >= 0.35
            or completed == 1
            or completed == total_scenes
        ):
            last_progress_time = now
            on_progress(
                pct,
                {
                    "scene": f"{completed}/{total_scenes}",
                    "scene_index": completed,
                    "scene_total": total_scenes,
                    "stage_percent": pct,
                    "fps": round(scenes_per_sec * samples_per_scene, 1),
                    "speed": f"{scenes_per_sec:.1f} sc/s",
                    "time": time_str,
                    "eta_seconds": stage_eta,
                    "motion_score": round(scored.motion_score, 2),
                    "detail_score": round(scored.detail_score, 2),
                    "combined_score": round(scored.combined_score, 2),
                    "step": (
                        f"Scoring scene {completed}/{total_scenes} · "
                        f"Motion: {scored.motion_score:.2f} · "
                        f"Detail: {scored.detail_score:.2f}"
                    ),
                },
            )

        if on_log and (
            now - last_log_time >= 6.0 or completed == 1 or completed == total_scenes
        ):
            last_log_time = now
            on_log(
                f"Analyzed complexity: {completed}/{total_scenes} scenes "
                f"({pct:.0f}%) | Speed: {scenes_per_sec:.1f} sc/s | "
                f"ETA: {stage_eta}s | Motion: {scored.motion_score:.2f}",
                "INFO",
            )

    def _finalize(scene: SceneBoundary) -> None:
        candidates = buckets.pop(scene.ordinal, [])
        if not candidates:
            scored = _finalize_scores(scene, [])
            by_ordinal[scene.ordinal] = scored
            _report(scored)
            return
        picked: list[np.ndarray] = []
        picked_ids: set[int] = set()
        for ideal in ideals[scene.ordinal]:
            best = min(
                range(len(candidates)), key=lambda i: abs(candidates[i][0] - ideal)
            )
            if best not in picked_ids:
                picked_ids.add(best)
                picked.append(candidates[best][1])
        scored = _finalize_scores(scene, picked)
        by_ordinal[scene.ordinal] = scored
        _report(scored)

    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        bufsize=frame_size * 8,
    )
    try:
        assert proc.stdout is not None
        scene_idx = 0
        # Silence watchdog (thread): a hung HW decode emits zero frames with
        # zero errors (proven on 10-bit HEVC + videotoolbox — including hangs
        # AT EOF after delivering every frame, which wedges proc.wait()
        # below). 90s without a frame kills the child: _read_exact then hits
        # EOF and the post-loop wait is bounded too, so every hang degrades
        # into the software/legacy fallback with logs instead of silence.
        # Matches scenes.py STALL_TIMEOUT_S.
        frame_clock = {"last": time.monotonic()}
        silence_limit = 90.0
        stop_watch = threading.Event()
        timed_out = threading.Event()

        def _watch_silence() -> None:
            while not stop_watch.wait(timeout=5.0):
                try:
                    if proc.poll() is not None:
                        return
                except Exception:
                    return
                if time.monotonic() - frame_clock["last"] > silence_limit:
                    timed_out.set()
                    if on_log:
                        try:
                            on_log(
                                f"Complexity {'HW' if use_hwaccel else 'SW'} pass silent for "
                                f"{silence_limit:.0f}s — killing it and falling back…",
                                "WARNING",
                            )
                        except Exception:
                            pass
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    return

        _watch_thread = threading.Thread(target=_watch_silence, daemon=True)
        _watch_thread.start()
        while True:
            if cancel and cancel():
                proc.kill()
                proc.wait()
                raise InterruptedError("Complexity analysis cancelled by user")
            raw = _read_exact(proc.stdout, frame_size)
            if raw is None:
                break
            frame_clock["last"] = time.monotonic()
            frame_time = decoded / fps
            decoded += 1
            # Advance past scenes this frame has moved beyond, finalizing
            # each the moment the decode passes its end: per-scene memory
            # stays at a few seconds of 640px frames, never the whole film.
            while (
                scene_idx < total_scenes
                and frame_time > ordered[scene_idx].end_seconds + tolerance
            ):
                if heartbeat:
                    heartbeat()
                _finalize(ordered[scene_idx])
                scene_idx += 1
            if scene_idx >= total_scenes:
                break
            frame = np.frombuffer(raw, dtype=np.uint8).reshape((target_h, target_w))
            buckets.setdefault(ordered[scene_idx].ordinal, []).append(
                (frame_time, frame)
            )
            if decoded % 30 == 0:
                if heartbeat:
                    heartbeat()
                if cancel and cancel():
                    proc.kill()
                    proc.wait()
                    raise InterruptedError("Complexity analysis cancelled by user")

        stop_watch.set()
        if proc.poll() is None:
            try:
                if proc.stdout:
                    proc.stdout.close()
            except Exception:
                pass
            try:
                proc.terminate()
                proc.wait(timeout=2.0)
            except Exception:
                proc.kill()
                proc.wait()
        else:
            proc.wait()

        while scene_idx < total_scenes:
            _finalize(ordered[scene_idx])
            scene_idx += 1
    finally:
        stop_watch.set()
        if proc.poll() is None:
            try:
                if proc.stdout:
                    proc.stdout.close()
            except Exception:
                pass
            try:
                proc.terminate()
                proc.wait(timeout=2.0)
            except Exception:
                proc.kill()
                proc.wait()

    if timed_out.is_set():
        raise RuntimeError(
            f"ffmpeg produced no frames for {silence_limit:.0f}s "
            f"({'hwaccel' if use_hwaccel else 'software'} pass)"
        )

    if decoded == 0:
        raise RuntimeError(
            f"ffmpeg produced no frames ({'hwaccel' if use_hwaccel else 'software'} pass)"
        )
    if completed < total_scenes:
        raise RuntimeError("ffmpeg pass ended before all scenes were scored")
    return tuple(by_ordinal[scene.ordinal] for scene in scenes)


def _score_scenes_fast(
    source: Path,
    scenes: tuple[SceneBoundary, ...],
    samples_per_scene: int,
    ffmpeg_binary: str | None,
    cancel: Callable[[], bool] | None,
    heartbeat: Callable[[], None] | None,
    on_log: Callable[[str, str], None] | None,
    on_progress: Callable[[float, dict[str, Any] | None], None] | None,
    trust_hw: bool | None = None,
) -> tuple[SceneComplexity, ...]:
    """Hardware pass first, software single-pass fallback, else raise.

    trust_hw=False (HW smoke already failed for this file) skips the HW
    attempt outright — same verdict scenes.py reached seconds earlier.
    None keeps legacy order. Explicit True/False honors tests/ops.
    """
    binary = ffmpeg_binary or shutil.which("ffmpeg") or "ffmpeg"
    attempts: list[bool] = []
    hw_allowed = trust_hw is not False and os.getenv("CINEMA_COMPLEXITY_NO_HW", "").strip().lower() not in (
        "1",
        "true",
        "yes",
    )
    if hw_allowed:
        attempts.append(True)
    elif on_log and trust_hw is False:
        try:
            on_log("Complexity: HW already failed smoke — software pass only.", "INFO")
        except Exception:
            pass
    attempts.append(False)
    last_error: Exception | None = None
    for use_hw in attempts:
        try:
            if on_log:
                mode = "hardware-accelerated" if use_hw else "software"
                on_log(
                    f"Fast complexity: single {mode} pass at "
                    f"{_decode_fps():g} fps / 640px — no per-scene seeks",
                    "INFO",
                )
            return _score_scenes_fast_single_pass(
                source,
                scenes,
                samples_per_scene,
                binary,
                use_hw,
                cancel,
                heartbeat,
                on_log,
                on_progress,
            )
        except InterruptedError:
            raise
        except Exception as exc:  # SW retry, then legacy
            last_error = exc
            if on_log:
                on_log(
                    f"Fast complexity {('HW' if use_hw else 'SW')} pass failed "
                    f"({exc}); {'retrying in software' if use_hw else 'falling back to legacy seeks'}",
                    "WARNING",
                )
            continue
    assert last_error is not None
    raise last_error


def _score_scenes_opencv(
    source: Path,
    scenes: tuple[SceneBoundary, ...],
    samples_per_scene: int,
    cancel: Callable[[], bool] | None,
    heartbeat: Callable[[], None] | None,
    on_log: Callable[[str, str], None] | None,
    on_progress: Callable[[float, dict[str, Any] | None], None] | None,
) -> tuple[SceneComplexity, ...]:
    """Legacy path: parallel chunked OpenCV timestamp seeks (full-res SW).

    Kept as the last-resort fallback when ffmpeg is unavailable — same
    math, same callbacks, just O(scenes x GOP length) cost on 4K HEVC.
    """
    # Parallelize across scenes in contiguous chunks: each worker opens ONE
    # warm capture and reuses it for its whole chunk (a fresh open + cold
    # seek per scene on 4K HEVC costs more than the scoring itself).
    # All session callbacks stay on this thread.
    workers = max(2, min(4, (os.cpu_count() or 4) // 2))
    source_str = str(source)
    chunks = [scenes[i::workers] for i in range(workers)]
    chunks = [chunk for chunk in chunks if chunk]

    def _score_chunk(
        chunk: tuple[SceneBoundary, ...],
        out: "queue.Queue[tuple[int, SceneComplexity | BaseException]]",
        stop: threading.Event,
    ) -> None:
        capture = cv2.VideoCapture(source_str)
        try:
            if not capture.isOpened():
                out.put((-1, RuntimeError("unable to open source for complexity analysis")))
                return
            for scene in chunk:
                if stop.is_set():
                    return
                try:
                    out.put((scene.ordinal, _score_single_scene(capture, scene, samples_per_scene)))
                except Exception as exc:  # noqa: BLE001 — forwarded to the main thread
                    out.put((scene.ordinal, exc))
                    return
        finally:
            capture.release()

    by_ordinal: dict[int, SceneComplexity] = {}
    scene_by_ordinal = {scene.ordinal: scene for scene in scenes}
    total_scenes = len(scenes)
    start_time = time.monotonic()
    last_progress_time = 0.0
    last_log_time = 0.0
    completed = 0
    stop_event = threading.Event()
    results: "queue.Queue[tuple[int, SceneComplexity | BaseException]]" = queue.Queue()

    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="cinema-score") as pool:
        for chunk in chunks:
            pool.submit(_score_chunk, chunk, results, stop_event)
        while completed < total_scenes:
            if cancel and cancel():
                stop_event.set()
                raise InterruptedError("Complexity analysis cancelled by user")
            if heartbeat:
                heartbeat()
            try:
                ordinal, payload = results.get(timeout=5.0)
            except queue.Empty:
                continue
            if isinstance(payload, BaseException):
                stop_event.set()
                raise payload
            scene = scene_by_ordinal[ordinal]
            by_ordinal[ordinal] = payload
            completed += 1
            scored = payload

            now = time.monotonic()
            elapsed = max(0.05, now - start_time)
            scenes_per_sec = completed / elapsed
            fps = scenes_per_sec * samples_per_scene
            rem_scenes = total_scenes - completed
            stage_eta = max(0, int(rem_scenes / max(0.01, scenes_per_sec)))
            pct = round((completed / total_scenes) * 100.0, 1)

            mins = int(scene.start_seconds // 60)
            secs = int(scene.start_seconds % 60)
            hours = int(scene.start_seconds // 3600)
            time_str = f"{hours:02d}:{mins % 60:02d}:{secs:02d}"

            if on_progress and (now - last_progress_time >= 0.35 or completed == 1 or completed == total_scenes):
                last_progress_time = now
                on_progress(
                    pct,
                    {
                        "scene": f"{completed}/{total_scenes}",
                        "scene_index": completed,
                        "scene_total": total_scenes,
                        "stage_percent": pct,
                        "fps": round(fps, 1),
                        "speed": f"{scenes_per_sec:.1f} sc/s",
                        "time": time_str,
                        "eta_seconds": stage_eta,
                        "motion_score": round(scored.motion_score, 2),
                        "detail_score": round(scored.detail_score, 2),
                        "combined_score": round(scored.combined_score, 2),
                    "step": (
                        f"Scoring scene {completed}/{total_scenes} · "
                        f"Motion: {scored.motion_score:.2f} · "
                        f"Detail: {scored.detail_score:.2f}"
                    ),
                    },
                )

            if on_log and (now - last_log_time >= 6.0 or completed == 1 or completed == total_scenes):
                last_log_time = now
                on_log(
                    f"Analyzed complexity: {completed}/{total_scenes} scenes ({pct:.0f}%) | "
                    f"Speed: {scenes_per_sec:.1f} sc/s | {fps:.1f} fps | ETA: {stage_eta}s | Motion: {scored.motion_score:.2f}",
                    "INFO",
                )

    ordered = tuple(by_ordinal[scene.ordinal] for scene in scenes)
    return ordered


def score_scenes(
    source: Path,
    scenes: tuple[SceneBoundary, ...],
    samples_per_scene: int = 2,
    cancel: Callable[[], bool] | None = None,
    heartbeat: Callable[[], None] | None = None,
    on_log: Callable[[str, str], None] | None = None,
    on_progress: Callable[[float, dict[str, Any] | None], None] | None = None,
    ffmpeg_binary: str | None = None,
    trust_hw: bool | None = None,
) -> tuple[SceneComplexity, ...]:
    if samples_per_scene < 1:
        raise ValueError("samples_per_scene must be positive")
    if not scenes:
        return ()

    # Same ~5s HW smoke scenes.py runs: a fail skips the HW attempt below
    # instead of paying another silent hang. Cheap, bounded, never raises.
    verdict = trust_hw
    if verdict is None:
        try:
            from app.analysis.scenes import probe_hw_decode

            verdict = probe_hw_decode(
                source,
                ffmpeg_binary or shutil.which("ffmpeg") or "ffmpeg",
                on_log=on_log,
            )
        except Exception:
            verdict = None

    force_legacy = os.getenv("CINEMA_COMPLEXITY_LEGACY", "").strip().lower() in (
        "1",
        "true",
        "yes",
    )
    if not force_legacy:
        try:
            return _score_scenes_fast(
                source,
                scenes,
                samples_per_scene,
                ffmpeg_binary,
                cancel,
                heartbeat,
                on_log,
                on_progress,
                verdict,
            )
        except InterruptedError:
            raise
        except Exception as exc:  # legacy fallback, never fail the stage here
            if on_log:
                on_log(
                    f"Fast complexity unavailable ({exc}); falling back to legacy seeks",
                    "WARNING",
                )
    return _score_scenes_opencv(
        source, scenes, samples_per_scene, cancel, heartbeat, on_log, on_progress
    )
