"""
CLI & Subsystem Utility to Verify and Clean Any Orphaned Processes.
Usage:
    python -m backend.core.cleanup_orphans [--kill]
"""

import argparse
import sys
from pathlib import Path
from typing import List, Dict, Any

try:
    import psutil
except ImportError:
    print("Error: psutil is required. Run: pip install psutil")
    sys.exit(1)

from backend.config.env_init import PROJECT_ROOT
from backend.core.process_controller import ProcessController


def scan_for_orphans() -> List[Dict[str, Any]]:
    """Scan OS process table for orphaned Hafflix workers."""
    orphans = []
    project_str = str(PROJECT_ROOT).lower()
    venv_str = str(PROJECT_ROOT / "backend" / ".venv").lower()

    for proc in psutil.process_iter(["pid", "ppid", "name", "cmdline", "cpu_percent", "memory_info"]):
        try:
            cmdline = " ".join(proc.info.get("cmdline") or []).lower()
            name = (proc.info.get("name") or "").lower()

            is_match = False
            reason = ""
            if "backend.pipeline.pipeline" in cmdline or "pipeline/pipeline.py" in cmdline:
                is_match = True
                reason = "Pipeline DAG Master"
            elif venv_str in cmdline:
                is_match = True
                reason = "Project Virtualenv Worker"
            elif name in ("ffmpeg", "ffprobe", "taskpolicy") and (project_str in cmdline or "data/media" in cmdline):
                is_match = True
                reason = f"Orphaned Media Worker ({name})"

            if is_match:
                orphans.append({
                    "pid": proc.info["pid"],
                    "ppid": proc.info["ppid"],
                    "name": name,
                    "reason": reason,
                    "cpu": proc.info.get("cpu_percent", 0.0),
                    "memory_mb": round(proc.info["memory_info"].rss / (1024 * 1024), 1) if proc.info.get("memory_info") else 0,
                    "cmdline": cmdline[:100] + "..." if len(cmdline) > 100 else cmdline,
                })
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue

    return orphans


def main():
    parser = argparse.ArgumentParser(description="Hafflix Process Table Inspector & Orphan Cleaner")
    parser.add_argument("--kill", action="store_true", help="Terminate all detected orphans with SIGKILL")
    args = parser.parse_args()

    orphans = scan_for_orphans()
    if not orphans:
        print("✓ Zero orphaned processes detected. OS process table is 100% clean.")
        return

    print(f"\n[!] Detected {len(orphans)} orphaned background processes:")
    print(f"{'PID':<8} {'PPID':<8} {'MEM (MB)':<10} {'REASON':<30} {'COMMAND'}")
    print("-" * 80)
    for o in orphans:
        print(f"{o['pid']:<8} {o['ppid']:<8} {o['memory_mb']:<10} {o['reason']:<30} {o['cmdline']}")

    if args.kill:
        controller = ProcessController()
        killed = controller.sweep_and_kill_orphans()
        print(f"\n✓ Issued SIGKILL to {len(killed)} processes: {killed}")
        controller.reap_zombies()
        controller.pid_manager.release_lock(force=True)
        print("✓ All PID locks released and zombies reaped.")
    else:
        print("\nRun with --kill to terminate these processes immediately.")


if __name__ == "__main__":
    main()
