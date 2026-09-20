from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.config import settings
from app.db import ProcessingJob
from app.storage.filesystem import LibraryStorage
from app.worker.pipeline import OfflinePipeline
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

    def run_once(self) -> WorkerRun:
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
            pipeline.run_job(session, job)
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
        print(
            f"Cinema v3 offline worker online (worker_id={self.worker_id}, interval={self.poll_interval_seconds}s)",
            flush=True,
        )
        while not event.is_set():
            try:
                result = self.run_once()
                if result.claimed is None:
                    event.wait(self.poll_interval_seconds)
            except Exception as exc:
                print(
                    f"Cinema v3 offline worker caught loop exception: {exc}",
                    file=sys.stderr,
                    flush=True,
                )
                traceback.print_exc(file=sys.stderr)
                event.wait(self.poll_interval_seconds)
