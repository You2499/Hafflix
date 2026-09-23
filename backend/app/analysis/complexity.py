from __future__ import annotations

import os
import queue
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


def score_scenes(
    source: Path,
    scenes: tuple[SceneBoundary, ...],
    samples_per_scene: int = 2,
    cancel: Callable[[], bool] | None = None,
    heartbeat: Callable[[], None] | None = None,
    on_log: Callable[[str, str], None] | None = None,
    on_progress: Callable[[float, dict[str, Any] | None], None] | None = None,
) -> tuple[SceneComplexity, ...]:
    if samples_per_scene < 1:
        raise ValueError("samples_per_scene must be positive")
    if not scenes:
        return ()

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
                        "step": f"Scoring scene {completed}/{total_scenes} · Motion: {scored.motion_score:.2f} · Detail: {scored.detail_score:.2f}",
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
