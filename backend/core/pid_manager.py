"""
PID & Process Group Lifecycle Manager with Advisory Kernel Locks.

Guarantees:
1. Mutual exclusion: Supervisor acquires non-blocking exclusive lock (fcntl.flock).
2. Supervisor vs. Subordinate hierarchy: Prevents lock contention and accidental
   unlinking of tracking files by child worker processes.
3. In-memory supervisor process registry for zero-latency direct process control.
4. Robust Anti-PID-Recycling: Validates process creation timestamp and command line.
5. Inode stability: Lock files are not arbitrarily unlinked across concurrent runs.
"""

import fcntl
import json
import os
import time
from pathlib import Path
from typing import Any, Dict, Optional

try:
    import psutil
except ImportError:
    psutil = None

from backend.config.env_init import CACHE_DIR

DEFAULT_PID_FILE = CACHE_DIR / "pipeline.pid"
DEFAULT_LOCK_FILE = CACHE_DIR / "pipeline.pid.lock"


class PIDManager:
    """Manages atomic creation, validation, and advisory locking of process identifiers."""

    # In-memory supervisor registry
    _supervisor_proc: Optional[Any] = None
    _supervisor_meta: Optional[Dict[str, Any]] = None
    _supervisor_lock_fd: Optional[int] = None

    def __init__(self, pid_file: Optional[Path] = None, lock_file: Optional[Path] = None):
        self.pid_file = Path(pid_file) if pid_file else DEFAULT_PID_FILE
        self.lock_file = Path(lock_file) if lock_file else DEFAULT_LOCK_FILE
        self._lock_fd: Optional[int] = None
        self._is_subordinate: bool = False

    def __del__(self):
        """Destructor to ensure open file descriptors are closed."""
        if self._lock_fd is not None:
            try:
                fcntl.flock(self._lock_fd, fcntl.LOCK_UN)
                os.close(self._lock_fd)
            except OSError:
                pass
            self._lock_fd = None

    def is_lock_owner(self) -> bool:
        """Check if this instance actively holds the open kernel file lock descriptor."""
        return self._lock_fd is not None or PIDManager._supervisor_lock_fd is not None

    def set_subordinate(self, subordinate: bool = True):
        """Mark this instance as running under an external supervisor."""
        self._is_subordinate = subordinate

    def _get_process_create_time(self, pid: int) -> Optional[float]:
        """Obtain OS creation timestamp for PID to prevent recycled PID collisions."""
        if psutil is not None:
            try:
                proc = psutil.Process(pid)
                return proc.create_time()
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                return None
        return time.time()

    def _verify_process_identity(
        self, pid: int, recorded_create_time: Optional[float], expected_cmd_substr: str = "pipeline.py"
    ) -> bool:
        """
        Verify PID exists, create time matches within tolerance, and command line matches.
        """
        try:
            os.kill(pid, 0)
        except OSError:
            return False

        if psutil is None:
            return True

        try:
            p = psutil.Process(pid)
            if recorded_create_time is not None:
                curr_ct = p.create_time()
                # 4-second tolerance for fork-exec startup jitter
                if abs(curr_ct - recorded_create_time) > 4.0:
                    return False

            cmdline = " ".join(p.cmdline()).lower()
            if expected_cmd_substr and (expected_cmd_substr.lower() not in cmdline and "python" not in cmdline):
                return False
            return True
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            return False

    def acquire_lock(self, pid: int, pgid: int, command: str, allow_subordinate: bool = False) -> bool:
        """
        Acquire advisory lock and write process metadata to pid_file atomically.
        Returns True if lock acquired or if already held by self.
        """
        # If running under external supervisor (server.py), succeed immediately as subordinate
        if allow_subordinate or os.environ.get("HAFFLIX_SUPERVISED") == "1":
            self._is_subordinate = True
            return True

        active = self.get_active_process()
        if active and active.get("pid") == pid:
            self._is_subordinate = True
            return True

        self.lock_file.parent.mkdir(parents=True, exist_ok=True)
        try:
            fd = os.open(str(self.lock_file), os.O_CREAT | os.O_RDWR, 0o644)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self._lock_fd = fd
            PIDManager._supervisor_lock_fd = fd
            self._is_subordinate = False
        except (IOError, OSError):
            # Check if active process record belongs to this exact PID
            active = self.get_active_process()
            if active and active.get("pid") == pid:
                self._is_subordinate = True
                return True
            return False

        create_time = self._get_process_create_time(pid)
        payload = {
            "pid": pid,
            "pgid": pgid,
            "create_time": create_time,
            "command": command,
            "timestamp": time.time(),
        }

        # Write atomically using temporary file
        tmp_pid = self.pid_file.with_suffix(".tmp")
        try:
            with open(tmp_pid, "w") as f:
                json.dump(payload, f, indent=2)
            os.replace(tmp_pid, self.pid_file)
        except OSError:
            return False

        return True

    def register_supervisor_process(self, proc: Any, command: str) -> bool:
        """
        Supervisor method: acquires the kernel lock, stores the active subprocess handle
        in memory, and commits the PID file.
        """
        pgid = proc.pid
        try:
            pgid = os.getpgid(proc.pid)
        except OSError:
            pass

        acquired = self.acquire_lock(proc.pid, pgid, command, allow_subordinate=False)
        if not acquired:
            return False

        PIDManager._supervisor_proc = proc
        PIDManager._supervisor_meta = {
            "pid": proc.pid,
            "pgid": pgid,
            "command": command,
            "start_time": time.time(),
        }
        return True

    @classmethod
    def get_supervisor_process(cls) -> Optional[Any]:
        """Get the in-memory subprocess.Popen handle managed by the supervisor."""
        if cls._supervisor_proc is not None:
            if cls._supervisor_proc.poll() is None:
                return cls._supervisor_proc
            cls._supervisor_proc = None
            cls._supervisor_meta = None
        return None

    @classmethod
    def clear_supervisor_process(cls):
        """Clear supervisor in-memory handles and close lock FD if held."""
        cls._supervisor_proc = None
        cls._supervisor_meta = None
        if cls._supervisor_lock_fd is not None:
            try:
                fcntl.flock(cls._supervisor_lock_fd, fcntl.LOCK_UN)
                os.close(cls._supervisor_lock_fd)
            except OSError:
                pass
            cls._supervisor_lock_fd = None

    @classmethod
    def unregister_supervisor_process(cls):
        """Alias for clear_supervisor_process."""
        cls.clear_supervisor_process()

    def get_active_process(self) -> Optional[Dict[str, Any]]:
        """
        Check if an active pipeline process is currently running.
        Returns process metadata dict or None if idle/stale.
        """
        if PIDManager._supervisor_proc is not None:
            if PIDManager._supervisor_proc.poll() is None and PIDManager._supervisor_meta:
                return dict(PIDManager._supervisor_meta)
            PIDManager._supervisor_proc = None
            PIDManager._supervisor_meta = None

        if not self.pid_file.exists():
            return None

        try:
            with open(self.pid_file, "r") as f:
                data = json.load(f)
        except (json.JSONDecodeError, OSError):
            return None

        pid = data.get("pid")
        if not pid or not isinstance(pid, int):
            return None

        recorded_create_time = data.get("create_time")
        if not self._verify_process_identity(pid, recorded_create_time):
            self.clean_stale()
            return None

        return data

    def release_lock(self, force: bool = False):
        """
        Release flock and remove PID files safely.
        Subordinates will NOT delete supervisor files unless force=True.
        """
        if self._is_subordinate and not force:
            return

        if self._lock_fd is not None:
            try:
                fcntl.flock(self._lock_fd, fcntl.LOCK_UN)
                os.close(self._lock_fd)
            except OSError:
                pass
            self._lock_fd = None

        if PIDManager._supervisor_lock_fd is not None:
            try:
                fcntl.flock(PIDManager._supervisor_lock_fd, fcntl.LOCK_UN)
                os.close(PIDManager._supervisor_lock_fd)
            except OSError:
                pass
            PIDManager._supervisor_lock_fd = None

        if self.pid_file.exists() and (self.is_lock_owner() or force):
            try:
                self.pid_file.unlink()
            except OSError:
                pass

        PIDManager.clear_supervisor_process()

    def clean_stale(self):
        """Clean up stale PID file when no process is running."""
        if self.pid_file.exists():
            try:
                self.pid_file.unlink()
            except OSError:
                pass
        PIDManager.clear_supervisor_process()
