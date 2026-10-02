from __future__ import annotations

import json
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import time
from datetime import UTC, timedelta
from sqlalchemy.orm import Session
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError

from app.config import settings
from app.db import Asset, AssetVersion, JobStage, ProcessingJob, _engine, serialize_json, utc_now
from app.domain.models import JobStatus, ProcessingStage
from app.domain.stages import OFFLINE_STAGE_ORDER
from app.storage.filesystem import LibraryStorage
from app.worker.broker import log_broker
from app.worker.recovery import RecoveryDecision, classify_failure
from app.worker.scheduler import JobScheduler

CancelCheck = Callable[[], bool]
Heartbeat = Callable[[], None]
StageHandler = Callable[["StageContext"], Sequence[str]]


class StaleCodeRestart(Exception):
    """Raised when the source tree changed under a running worker.

    Caught by the runtime (never by stage error handling): the job keeps
    its checkpoints and the supervisor respawns fresh code. Never raised
    mid-stage — only at stage boundaries, so zero work is ever lost.
    """


def code_fingerprint() -> float:
    """Max mtime of tracked `app/**/*.py` — cheap staleness signal."""
    import os

    root = os.path.join(os.path.dirname(__file__), "..")
    latest = 0.0
    for dirpath, _dirnames, filenames in os.walk(root):
        for name in filenames:
            if name.endswith(".py"):
                try:
                    mtime = os.path.getmtime(os.path.join(dirpath, name))
                except OSError:
                    continue
                if mtime > latest:
                    latest = mtime
    return latest


@dataclass(frozen=True)
class StageContext:
    asset_id: str
    job_id: str
    stage: ProcessingStage
    session: Session
    storage: LibraryStorage
    is_cancel_requested: CancelCheck
    heartbeat: Heartbeat
    previous_outputs: Mapping[ProcessingStage, tuple[str, ...]]
    logger: Callable[[str, str, dict[str, Any] | None], None] | None = None
    progress_updater: Callable[[float, dict[str, Any] | None], None] | None = None

    def log(
        self,
        message: str,
        level: str = "INFO",
        payload: dict[str, Any] | None = None,
    ) -> None:
        if self.logger is not None:
            self.logger(message, level, payload)

    def update_progress(
        self,
        percent: float,
        metrics: dict[str, Any] | None = None,
    ) -> None:
        if self.progress_updater is not None:
            self.progress_updater(percent, metrics)


@dataclass(frozen=True)
class StageResult:
    stage: ProcessingStage
    complete: bool
    outputs: tuple[str, ...] = ()


def historical_stage_medians(session: Session) -> dict[str, float]:
    """Median completed duration per stage across history (seconds).

    Feeds the ETA's "rest of pipeline" allowance: stages that already ran
    on this or earlier jobs predict how long the stages after the current
    one will take. Empty when nothing completed yet — callers treat that
    as zero, never as an error.
    """
    import statistics
    from collections import defaultdict

    try:
        rows = session.execute(
            select(JobStage.stage, JobStage.started_at, JobStage.finished_at).where(
                JobStage.status == "COMPLETED",
                JobStage.started_at.is_not(None),
                JobStage.finished_at.is_not(None),
            )
        ).all()
    except Exception:
        return {}
    buckets: dict[str, list[float]] = defaultdict(list)
    for stage_name, started, finished in rows:
        try:
            start = started if started.tzinfo else started.replace(tzinfo=UTC)
            end = finished if finished.tzinfo else finished.replace(tzinfo=UTC)
            duration = (end - start).total_seconds()
        except Exception:
            continue
        if 0 < duration < 86400:
            buckets[str(stage_name)].append(duration)
    return {name: statistics.median(durations) for name, durations in buckets.items() if durations}


class OfflinePipeline:
    """Durable offline pipeline. Playback code must never invoke this object."""

    stages = OFFLINE_STAGE_ORDER
    lease_seconds = 300
    def __init__(self, handlers: dict[ProcessingStage, StageHandler] | None = None):
        if handlers is None:
            from app.worker.dv_handlers import build_production_handlers

            handlers = build_production_handlers()
        self.handlers = handlers
        self.scheduler = JobScheduler()
        self._last_heartbeat_mono: float = 0.0

    @staticmethod
    def next_stage(current: ProcessingStage) -> ProcessingStage | None:
        try:
            index = OFFLINE_STAGE_ORDER.index(current)
        except ValueError as exc:
            raise ValueError(f"unknown processing stage: {current}") from exc
        return OFFLINE_STAGE_ORDER[index + 1] if index + 1 < len(OFFLINE_STAGE_ORDER) else None

    @staticmethod
    def _progress(stages: Sequence[JobStage]) -> float:
        if not stages:
            return 0.0
        return round(
            sum(stage.progress_percent for stage in stages) / len(stages),
            2,
        )

    @staticmethod
    def _stage_outputs(
        stages: Sequence[JobStage],
    ) -> dict[ProcessingStage, tuple[str, ...]]:
        outputs: dict[ProcessingStage, tuple[str, ...]] = {}
        for stage in stages:
            if stage.status != "COMPLETED":
                continue
            try:
                payload = json.loads(stage.checkpoint_json)
            except json.JSONDecodeError:
                continue
            raw_outputs = payload.get("outputs", [])
            if not isinstance(raw_outputs, list):
                continue
            outputs[ProcessingStage(stage.stage)] = tuple(
                str(output) for output in raw_outputs
            )
        return outputs

    @staticmethod
    def _cancel(session: Session, job: ProcessingJob) -> bool:
        try:
            session.refresh(job, attribute_names=["cancel_requested"])
            return bool(job.cancel_requested)
        except Exception:
            return False

    def _heartbeat(self, job: ProcessingJob) -> None:
        """Durable lease renewal that is completely isolated from the stage session.

        Guarantees:
        1. Throttled to 10 seconds: zero unnecessary DB churn.
        2. Uses its own dedicated engine connection so it never pollutes or rolls back
           the worker's primary SQLAlchemy Session.
        3. 100% thread-safe: background threads (e.g. PySceneDetect ticker) can call it freely.
        4. Retries with backoff on SQLite busy locks; never raises an unhandled exception.
        """
        now_mono = time.monotonic()
        if now_mono - self._last_heartbeat_mono < 10.0:
            return

        now = utc_now()
        lease_expires = now + timedelta(seconds=self.lease_seconds)
        job.lease_expires_at = lease_expires
        job.updated_at = now

        for attempt in range(3):
            try:
                with _engine.begin() as conn:
                    conn.execute(
                        text(
                            "UPDATE processing_jobs SET lease_expires_at = :expires, updated_at = :now WHERE id = :job_id"
                        ),
                        {"expires": lease_expires, "now": now, "job_id": job.id},
                    )
                self._last_heartbeat_mono = now_mono
                return
            except OperationalError as exc:
                if "locked" in str(exc).lower() and attempt < 2:
                    time.sleep(0.5 * (attempt + 1))
                    continue
                log_broker.record_and_publish(
                    job_id=job.id,
                    stage=job.current_stage or "HEARTBEAT",
                    level="WARNING",
                    message=f"Heartbeat lease renewal deferred (attempt {attempt+1}): {exc}",
                )
                break
            except Exception:
                break

    def _fail_job(
        self,
        session: Session,
        job: ProcessingJob,
        message: str,
        decision: RecoveryDecision,
        stage: JobStage | None = None,
    ) -> None:
        if stage is not None:
            self.scheduler.mark_stage_failed(stage, message)
        job.error_message = message[:4000]
        job.status = decision.status.value
        self.scheduler.release_claim(job)
        if not decision.retryable:
            asset = session.get(Asset, job.asset_id)
            if asset is not None:
                asset.state = "FAILED"
                asset.updated_at = utc_now()
        for attempt in range(5):
            try:
                session.commit()
                break
            except OperationalError as exc:
                if "locked" in str(exc).lower() and attempt < 4:
                    time.sleep(0.5 * (attempt + 1))
                    continue
                session.rollback()
                break
            except Exception:
                session.rollback()
                break

    def run_job(
        self,
        session: Session,
        job: ProcessingJob,
        *,
        code_baseline: float | None = None,
    ) -> None:
        if job.status != JobStatus.RUNNING.value:
            raise ValueError("worker job must be RUNNING before execution")

        storage = LibraryStorage(settings.library_root)
        stages = self.scheduler.ensure_stage_records(session, job.id)
        session.commit()
        history = historical_stage_medians(session)
        # Allowance for stages after the current one, refreshed per stage.
        eta_state: dict[str, float] = {"future": 0.0}

        for stage_record in stages:
            if stage_record.status == "COMPLETED":
                continue
            if self._cancel(session, job):
                job.status = JobStatus.CANCELLED.value
                self.scheduler.release_claim(job)
                session.commit()
                return

            # Freshness gate: code edits mid-job must never start another
            # stage on stale logic (it once planned the wrong ladder for an
            # in-flight title). Raises past stage error handling on purpose
            # — checkpoints stand, supervisor respawns, job resumes fresh.
            if code_baseline is not None and code_fingerprint() != code_baseline:
                self.scheduler.release_claim(job)
                job.status = JobStatus.QUEUED.value
                session.commit()
                raise StaleCodeRestart(
                    "worker code changed; exiting for supervisor respawn"
                )

            stage = ProcessingStage(stage_record.stage)
            handler = self.handlers.get(stage)
            if handler is None:
                self._fail_job(
                    session,
                    job,
                    f"no handler registered for {stage.value}",
                    RecoveryDecision(JobStatus.FAILED, False, "missing stage handler"),
                    stage_record,
                )
                return

            self.scheduler.mark_stage_started(stage_record)
            job.current_stage = stage.value
            job.error_message = None
            job.updated_at = utc_now()
            # Refresh the downstream allowance: median history of every
            # stage after this one. Unknown stages contribute zero rather
            # than a guess.
            try:
                position = OFFLINE_STAGE_ORDER.index(stage)
                later = OFFLINE_STAGE_ORDER[position + 1 :]
            except ValueError:
                later = []
            eta_state["future"] = sum(history.get(item.value, 0.0) for item in later)
            session.commit()

            def _stage_logger(msg: str, lvl: str = "INFO", payload: dict | None = None) -> None:
                log_broker.record_and_publish(
                    job_id=job.id,
                    stage=stage.value,
                    level=lvl,
                    message=msg,
                    payload=payload,
                )

            _stage_logger(f"Stage {stage.value} initiated", "INFO")

            total_stages = len(stages)

            def _stage_progress_updater(percent: float, metrics: dict[str, Any] | None = None) -> None:
                clamped = min(100.0, max(0.0, float(percent)))
                stage_record.progress_percent = round(clamped, 1)

                completed_count = sum(1 for s in stages if s.status == "COMPLETED")
                overall = round((completed_count + (clamped / 100.0)) / total_stages * 100.0, 2)
                job.progress_percent = min(99.9, max(0.0, overall))

                # ETA = measured remainder of THIS stage + historical
                # allowance for the stages after it. Worker-computed stage
                # ETAs (VIDEO remaining from live speeds, complexity from
                # scene rate, ...) win when present; otherwise derive from
                # this stage's own elapsed/progress. Heavily damped so the
                # readout glides instead of jumping poll to poll.
                worker_eta: float | None = None
                if metrics:
                    try:
                        candidate = float(metrics.get("eta_seconds") or 0)
                    except (TypeError, ValueError):
                        candidate = 0.0
                    if candidate > 0:
                        worker_eta = candidate
                if worker_eta is not None:
                    stage_eta: float | None = worker_eta
                elif clamped > 0.5 and stage_record.started_at is not None:
                    started = stage_record.started_at
                    aware_start = started if started.tzinfo else started.replace(tzinfo=UTC)
                    stage_elapsed = max(1.0, (utc_now() - aware_start).total_seconds())
                    stage_eta = stage_elapsed / clamped * (100.0 - clamped)
                else:
                    stage_eta = None
                if stage_eta is not None:
                    fresh_eta = max(0, int(stage_eta + eta_state["future"]))
                    previous_eta = job.eta_seconds
                    if previous_eta and previous_eta > 0:
                        job.eta_seconds = max(0, int(previous_eta * 0.8 + fresh_eta * 0.2))
                    else:
                        job.eta_seconds = fresh_eta

                job.updated_at = utc_now()
                self.scheduler.renew_lease(session, job, self.lease_seconds)
                for attempt in range(3):
                    try:
                        session.commit()
                        break
                    except OperationalError as exc:
                        session.rollback()
                        if "locked" in str(exc).lower() and attempt < 2:
                            time.sleep(0.5 * (attempt + 1))
                            stage_record.progress_percent = round(clamped, 1)
                            job.progress_percent = min(99.9, max(0.0, overall))
                            continue
                        break
                    except Exception:
                        session.rollback()
                        break

                payload = dict(metrics or {})
                payload["stage_percent"] = clamped
                payload["overall_percent"] = job.progress_percent
                payload["eta_seconds"] = job.eta_seconds
                if job.created_at:
                    c = job.created_at if job.created_at.tzinfo else job.created_at.replace(tzinfo=UTC)
                    payload["elapsed_seconds"] = max(0, int((utc_now() - c).total_seconds()))

                log_broker.record_and_publish(
                    job_id=job.id,
                    stage=stage.value,
                    level="DEBUG",
                    message=f"[{stage.value}] Progress {clamped:.1f}%",
                    payload=payload,
                )

            try:
                outputs = tuple(
                    str(output)
                    for output in handler(
                        StageContext(
                            asset_id=job.asset_id,
                            job_id=job.id,
                            stage=stage,
                            session=session,
                            storage=storage,
                            is_cancel_requested=lambda: self._cancel(session, job),
                            heartbeat=lambda: self._heartbeat(job),
                            previous_outputs=self._stage_outputs(stages),
                            logger=_stage_logger,
                            progress_updater=_stage_progress_updater,
                        )
                    )
                )
                _stage_logger(f"Stage {stage.value} completed successfully", "SUCCESS")
            except Exception as exc:
                message = str(exc) or exc.__class__.__name__
                try:
                    session.rollback()
                except Exception:
                    pass
                # A user-requested cancel must land as CANCELLED — never as a
                # terminal FAILED (it once flipped the asset to FAILED and
                # forced a manual heal). Check both the message contract from
                # cancellable stages ("... cancelled by user") and the live
                # flag, since either one proves intent. Checkpoints of
                # completed stages stand, so resume/retry continues cleanly.
                cancelled = "cancelled by user" in message.lower() or self._cancel(
                    session, job
                )
                if cancelled:
                    _stage_logger(f"Stage {stage.value} cancelled by user", "WARNING")
                    job.status = JobStatus.CANCELLED.value
                    job.error_message = None
                    self.scheduler.release_claim(job)
                    session.commit()
                    return
                _stage_logger(f"Stage {stage.value} failed: {message}", "ERROR")
                decision = classify_failure(
                    message,
                    job.attempt_count,
                    job.max_attempts,
                )
                self._fail_job(session, job, message, decision, stage_record)
                return

            if self._cancel(session, job):
                job.status = JobStatus.CANCELLED.value
                self.scheduler.release_claim(job)
                session.commit()
                return

            self.scheduler.mark_stage_complete(stage_record)
            stage_record.checkpoint_json = serialize_json({"outputs": outputs})
            job.progress_percent = self._progress(stages)
            if job.progress_percent > 5.0 and job.created_at:
                created = (
                    job.created_at
                    if job.created_at.tzinfo
                    else job.created_at.replace(tzinfo=UTC)
                )
                elapsed = max(1.0, (utc_now() - created).total_seconds())
                rem = 100.0 - job.progress_percent
                job.eta_seconds = max(0, int((elapsed / job.progress_percent) * rem))
            job.updated_at = utc_now()
            self.scheduler.renew_lease(session, job, self.lease_seconds)
            for attempt in range(5):
                try:
                    session.commit()
                    break
                except OperationalError as exc:
                    if "locked" in str(exc).lower() and attempt < 4:
                        time.sleep(1.0)
                        continue
                    raise

        asset = session.get(Asset, job.asset_id)
        version = (
            session.get(AssetVersion, job.asset_version_id)
            if job.asset_version_id
            else None
        )
        published = (
            asset is not None
            and version is not None
            and asset.state == "READY"
            and version.status == "PUBLISHED"
            and storage.published_dir(asset.id, version.version).is_dir()
        )
        if not published:
            self._fail_job(
                session,
                job,
                "publish stage completed without atomic publication",
                RecoveryDecision(JobStatus.FAILED, False, "atomic publication required"),
            )
            return

        job.status = JobStatus.COMPLETED.value
        job.progress_percent = 100.0
        job.eta_seconds = 0
        job.error_message = None
        self.scheduler.release_claim(job)
        for attempt in range(5):
            try:
                session.commit()
                break
            except OperationalError as exc:
                if "locked" in str(exc).lower() and attempt < 4:
                    time.sleep(1.0)
                    continue
                raise
