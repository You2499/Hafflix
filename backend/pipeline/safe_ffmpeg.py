"""
Robust, unbuffered, deadlock-free FFmpeg subprocess runner with real-time stderr draining.
"""

import collections
import os
import re
import signal
import subprocess
import threading
import time
from typing import Callable, Deque, List, Optional


class SafeFFmpegRunner:
    """Executes FFmpeg with real-time progress parsing, unbuffered I/O, and pipe deadlock immunity."""

    OUT_TIME_PATTERN = re.compile(r"out_time_us=(\d+)")
    SPEED_PATTERN = re.compile(r"speed=\s*([\d\.]+)x")
    PROGRESS_PATTERN = re.compile(r"progress=(\w+)")

    def __init__(
        self,
        worker_tag: str = "Worker 1: Packaging",
        log_callback: Optional[Callable[[str, str, str], None]] = None,
    ):
        self.worker_tag = worker_tag
        self.log_callback = log_callback

    def execute(
        self,
        cmd: List[str],
        total_duration: float,
        task_label: str,
        progress_callback: Optional[Callable[[float, str], None]] = None,
        abort_event: Optional[threading.Event] = None,
    ) -> int:
        """
        Runs FFmpeg with:
        1. Line-buffered stdout (bufsize=1) for instantaneous -progress parsing
        2. Asynchronous stderr drainer preventing 64KB pipe lockups
        3. 250ms / 1.0% progress throttling
        4. Clean abort handling
        """
        final_cmd = list(cmd)
        if "-progress" not in final_cmd:
            final_cmd.extend(["-progress", "pipe:1"])

        proc = subprocess.Popen(
            final_cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            universal_newlines=True,
            bufsize=1,  # Strict line buffering
        )

        stderr_buffer: Deque[str] = collections.deque(maxlen=200)

        def _drain_stderr():
            try:
                for raw_line in iter(proc.stderr.readline, ""):
                    if not raw_line:
                        break
                    line = raw_line.strip()
                    if not line:
                        continue
                    stderr_buffer.append(line)
                    lower = line.lower()
                    if ("error" in lower or "fatal" in lower or "invalid" in lower) and self.log_callback:
                        self.log_callback(self.worker_tag, "WARN", f"[FFmpeg] {line}")
            except Exception:
                pass
            finally:
                if proc.stderr:
                    try:
                        proc.stderr.close()
                    except Exception:
                        pass

        stderr_thread = threading.Thread(target=_drain_stderr, daemon=True, name=f"stderr-drain-{proc.pid}")
        stderr_thread.start()

        last_callback_time = 0.0
        last_callback_pct = -1.0

        try:
            while True:
                if abort_event and abort_event.is_set():
                    self._kill_process(proc)
                    raise RuntimeError(f"{task_label} aborted by cancellation event.")

                line = proc.stdout.readline()
                if not line:
                    break

                match_time = self.OUT_TIME_PATTERN.search(line)
                if match_time and total_duration > 0:
                    out_us = float(match_time.group(1))
                    pct = min(100.0, (out_us / (total_duration * 1_000_000.0)) * 100.0)
                    spd = "1.0x"

                    now = time.monotonic()
                    if (now - last_callback_time >= 0.25) or (pct - last_callback_pct >= 1.0):
                        last_callback_time = now
                        last_callback_pct = pct
                        if progress_callback:
                            progress_callback(pct, spd)

                match_spd = self.SPEED_PATTERN.search(line)
                if match_spd:
                    spd = f"{match_spd.group(1)}x"

                match_prog = self.PROGRESS_PATTERN.search(line)
                if match_prog and match_prog.group(1) == "end":
                    if progress_callback:
                        progress_callback(100.0, "1.0x")

            proc.wait()
            stderr_thread.join(timeout=1.5)

            if proc.returncode != 0:
                err_summary = "\n".join(list(stderr_buffer)[-20:])
                raise RuntimeError(
                    f"FFmpeg {task_label} failed with exit code {proc.returncode}.\n"
                    f"Recent stderr output:\n{err_summary}"
                )

            return proc.returncode

        except Exception:
            self._kill_process(proc)
            raise
        finally:
            if proc.stdout:
                try:
                    proc.stdout.close()
                except Exception:
                    pass

    def _kill_process(self, proc: subprocess.Popen) -> None:
        """Immediate teardown of FFmpeg process."""
        try:
            proc.terminate()
            deadline = time.time() + 0.3
            while time.time() < deadline:
                if proc.poll() is not None:
                    return
                time.sleep(0.05)
            proc.kill()
            proc.wait(timeout=0.2)
        except (ProcessLookupError, OSError):
            pass
