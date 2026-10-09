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


# Hardware-decode smoke test: decode ~5s through VideoToolbox before trusting
# it for a full-file pass. A 10-bit HEVC file once HUNG the HW decoder with
# zero output (wedged worker, expired lease, frozen UIs) — a hang, not an
# error — so the full pass keeps its 90s silence watchdog regardless. The
# smoke test just lets us skip the doomed HW attempt (and its 90s penalty)
# when HW is broken for THIS file, going straight to software.
# The smoke itself is hard-bounded (default 300s — it should take seconds)
# and NEVER raises: any failure means "don't trust HW", logged with its tail.
def _smoke_test_seconds() -> float:
    try:
        value = float(os.getenv("CINEMA_HW_SMOKE_SECONDS", "5.0"))
    except ValueError:
        return 5.0
    return min(30.0, max(1.0, value))


def _smoke_timeout_seconds() -> float:
    try:
        value = float(os.getenv("CINEMA_HW_SMOKE_TIMEOUT", "300.0"))
    except ValueError:
        return 300.0
    return min(900.0, max(30.0, value))


def run_bounded(
    command: list[str],
    timeout_seconds: float,
    log_tail_lines: int = 200,
) -> tuple[int, bool, list[str]]:
    """Run a subprocess that is NEVER allowed to hang forever.

    Returns (returncode, timed_out, tail_lines). On timeout the child gets
    SIGTERM then SIGKILL, and whatever it printed is still returned — so a
    kill always yields something to see instead of silence. Stdlib only.
    """
    import queue as _queue
    import threading as _thread
    from collections import deque as _deque

    capacity = max(10, log_tail_lines)
    ring: "_deque[str]" = _deque(maxlen=capacity)
    line_queue: "_queue.Queue[str | None]" = _queue.Queue()
    try:
        proc = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
    except Exception as exc:
        return 127, False, [f"spawn failed: {exc}"]

    def _drain() -> None:
        try:
            assert proc.stdout is not None
            for line in proc.stdout:
                line_queue.put(line)
        except Exception:
            pass
        finally:
            line_queue.put(None)

    reader = _thread.Thread(target=_drain, daemon=True)
    reader.start()
    timed_out = False
    try:
        proc.wait(timeout=timeout_seconds)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            proc.terminate()
        except Exception:
            pass
        try:
            proc.wait(timeout=5.0)
        except subprocess.TimeoutExpired:
            try:
                proc.kill()
            except Exception:
                pass
            try:
                proc.wait(timeout=5.0)
            except Exception:
                pass
    reader.join(timeout=5.0)
    while True:
        try:
            item = line_queue.get_nowait()
        except _queue.Empty:
            break
        if item is None:
            break
        ring.append(item.rstrip("\n"))
    tail = list(ring)
    return (proc.returncode if proc.returncode is not None else 124), timed_out, tail


def probe_hw_decode(
    source: Path,
    ffmpeg_binary: str = "ffmpeg",
    test_seconds: float | None = None,
    timeout_seconds: float | None = None,
    on_log: Callable[[str, str], None] | None = None,
) -> bool:
    """True when VideoToolbox can decode the first seconds of this file.

    Same 320px/12fps shape as the real scene pass, capped to a few seconds
    of video so it costs ~seconds. Hard-bounded, never raises, never hangs:
    timeouts, spawn failures and non-zero exits all mean False (don't trust
    HW), with the ffmpeg tail logged so the verdict is always explainable.
    """
    seconds = test_seconds if test_seconds and test_seconds > 0 else _smoke_test_seconds()
    timeout = timeout_seconds if timeout_seconds and timeout_seconds > 0 else _smoke_timeout_seconds()
    command = [
        ffmpeg_binary,
        "-hide_banner",
        "-nostdin",
        "-hwaccel",
        "videotoolbox",
        "-i",
        str(source),
        "-t",
        f"{seconds:.1f}",
        "-vf",
        "fps=12,scale=320:-2",
        "-f",
        "null",
        "-",
    ]
    if on_log:
        try:
            on_log(f"HW decode smoke: {seconds:.0f}s via videotoolbox (kill after {timeout:.0f}s)…", "INFO")
        except Exception:
            pass
    try:
        returncode, timed_out, tail = run_bounded(command, timeout)
    except Exception as exc:
        if on_log:
            try:
                on_log(f"HW decode smoke errored ({exc}) — treating as HW-broken.", "WARNING")
            except Exception:
                pass
        return False
    if timed_out:
        if on_log:
            try:
                logged = " | ".join(tail[-5:]) if tail else "no output at all"
                on_log(
                    f"HW decode smoke TIMED OUT after {timeout:.0f}s — skipping HW, "
                    f"straight to software (ffmpeg said: {logged[:400]})",
                    "WARNING",
                )
            except Exception:
                pass
        return False
    if returncode != 0:
        if on_log:
            try:
                logged = " | ".join(tail[-5:]) if tail else "no output at all"
                on_log(
                    f"HW decode smoke failed (exit {returncode}) — skipping HW, "
                    f"straight to software (ffmpeg said: {logged[:400]})",
                    "INFO",
                )
            except Exception:
                pass
        return False
    if on_log:
        try:
            on_log("HW decode smoke passed — trusting videotoolbox for this file.", "INFO")
        except Exception:
            pass
    return True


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
    trust_hw: bool | None = None,
) -> tuple[SceneBoundary, ...] | None:
    """Fast hardware-accelerated scene cut detection using FFmpeg with live progress streaming."""
    scene_threshold = max(0.15, min(0.60, threshold / 100.0))

    # Hardware decode first, fallback to software decode if needed — unless a
    # smoke test already proved HW broken for this file (trust_hw=False),
    # in which case go straight to software and skip the 90s hang penalty.
    if trust_hw is False:
        attempt_flags: list[list[str]] = [[]]
        if on_log:
            try:
                on_log("Scene detect: HW already failed smoke — software decode only.", "INFO")
            except Exception:
                pass
    else:
        attempt_flags = [["-hwaccel", "videotoolbox"], []]
    for hwaccel_flag in attempt_flags:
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
        mode = "videotoolbox HW" if hwaccel_flag else "software"
        if on_log:
            try:
                on_log(f"Scene detect attempt: {mode} decode…", "INFO")
            except Exception:
                pass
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
            if on_log:
                try:
                    on_log(
                        f"Scene detect attempt ({mode}) exited {proc.returncode} — trying next decode path…",
                        "WARNING",
                    )
                except Exception:
                    pass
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
    trust_hw: bool | None = None,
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

    # 1. Attempt ultra-fast hardware-accelerated FFmpeg pass.
    # When the caller has no verdict (trust_hw=None), run the ~5s HW smoke
    # first: a pass costs seconds and a fail skips the doomed HW attempt
    # (saving its 90s hang penalty). Explicit True/False honors the caller
    # (tests, ops overrides). The smoke never raises — failure just means
    # legacy HW-then-SW order below.
    verdict = trust_hw
    if verdict is None and duration > 0 and shutil.which(resolved_ffmpeg):
        try:
            verdict = probe_hw_decode(source, resolved_ffmpeg, on_log=on_log)
        except Exception:
            verdict = None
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
                trust_hw=verdict,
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
