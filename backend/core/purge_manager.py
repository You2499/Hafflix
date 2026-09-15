"""
Atomic Admin Purge Engine & Storage Analytics Subsystem.

Provides complete, safe directory wiping:
1. "models": Deletes all downloaded neural network checkpoints and weights.
2. "cache": Deletes all temporary FFT, VAD, scratch frames, and intermediate files.
3. "media": Deletes all generated HLS streams, CMAF segments, audio stems, sprites, and JSON graphs.
4. "all": Complete factory reset of the repository to clean slate.

Employs the Atomic Rename-Then-Delete pattern:
- Target directory is atomically moved to a sibling .trash_<uuid> via os.replace.
- Clean base directory is immediately recreated with .gitkeep.
- Trash is asynchronously deleted with read-only permission clearing (stat.S_IWRITE).
"""

import os
import shutil
import stat
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.config.env_init import BACKEND_DIR, CACHE_DIR, MODELS_DIR, PROJECT_ROOT
from backend.core.pid_manager import PIDManager
from backend.core.process_controller import ProcessController

MEDIA_DIR = PROJECT_ROOT / "data" / "media"
INPUT_DIR = PROJECT_ROOT / "data" / "input"


def _handle_remove_readonly(func, path, exc_info):
    """Clear the readonly bit and retry deletion."""
    try:
        os.chmod(path, stat.S_IWRITE | stat.S_IREAD)
        func(path)
    except Exception:
        pass


def _get_dir_size(path: Path) -> int:
    """Recursively calculate directory size in bytes."""
    if not path.exists():
        return 0
    total = 0
    try:
        for entry in path.rglob("*"):
            if entry.is_file() and not entry.is_symlink():
                total += entry.stat().st_size
    except Exception:
        pass
    return total


class PurgeManager:
    """Manages disk space analytics and safe, atomic directory purges."""

    def __init__(self, pid_manager: Optional[PIDManager] = None, process_controller: Optional[ProcessController] = None):
        self.pid_manager = pid_manager or PIDManager()
        self.process_controller = process_controller or ProcessController(self.pid_manager)

    def get_storage_breakdown(self) -> Dict[str, Any]:
        """Compute disk usage breakdown for models, cache, media, and free disk space."""
        models_size = _get_dir_size(MODELS_DIR)
        cache_size = _get_dir_size(CACHE_DIR)
        media_size = _get_dir_size(MEDIA_DIR)
        uploads_size = _get_dir_size(INPUT_DIR)

        # Free space on filesystem containing PROJECT_ROOT
        try:
            usage = shutil.disk_usage(str(PROJECT_ROOT))
            free_bytes = usage.free
            total_bytes = usage.total
        except Exception:
            free_bytes = 0
            total_bytes = 0

        def to_mb(b: int) -> float:
            return round(b / (1024 * 1024), 2)

        return {
            "models": {
                "path": str(MODELS_DIR),
                "bytes": models_size,
                "mb": to_mb(models_size),
            },
            "cache": {
                "path": str(CACHE_DIR),
                "bytes": cache_size,
                "mb": to_mb(cache_size),
            },
            "media": {
                "path": str(MEDIA_DIR),
                "bytes": media_size,
                "mb": to_mb(media_size),
            },
            "uploads": {
                "path": str(INPUT_DIR),
                "bytes": uploads_size,
                "mb": to_mb(uploads_size),
            },
            "disk": {
                "free_bytes": free_bytes,
                "free_gb": round(free_bytes / (1024**3), 2),
                "total_bytes": total_bytes,
                "total_gb": round(total_bytes / (1024**3), 2),
            },
        }

    def _atomic_purge_dir(self, target_dir: Path) -> int:
        """Atomically wipe target_dir using rename-then-delete pattern and recreate with .gitkeep."""
        if not target_dir.exists():
            target_dir.mkdir(parents=True, exist_ok=True)
            (target_dir / ".gitkeep").touch()
            return 0

        bytes_freed = _get_dir_size(target_dir)

        # Sibling trash directory
        trash_dir = target_dir.parent / f".trash_{target_dir.name}_{uuid.uuid4().hex}"

        try:
            # Atomic rename away from active path
            os.replace(target_dir, trash_dir)
        except OSError:
            # Fallback if replace fails across volumes
            trash_dir = target_dir

        # Immediately recreate clean target directory
        target_dir.mkdir(parents=True, exist_ok=True)
        (target_dir / ".gitkeep").touch()

        # Delete trash
        if trash_dir.exists() and trash_dir != target_dir:
            shutil.rmtree(trash_dir, onerror=_handle_remove_readonly)
        elif trash_dir == target_dir:
            # In-place wipe keeping directory
            for item in target_dir.iterdir():
                if item.name == ".gitkeep":
                    continue
                if item.is_dir():
                    shutil.rmtree(item, onerror=_handle_remove_readonly)
                else:
                    try:
                        item.unlink()
                    except OSError:
                        pass

        return bytes_freed

    def purge(self, target: str, force: bool = False) -> Dict[str, Any]:
        """
        Purge target ('models', 'cache', 'media', 'all').
        If a pipeline process is running and force=True, it will be killed first.
        """
        valid_targets = {"models", "cache", "media", "uploads", "all"}
        if target not in valid_targets:
            raise ValueError(f"Invalid purge target '{target}'. Expected one of {valid_targets}")

        # Check for active running process
        active = self.pid_manager.get_active_process()
        if active:
            if not force:
                return {
                    "status": "blocked",
                    "message": "Cannot purge while pipeline is actively running. Terminate process or specify force=True.",
                    "active_pid": active["pid"],
                }
            # Terminate active pipeline
            self.process_controller.terminate_active_pipeline(force_immediate=True)

        start_time = time.time()
        total_bytes_freed = 0
        purged_dirs: List[str] = []

        if target in ("models", "all"):
            freed = self._atomic_purge_dir(MODELS_DIR)
            total_bytes_freed += freed
            purged_dirs.append(str(MODELS_DIR))

        if target in ("cache", "all"):
            freed = self._atomic_purge_dir(CACHE_DIR)
            total_bytes_freed += freed
            purged_dirs.append(str(CACHE_DIR))

        if target in ("media", "all"):
            freed = self._atomic_purge_dir(MEDIA_DIR)
            total_bytes_freed += freed
            purged_dirs.append(str(MEDIA_DIR))

        if target in ("uploads", "all"):
            freed = self._atomic_purge_dir(INPUT_DIR)
            total_bytes_freed += freed
            purged_dirs.append(str(INPUT_DIR))

        duration_ms = round((time.time() - start_time) * 1000.0, 2)

        return {
            "status": "success",
            "target": target,
            "purged_directories": purged_dirs,
            "bytes_freed": total_bytes_freed,
            "mb_freed": round(total_bytes_freed / (1024 * 1024), 2),
            "duration_ms": duration_ms,
            "message": f"Successfully purged '{target}'. Freed {round(total_bytes_freed / (1024 * 1024), 2)} MB in {duration_ms}ms.",
        }
