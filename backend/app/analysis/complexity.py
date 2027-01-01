from __future__ import annotations

import os
from collections import deque
import shutil
import subprocess
import threading
from dataclasses import dataclass, replace
from itertools import pairwise
from pathlib import Path
import time
from typing import Any, Callable

import cv2
import numpy as np

from app.analysis.scenes import SceneBoundary
from app.media.probe import probe_file
from app.media.videotoolbox import VT_INPUT, download_filter


@dataclass(frozen=True)
class SceneComplexity:
    ordinal: int
    start_seconds: float
    end_seconds: float
    motion_score: float
    detail_score: float
    cut_density: float
    combined_score: float
    peak_time: float | None = None
    peak_motion: float = 0.0
    detail_time: float | None = None
    peak_detail: float = 0.0
    previews: tuple[tuple[float, float, float], ...] = ()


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
    """Score detail and cut density from representative frames."""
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


class _SceneSamples:
    """Bounded detail samples and a rolling motion peak, even on very long shots."""

    def __init__(self, scene: SceneBoundary, count: int, fps: float):
        self.scene = scene
        self.ideals = _sample_times(scene, count)
        self.closest: dict[int, tuple[float, np.ndarray]] = {}
        self.previous: np.ndarray | None = None
        self.recent: deque[float] = deque(maxlen=max(1, round(2 * fps)))
        self.fps = fps
        self.total = 0.0
        self.count = 0
        self.peak = 0.0
        self.center = None
        self.detail_time: float | None = None
        self.peak_detail = 0.0
        self.previews: dict[int, tuple[float, float, float, float]] = {}

    def add(self, t: float, frame: np.ndarray) -> None:
        # Use the existing downscaled luma stream. A highly textured frame
        # may be entirely still and far from either end of a long shot.
        _, stddev = cv2.meanStdDev(cv2.Laplacian(frame, cv2.CV_32F))
        detail = float(stddev[0, 0]) ** 2
        if detail > self.peak_detail:
            self.peak_detail, self.detail_time = detail, t
        # Retain scalar scores only. Penalize fades and boundary frames.
        brightness = cv2.mean(frame)[0] / 255.0
        sharpness = detail / (detail + 250)
        distance = min(t - self.scene.start_seconds, self.scene.end_seconds - t)
        rank = (0.35 + 0.65 * sharpness) * min(1.0, 5 * min(brightness, 1 - brightness))
        rank *= 1 if distance >= 0.35 else 0.7
        bucket = int((t - self.scene.start_seconds) // 4)
        if bucket not in self.previews or rank > self.previews[bucket][0]:
            self.previews[bucket] = (rank, t, sharpness, brightness)
        for i, ideal in enumerate(self.ideals):
            if i not in self.closest or abs(t - ideal) < abs(self.closest[i][0] - ideal):
                self.closest[i] = (t, frame)
        if self.previous is not None:
            delta = min(1.0, cv2.mean(cv2.absdiff(frame, self.previous))[0] / 85.0)
            self.total += delta
            self.count += 1
            self.recent.append(delta)
            if len(self.recent) == self.recent.maxlen:
                motion = sum(self.recent) / len(self.recent)
                if motion > self.peak:
                    self.peak = motion
                    self.center = t - len(self.recent) / (2 * self.fps)
        self.previous = frame

    def finish(self) -> SceneComplexity:
        frames = dict(self.closest.values())
        score = replace(
            _finalize_scores(self.scene, list(frames.values())),
            detail_time=self.detail_time, peak_detail=self.peak_detail,
            previews=tuple((t, sharpness, level) for _, t, sharpness, level in self.previews.values()),
        )
        if not self.count:
            return score
        mean = self.total / self.count
        peak = max(self.peak, mean)
        motion = 0.6 * mean + 0.4 * peak
        return replace(
            score, motion_score=motion, peak_motion=peak,
            peak_time=self.center or (score.start_seconds + score.end_seconds) / 2,
            combined_score=0.50 * motion + 0.35 * score.detail_score + 0.15 * score.cut_density,
        )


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
    """Score adjacent frames on one sequential VideoToolbox decode."""
    if not use_hwaccel:
        raise RuntimeError("Complexity analysis requires VideoToolbox")
    fps = _decode_fps()
    video = probe_file(source).video
    native_w, native_h = video.width, video.height
    target_w = 640
    # Mirror ffmpeg's scale=640:-2 rounding so the filter output always
    # matches the rawvideo frame size we parse below: force exact dims.
    target_h = max(2, (round(native_h * target_w / native_w) // 2) * 2)
    if target_w >= native_w:
        target_w, target_h = native_w, native_h

    ordered = tuple(sorted(scenes, key=lambda scene: scene.start_seconds))
    frame_size = target_w * target_h
    cmd = [ffmpeg_binary, "-hide_banner", "-nostdin", *VT_INPUT]
    cmd += [
        "-i",
        str(source),
        "-vf",
        f"fps={fps:g},scale_vt={target_w}:{target_h},{download_filter(video.is_10bit)}",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "gray",
        "-",
    ]

    total_scenes = len(ordered)
    by_ordinal: dict[int, SceneComplexity] = {}
    samples = _SceneSamples(ordered[0], samples_per_scene, fps)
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
        nonlocal samples
        scored = samples.finish()
        by_ordinal[scene.ordinal] = scored
        _report(scored)
        if scene_idx + 1 < total_scenes:
            samples = _SceneSamples(ordered[scene_idx + 1], samples_per_scene, fps)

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
        # EOF and the post-loop wait is bounded too, so a failed decoder stops the job.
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
                                "Complexity VideoToolbox pass silent for "
                                f"{silence_limit:.0f}s — stopping analysis",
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
                if proc.wait(timeout=10) != 0:
                    raise RuntimeError("VideoToolbox complexity decode failed")
                break
            frame_clock["last"] = time.monotonic()
            frame_time = decoded / fps
            decoded += 1
            # Advance past scenes this frame has moved beyond, finalizing
            # each the moment the decode passes its end: per-scene memory
            # stays at a few seconds of 640px frames, never the whole film.
            while (
                scene_idx < total_scenes
                and frame_time >= ordered[scene_idx].end_seconds
            ):
                if heartbeat:
                    heartbeat()
                _finalize(ordered[scene_idx])
                scene_idx += 1
            if scene_idx >= total_scenes:
                break
            frame = np.frombuffer(raw, dtype=np.uint8).reshape((target_h, target_w))
            if frame_time >= ordered[scene_idx].start_seconds:
                samples.add(frame_time, frame)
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
            "(VideoToolbox)"
        )

    if decoded == 0:
        raise RuntimeError(
            "ffmpeg produced no frames (VideoToolbox)"
        )
    if completed < total_scenes:
        raise RuntimeError("ffmpeg pass ended before all scenes were scored")
    return tuple(by_ordinal[scene.ordinal] for scene in scenes)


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

    if trust_hw is False:
        raise RuntimeError("VideoToolbox decode probe failed")
    if on_log:
        on_log(f"Scoring motion via VideoToolbox at {_decode_fps():g} fps", "INFO")
    return _score_scenes_fast_single_pass(
        source, scenes, samples_per_scene, ffmpeg_binary or shutil.which("ffmpeg") or "ffmpeg",
        True, cancel, heartbeat, on_log, on_progress,
    )
