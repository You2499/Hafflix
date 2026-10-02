from __future__ import annotations

import os
import sys
import threading
from collections.abc import Callable
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.config import settings
from app.db import ProcessingJob
from app.storage.filesystem import LibraryStorage
from app.worker.pipeline import OfflinePipeline, StaleCodeRestart, code_fingerprint
from app.worker.reconciliation import reconcile_publication_intents
from app.worker.scheduler import ClaimedJob

SessionFactory = Callable[[], Session]
PipelineFactory = Callable[[], OfflinePipeline]


@dataclass(frozen=True)
class WorkerRun:
    claimed: ClaimedJob | None
    completed: bool


class WorkerRuntime:
    """Runs queued durable jobs without embedding processing in the web process."""

    def __init__(
        self,
        session_factory: SessionFactory,
        pipeline_factory: PipelineFactory,
        worker_id: str,
        poll_interval_seconds: float = 2.0,
    ) -> None:
        if not worker_id.strip():
            raise ValueError("worker_id must not be blank")
        if poll_interval_seconds <= 0:
            raise ValueError("poll_interval_seconds must be positive")
        self.session_factory = session_factory
        self.pipeline_factory = pipeline_factory
        self.worker_id = worker_id
        self.poll_interval_seconds = poll_interval_seconds

    def run_once(self, *, code_baseline: float | None = None) -> WorkerRun:
        with self.session_factory() as session:
            pipeline = self.pipeline_factory()
            reconcile_publication_intents(
                session,
                LibraryStorage(settings.library_root),
            )
            claimed = pipeline.scheduler.claim_next(
                session,
                self.worker_id,
                pipeline.lease_seconds,
            )
            if claimed is None:
                return WorkerRun(None, False)
            job = session.get(ProcessingJob, claimed.job_id)
            if job is None:
                raise RuntimeError(f"claimed job disappeared: {claimed.job_id}")
            pipeline.run_job(session, job, code_baseline=code_baseline)
            return WorkerRun(claimed, job.status == "COMPLETED")

    def run_until_idle(self) -> list[WorkerRun]:
        results: list[WorkerRun] = []
        while True:
            result = self.run_once()
            if result.claimed is None:
                return results
            results.append(result)

    def run_forever(self, stop_event: threading.Event | None = None) -> None:
        import sys
        import traceback

        event = stop_event or threading.Event()
        baseline = code_fingerprint()
        print(
            f"Cinema v3 offline worker online (worker_id={self.worker_id}, interval={self.poll_interval_seconds}s)",
            flush=True,
        )
        print(f"Cinema v3 worker code baseline: {_code_rev()} ({baseline:.0f})", flush=True)
        while not event.is_set():
            try:
                # Freshness gate (pre-claim): code edits must never start
                # work on stale logic. Mid-job edits are caught at stage
                # boundaries inside run_job; checkpoints stand, the
                # supervisor respawns fresh, the job resumes.
                if code_fingerprint() != baseline:
                    if event.is_set():
                        return
                    print(
                        "Cinema v3 worker detected code changes; respawning "
                        "process with fresh code...",
                        flush=True,
                    )
                    _respawn_self()
                    return
                result = self.run_once(code_baseline=baseline)
                if result.claimed is None:
                    event.wait(self.poll_interval_seconds)
            except StaleCodeRestart:
                if event.is_set():
                    return
                print(
                    "Cinema v3 worker detected code changes mid-job; respawning "
                    "process with fresh code...",
                    flush=True,
                )
                _respawn_self()
                return
            except Exception as exc:
                print(
                    f"Cinema v3 offline worker caught loop exception: {exc}",
                    file=sys.stderr,
                    flush=True,
                )
                traceback.print_exc(file=sys.stderr)
                event.wait(self.poll_interval_seconds)


def _respawn_self() -> None:
    backend_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    args = [sys.executable, "-m", "app.worker.cli"]
    for arg in sys.argv[1:]:
        if not arg.endswith("cli.py"):
            args.append(arg)
    env = dict(os.environ)
    pp = env.get("PYTHONPATH", "")
    if backend_root not in pp.split(os.pathsep):
        env["PYTHONPATH"] = f"{backend_root}:{pp}" if pp else backend_root
    try:
        os.execve(sys.executable, args, env)
    except Exception as exc:
        print(f"Cinema v3 worker failed to re-exec: {exc}, exiting", flush=True)
        sys.exit(0)


def _code_rev() -> str:
    """Short git revision for the boot line — answers 'which code is this
    worker running' without guessing. Falls back when git is unavailable."""
    import os
    import subprocess

    repo_root = os.path.dirname(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    )
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            capture_output=True,
            text=True,
            timeout=5,
            cwd=repo_root,
        )
        candidate = out.stdout.strip()
        if not candidate:
            return "unversioned"
        dirty = subprocess.run(
            ["git", "status", "--porcelain"],
            capture_output=True,
            text=True,
            timeout=5,
            cwd=repo_root,
        )
        if dirty.stdout.strip():
            candidate += "+dirty"
        return candidate
    except Exception:
        return "unversioned"
