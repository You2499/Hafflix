from __future__ import annotations

import os
import re
import shutil
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from scenedetect import SceneManager, open_video
from scenedetect.detectors import ContentDetector


@dataclass(frozen=True)
class SceneBoundary:
    ordinal: int
    start_seconds: float
    end_seconds: float


class SceneAnalysisError(RuntimeError):
    pass


def _ffmpeg_detect_scenes(
    source: Path,
    duration: float,
    threshold: float,
    min_scene_len_seconds: float,
    ffmpeg_binary: str,
    cancel: Callable[[], bool] | None = None,
    heartbeat: Callable[[], None] | None = None,
    on_log: Callable[[str, str], None] | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> tuple[SceneBoundary, ...] | None:
    """Fast hardware-accelerated scene cut detection using FFmpeg with live progress streaming."""
    scene_threshold = max(0.15, min(0.60, threshold / 100.0))

    # Hardware decode first, fallback to software decode if needed
    for hwaccel_flag in (["-hwaccel", "videotoolbox"], []):
        cmd = [
            ffmpeg_binary,
            "-hide_banner",
            *hwaccel_flag,
            "-i",
            str(source),
        ]
        if duration > 0:
            cmd.extend(["-t", f"{duration:.3f}"])
        cmd.extend([
            "-filter:v",
            f"fps=12,scale=320:-2,select=gt(scene\\,{scene_threshold:.2f}),showinfo",
            "-f",
            "null",
            "-",
        ])

        try:
            proc = subprocess.Popen(
                cmd,
                stderr=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                text=True,
                bufsize=1,
            )
        except Exception:
            continue

        cuts: list[float] = []
        pts_pattern = re.compile(r"pts_time:([\d\.]+)")
        prog_pattern = re.compile(r"(?:fps=\s*([\d\.]+)\s+)?.*time=([\d:\.]+).*speed=\s*([\d\.]+x)")
        last_prog_report = 0.0
        # Watchdog: a hung decode (proven on 10-bit HEVC + videotoolbox)
        # burns CPU with zero stderr output. No output for 90s = dead:
        # kill it and try the next decode path instead of wedging forever
        # (which froze TUI + admin at 18% with an expired lease).
        last_output_at = time.monotonic()
        STALL_TIMEOUT_S = 90.0

        def _parse_time(t_str: str) -> float:
            try:
                parts = t_str.split(":")
                if len(parts) == 3:
                    return float(parts[0]) * 3600 + float(parts[1]) * 60 + float(parts[2])
                elif len(parts) == 2:
                    return float(parts[0]) * 60 + float(parts[1])
                return float(parts[0])
            except Exception:
                return 0.0

        try:
            assert proc.stderr is not None
            stalled = False
            # Watchdog thread: `for line in proc.stderr` blocks forever on a
            # hung decode. Kill the child after 90s of silence so we fall
            # through to the next decode path instead of wedging the worker
            # (frozen UIs + expired lease).
            import threading as _th

            stop_watch = _th.Event()

            def _watchdog() -> None:
                while not stop_watch.wait(timeout=5.0):
                    try:
                        if proc.poll() is not None:
                            return
                    except Exception:
                        return
                    if time.monotonic() - last_output_at > STALL_TIMEOUT_S:
                        try:
                            proc.kill()
                        except Exception:
                            pass
                        return

            _watch_thread = _th.Thread(target=_watchdog, daemon=True)
            _watch_thread.start()
            try:
                for line in proc.stderr:
                    if cancel and cancel():
                        proc.kill()
                        proc.wait()
                        raise InterruptedError("Scene detection cancelled by user")
                    last_output_at = time.monotonic()
                    if "pts_time:" in line:
                        m = pts_pattern.search(line)
                        if m:
                            t = float(m.group(1))
                            if 0.0 < t < duration:
                                if not cuts or (t - cuts[-1]) >= min_scene_len_seconds:
                                    cuts.append(t)
                                    if on_log:
                                        on_log(
                                            f"Scene cut detected at {t:.2f}s (scene {len(cuts)})",
                                            "INFO",
                                        )
                    elif "speed=" in line:
                        if heartbeat:
                            try:
                                heartbeat()
                            except Exception:
                                pass
                        now = time.monotonic()
                        if on_progress and (now - last_prog_report >= 2.5):
                            last_prog_report = now
                            m = prog_pattern.search(line)
                            if m:
                                fps_val = float(m.group(1)) if m.group(1) else None
                                time_val = m.group(2)
                                speed_val = m.group(3)
                                cur_sec = _parse_time(time_val)
                                pct = round((cur_sec / duration) * 100.0, 1) if duration > 0 else 0.0
                                payload: dict[str, Any] = {
                                    "time": time_val,
                                    "speed": speed_val,
                                    "stage": "SCENES",
                                    "percent": min(100.0, max(0.0, pct)),
                                }
                                if fps_val is not None:
                                    payload["fps"] = fps_val
                                on_progress(payload)
            finally:
                stop_watch.set()

            proc.wait()
            if proc.returncode == 0:
                if not cuts:
                    return (SceneBoundary(1, 0.0, duration),)

                boundaries: list[SceneBoundary] = []
                prev = 0.0
                for ordinal, cut in enumerate(cuts, start=1):
                    boundaries.append(SceneBoundary(ordinal, prev, cut))
                    prev = cut
                boundaries.append(SceneBoundary(len(boundaries) + 1, prev, duration))
                return tuple(boundaries)
        except InterruptedError:
            raise
        except Exception:
            proc.kill()
            proc.wait()

    return None


def detect_scenes(
    source: Path,
    threshold: float = 27.0,
    min_scene_len_frames: int = 12,
    duration_seconds: float | None = None,
    ffmpeg_binary: str | None = None,
    cancel: Callable[[], bool] | None = None,
    heartbeat: Callable[[], None] | None = None,
    on_log: Callable[[str, str], None] | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> tuple[SceneBoundary, ...]:
    if not source.is_file():
        raise SceneAnalysisError("source file is missing")
    if threshold <= 0:
        raise ValueError("scene threshold must be positive")
    if min_scene_len_frames < 1:
        raise ValueError("minimum scene length must be positive")

    # Determine duration
    duration = duration_seconds or 0.0
    if duration <= 0:
        try:
            from app.media.probe import probe_file

            duration = probe_file(source).duration_seconds
        except Exception:
            pass

    min_scene_len_sec = max(1.0, min_scene_len_frames / 24.0)
    resolved_ffmpeg = ffmpeg_binary or shutil.which("ffmpeg") or "ffmpeg"

    # 1. Attempt ultra-fast hardware-accelerated FFmpeg pass
    if duration > 0 and shutil.which(resolved_ffmpeg):
        try:
            result = _ffmpeg_detect_scenes(
                source=source,
                duration=duration,
                threshold=threshold,
                min_scene_len_seconds=min_scene_len_sec,
                ffmpeg_binary=resolved_ffmpeg,
                cancel=cancel,
                heartbeat=heartbeat,
                on_log=on_log,
                on_progress=on_progress,
            )
            if result is not None:
                return result
        except InterruptedError as exc:
            raise SceneAnalysisError(str(exc)) from exc

    # 2. Resilient fallback to PySceneDetect (slow on 4K — heartbeat ticker
    # keeps the worker lease alive and emits periodic log lines so TUI/admin
    # show life instead of freezing; the ffmpeg path above handles the common
    # case in minutes and reports real percent).
    import threading as _fb_th

    _fb_stop = _fb_th.Event()

    def _fb_ticker() -> None:
        _n = 0
        while not _fb_stop.wait(timeout=30.0):
            _n += 1
            if heartbeat:
                try:
                    heartbeat()
                except Exception:
                    pass
            if on_log:
                try:
                    on_log(f"Fallback scene detector still running ({_n * 30}s)…", "DEBUG")
                except Exception:
                    pass

    _fb_ticker_thread = _fb_th.Thread(target=_fb_ticker, daemon=True)
    try:
        video = open_video(str(source))
        manager = SceneManager()
        manager.auto_downscale = False
        native_width = video.frame_size[0] if video.frame_size else 1920
        manager.downscale = max(1, round(native_width / 320))
        manager.add_detector(
            ContentDetector(threshold=threshold, min_scene_len=min_scene_len_frames)
        )
        if on_progress and duration > 0:
            on_progress({"stage": "SCENES", "percent": 0.0, "note": "fallback detector"})
        _fb_ticker_thread.start()
        manager.detect_scenes(video=video, show_progress=False)
        scene_list = manager.get_scene_list()
        detected_duration = (
            video.duration.seconds
            if hasattr(video.duration, "seconds")
            else video.duration.get_seconds()
        )
        if duration <= 0:
            duration = detected_duration
        if on_progress and duration > 0:
            on_progress({"stage": "SCENES", "percent": 100.0})
    except Exception as exc:
        raise SceneAnalysisError(f"scene detection failed: {exc}") from exc
    finally:
        _fb_stop.set()

    if duration <= 0:
        raise SceneAnalysisError("source duration is not positive")

    if not scene_list:
        return (SceneBoundary(1, 0.0, duration),)

    boundaries: list[SceneBoundary] = []
    for ordinal, (start, end) in enumerate(scene_list, start=1):
        start_seconds = (
            start.seconds if hasattr(start, "seconds") else start.get_seconds()
        )
        end_seconds = end.seconds if hasattr(end, "seconds") else end.get_seconds()
        if end_seconds <= start_seconds:
            raise SceneAnalysisError("scene detector produced an invalid boundary")
        boundaries.append(
            SceneBoundary(
                ordinal=ordinal,
                start_seconds=start_seconds,
                end_seconds=end_seconds,
            )
        )
    return tuple(boundaries)
