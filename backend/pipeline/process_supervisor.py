"""
POSIX Process Group Supervisor for Apple Silicon M2.
Guarantees:
1. Every child process launches in an isolated POSIX process group (start_new_session=True).
2. Two-phase escalation teardown: Cooperative SIGTERM -> 1.5s grace period -> Non-cooperative SIGKILL.
3. Zero zombie or orphaned background FFmpeg / Python tasks.
"""

import asyncio
import logging
import os
import signal
import time
from typing import Callable, Dict, List, Optional

from backend.core.m2_hardware import flush_m2_memory

logger = logging.getLogger("ProcessSupervisor")


class ProcessSupervisor:
    """Manages isolated subprocess sessions with clean lifecycle teardown."""

    def __init__(self):
        self.active_processes: Dict[int, asyncio.subprocess.Process] = {}

    async def run_process(
        self,
        cmd: List[str],
        on_line: Optional[Callable[[str], None]] = None,
        cwd: Optional[str] = None,
    ) -> int:
        """
        Execute command with isolated PGID (start_new_session=True).
        Reads stdout/stderr asynchronously and dispatches to on_line callback.
        """
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=cwd,
            start_new_session=True,  # PGID = child PID
        )
        self.active_processes[proc.pid] = proc

        async def _read_stream(stream, callback):
            while True:
                line = await stream.readline()
                if not line:
                    break
                decoded = line.decode("utf-8", errors="replace").strip()
                if callback:
                    callback(decoded)

        try:
            await asyncio.gather(
                _read_stream(proc.stdout, on_line),
                _read_stream(proc.stderr, on_line),
            )
            return await proc.wait()
        finally:
            self.active_processes.pop(proc.pid, None)

    async def emergency_shutdown(self, timeout_seconds: float = 1.5):
        """
        Two-phase process group shutdown:
        Phase 1: Send SIGTERM to entire process groups (PGID = PID).
        Phase 2: Poll for timeout_seconds, then escalate to SIGKILL for any survivors.
        """
        pids = list(self.active_processes.keys())
        if not pids:
            return

        logger.warning(f"[ProcessSupervisor] Initiating emergency shutdown for PIDs: {pids}")

        # Phase 1: Cooperative SIGTERM to entire process groups
        for pid in pids:
            try:
                os.killpg(pid, signal.SIGTERM)
            except OSError:
                pass

        deadline = time.time() + timeout_seconds
        while time.time() < deadline:
            alive = False
            for pid in pids:
                try:
                    os.killpg(pid, 0)
                    alive = True
                except OSError:
                    pass
            if not alive:
                break
            await asyncio.sleep(0.05)

        # Phase 2: Non-cooperative SIGKILL for any remaining processes
        for pid in pids:
            try:
                os.killpg(pid, signal.SIGKILL)
            except OSError:
                pass

        # Flush VRAM and reclaim memory
        flush_m2_memory()
        logger.info("[ProcessSupervisor] Emergency shutdown complete. Process groups cleared.")
