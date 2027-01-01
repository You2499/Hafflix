from __future__ import annotations

import os
import queue
import signal
import subprocess
import threading
import time
from collections import deque
from collections.abc import Callable, Sequence
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path


class ExecutionError(RuntimeError):
    pass


class ExecutionCancelled(ExecutionError):
    pass


@dataclass(frozen=True)
class ProcessResult:
    returncode: int
    stderr: str


class ProcessExecutor:
    def run(
        self,
        command: Sequence[str],
        cwd: Path | None = None,
        cancel: Callable[[], bool] | None = None,
        heartbeat: Callable[[], None] | None = None,
        poll_interval_seconds: float = 0.25,
        heartbeat_interval_seconds: float = 30.0,
        on_line: Callable[[str, str], None] | None = None,
        pump: Callable[[], None] | None = None,
    ) -> ProcessResult:
        if not command:
            raise ValueError("command must not be empty")
        if poll_interval_seconds <= 0:
            raise ValueError("poll_interval_seconds must be positive")
        if heartbeat_interval_seconds <= 0:
            raise ValueError("heartbeat_interval_seconds must be positive")

        process = subprocess.Popen(
            list(command),
            cwd=cwd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            start_new_session=(os.name == "posix" and not os.getenv("HAFFLIX_MANAGED")),
        )

        line_queue: queue.Queue[tuple[str, str] | None] = queue.Queue()
        collected_stderr: deque[str] = deque(maxlen=512)

        def _reader(pipe: subprocess.PIPE, stream_name: str) -> None:
            try:
                for line in iter(pipe.readline, ""):
                    line_queue.put((stream_name, line))
            except Exception:
                pass
            finally:
                pipe.close()

        t_out = threading.Thread(target=_reader, args=(process.stdout, "stdout"), daemon=True)
        t_err = threading.Thread(target=_reader, args=(process.stderr, "stderr"), daemon=True)
        t_out.start()
        t_err.start()

        last_heartbeat = time.monotonic()
        last_cancel_check = 0.0

        try:
            while process.poll() is None or not line_queue.empty():
                now = time.monotonic()

                # Cancel check
                if cancel is not None and (now - last_cancel_check >= poll_interval_seconds):
                    last_cancel_check = now
                    if cancel():
                        self._terminate(process)
                        raise ExecutionCancelled("worker process cancelled")

                # Heartbeat check
                if heartbeat is not None and (now - last_heartbeat >= heartbeat_interval_seconds):
                    heartbeat()
                    last_heartbeat = now

                # Drain queue of lines
                drained = False
                while True:
                    try:
                        item = line_queue.get_nowait()
                        drained = True
                        if item is not None:
                            stream_name, line = item
                            if stream_name == "stderr":
                                collected_stderr.append(line)
                            if on_line is not None:
                                clean = line.rstrip("\r\n")
                                if clean:
                                    on_line(clean, stream_name)
                    except queue.Empty:
                        break

                if not drained and process.poll() is None:
                    time.sleep(min(poll_interval_seconds, 0.05))

                # Pump external work (e.g. progress aggregation) on this
                # main thread — callbacks here must never touch the session
                # from any other thread. Pump failures must never fail the
                # run itself.
                if pump is not None:
                    with suppress(Exception):
                        pump()

        except (OSError, ValueError) as exc:
            self._terminate(process)
            raise ExecutionError(f"worker process failed: {exc}") from exc
        finally:
            if process.poll() is None:
                self._terminate(process)

        t_out.join(timeout=1.0)
        t_err.join(timeout=1.0)

        # Drain any trailing items
        while not line_queue.empty():
            try:
                item = line_queue.get_nowait()
                if item is not None:
                    stream_name, line = item
                    if stream_name == "stderr":
                        collected_stderr.append(line)
                    if on_line is not None:
                        clean = line.rstrip("\r\n")
                        if clean:
                            on_line(clean, stream_name)
            except queue.Empty:
                break

        full_stderr = "".join(collected_stderr)
        if process.returncode != 0:
            raise ExecutionError(
                full_stderr.strip() or f"process exited with {process.returncode}"
            )
        return ProcessResult(process.returncode, full_stderr)

    @staticmethod
    def _terminate(process: subprocess.Popen[str]) -> None:
        if process.poll() is not None:
            return
        try:
            if os.name == "posix" and not os.getenv("HAFFLIX_MANAGED"):
                os.killpg(process.pid, signal.SIGTERM)
            else:
                process.terminate()
            process.wait(timeout=3)
        except (OSError, subprocess.TimeoutExpired):
            try:
                if os.name == "posix" and not os.getenv("HAFFLIX_MANAGED"):
                    os.killpg(process.pid, signal.SIGKILL)
                else:
                    process.kill()
                process.wait(timeout=2)
            except OSError:
                pass
