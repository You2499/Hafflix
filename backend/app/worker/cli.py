from __future__ import annotations

import argparse
import os
import socket
import sys

_backend_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if _backend_root not in sys.path:
    sys.path.insert(0, _backend_root)

from app.worker.pipeline import OfflinePipeline
from app.worker.runtime import WorkerRuntime


def worker_id() -> str:
    explicit = os.getenv("CINEMA_WORKER_ID")
    if explicit and explicit.strip():
        return explicit.strip()
    return f"{socket.gethostname()}:{os.getpid()}"


def build_runtime(poll_interval_seconds: float = 2.0) -> WorkerRuntime:
    from app.db import SessionLocal, initialize_database

    initialize_database()
    return WorkerRuntime(
        session_factory=SessionLocal,
        pipeline_factory=OfflinePipeline,
        worker_id=worker_id(),
        poll_interval_seconds=poll_interval_seconds,
    )


def main() -> None:
    import signal
    import threading

    parser = argparse.ArgumentParser(description="Run the Cinema v3 offline worker")
    parser.add_argument(
        "--once",
        action="store_true",
        help="claim and process at most one queued job, then exit",
    )
    parser.add_argument(
        "--until-idle",
        action="store_true",
        help="process queued jobs until no claimable job remains, then exit",
    )
    parser.add_argument(
        "--poll-interval",
        type=float,
        default=2.0,
        help="seconds to wait between queue polls in long-running mode",
    )
    args = parser.parse_args()

    if args.poll_interval <= 0:
        parser.error("--poll-interval must be positive")
    if args.once and args.until_idle:
        parser.error("--once and --until-idle are mutually exclusive")

    runtime = build_runtime(args.poll_interval)
    if args.once:
        runtime.run_once()
    elif args.until_idle:
        runtime.run_until_idle()
    else:
        stop_event = threading.Event()

        def _handle_signal(signum: int, _frame: object) -> None:
            stop_event.set()

        signal.signal(signal.SIGINT, _handle_signal)
        signal.signal(signal.SIGTERM, _handle_signal)
        while not stop_event.is_set():
            runtime.run_forever(stop_event=stop_event)
            if not stop_event.is_set():
                import time
                time.sleep(1)


if __name__ == "__main__":
    main()
