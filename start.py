#!/usr/bin/env python3
"""
Unified startup script for Cinema Video Streaming Platform & Ingestion DAG.
Starts FastAPI backend (port 8000) and Next.js frontend (port 3000) together.
Gracefully handles Ctrl+C (SIGINT/SIGTERM) with zero orphan processes.
"""

import os
import sys
import time
import signal
import subprocess
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
BACKEND_DIR = ROOT_DIR / "backend"
FRONTEND_DIR = ROOT_DIR / "frontend"
PYTHON_BIN = BACKEND_DIR / ".venv" / "bin" / "python"

CYAN = "\033[0;36m"
GREEN = "\033[0;32m"
YELLOW = "\033[1;33m"
RED = "\033[0;31m"
BOLD = "\033[1m"
RESET = "\033[0m"

processes = []

def clean_ports():
    """Kill any lingering processes on ports 8000 and 3000."""
    for port in [8000, 3000]:
        try:
            out = subprocess.check_output(["lsof", "-ti", f":{port}"], stderr=subprocess.DEVNULL).decode().strip()
            if out:
                pids = out.split()
                for pid in pids:
                    try:
                        os.kill(int(pid), signal.SIGKILL)
                    except OSError:
                        pass
        except Exception:
            pass

def terminate_all(signum=None, frame=None):
    print(f"\n{YELLOW}[SHUTDOWN] Terminating backend and frontend processes...{RESET}")
    for p in processes:
        if p.poll() is None:
            try:
                # Send SIGTERM to process group
                os.killpg(os.getpgid(p.pid), signal.SIGTERM)
            except OSError:
                try:
                    p.terminate()
                except OSError:
                    pass

    time.sleep(1.0)
    for p in processes:
        if p.poll() is None:
            try:
                os.killpg(os.getpgid(p.pid), signal.SIGKILL)
            except OSError:
                try:
                    p.kill()
                except OSError:
                    pass

    clean_ports()
    print(f"{GREEN}[OK] All processes stopped cleanly. Zero orphans remaining.{RESET}")
    sys.exit(0)

def main():
    signal.signal(signal.SIGINT, terminate_all)
    signal.signal(signal.SIGTERM, terminate_all)

    print(f"{CYAN}{BOLD}")
    print("=" * 70)
    print("    VISION CINEMA STREAMING PLATFORM & OFFLINE INGESTION DAG")
    print("=" * 70)
    print(f"{RESET}")

    # Dependency check
    if not PYTHON_BIN.exists():
        print(f"{RED}[ERROR] Backend virtualenv not found at {PYTHON_BIN}{RESET}")
        sys.exit(1)

    node_modules = FRONTEND_DIR / "node_modules"
    if not node_modules.exists():
        print(f"{YELLOW}[WARN] node_modules missing in frontend/. Running npm install...{RESET}")
        subprocess.run(["npm", "install"], cwd=str(FRONTEND_DIR), check=True)

    # Prepare directories
    (ROOT_DIR / "data" / "input").mkdir(parents=True, exist_ok=True)
    (ROOT_DIR / "data" / "media").mkdir(parents=True, exist_ok=True)
    (BACKEND_DIR / ".models").mkdir(parents=True, exist_ok=True)
    (BACKEND_DIR / ".cache").mkdir(parents=True, exist_ok=True)

    clean_ports()

    # Launch Backend
    print(f"{GREEN}[1/2] Starting FastAPI Backend on http://localhost:8000 ...{RESET}")
    backend_proc = subprocess.Popen(
        [str(PYTHON_BIN), str(BACKEND_DIR / "server" / "server.py")],
        cwd=str(ROOT_DIR),
        preexec_fn=os.setsid,
    )
    processes.append(backend_proc)

    time.sleep(1.5)

    # Launch Frontend
    print(f"{GREEN}[2/2] Starting Next.js Frontend on http://localhost:3000 ...{RESET}")
    frontend_proc = subprocess.Popen(
        ["npm", "run", "dev"],
        cwd=str(FRONTEND_DIR),
        preexec_fn=os.setsid,
    )
    processes.append(frontend_proc)

    print(f"\n{CYAN}{BOLD}" + "-" * 70 + f"{RESET}")
    print(f"{GREEN}{BOLD}✓ System is LIVE!{RESET}")
    print(f"  {BOLD}Player & Admin UI:{RESET}    {CYAN}http://localhost:3000{RESET}")
    print(f"  {BOLD}Backend REST API:{RESET}     {CYAN}http://localhost:8000{RESET}")
    print(f"  {BOLD}OpenAPI Documentation:{RESET}{CYAN}http://localhost:8000/docs{RESET}")
    print(f"  {BOLD}Admin Control HUD:{RESET}    Click 'Admin Control' or press {YELLOW}Cmd+K{RESET}")
    print(f"{CYAN}{BOLD}" + "-" * 70 + f"{RESET}")
    print(f"{YELLOW}Press Ctrl+C to stop both servers.{RESET}\n")

    # Monitor processes
    while True:
        for p in processes:
            ret = p.poll()
            if ret is not None:
                print(f"{RED}[WARN] Process {p.pid} exited with code {ret}. Shutting down remaining...{RESET}")
                terminate_all()
        time.sleep(1)

if __name__ == "__main__":
    main()
