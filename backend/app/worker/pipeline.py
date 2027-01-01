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
from app.db import job_elapsed_seconds, Asset, AssetVersion, JobStage, ProcessingJob, _engine, serialize_json, utc_now
from app.domain.models import JobStatus, ProcessingStage
from app.domain.stages import OFFLINE_STAGE_ORDER
from app.storage.filesystem import LibraryStorage
from app.worker.broker import log_broker
from app.worker.progress import SCALED, Remaining, weights_for, progress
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


def historical_stage_medians(session: Session, seconds: float | None = None) -> dict[str, float]:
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
            select(JobStage.stage, JobStage.started_at, JobStage.finished_at, Asset.duration_seconds)
            .join(ProcessingJob, ProcessingJob.id == JobStage.job_id)
            .join(Asset, Asset.id == ProcessingJob.asset_id)
            .where(
                JobStage.status == "COMPLETED",
                JobStage.started_at.is_not(None),
                JobStage.finished_at.is_not(None),
            )
            .order_by(JobStage.finished_at.desc()).limit(1000)
        ).all()
    except Exception:
        return {}
    buckets: dict[str, list[float]] = defaultdict(list)
    for stage_name, started, finished, length in rows:
        try:
            start = started if started.tzinfo else started.replace(tzinfo=UTC)
            end = finished if finished.tzinfo else finished.replace(tzinfo=UTC)
            duration = (end - start).total_seconds()
        except Exception:
            continue
        if 0 < duration < 86400:
            if seconds and length and stage_name in SCALED:
                if min(seconds, length) < 30 and max(seconds, length) >= 30:
                    continue
                duration *= seconds / length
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
        if decision.retryable:
            if decision.delay_seconds:
                job.lease_expires_at = utc_now() + timedelta(seconds=decision.delay_seconds)
            version = session.get(AssetVersion, job.asset_version_id) if job.asset_version_id else None
            if decision.repair_from and version and version.status != "PUBLISHED":
                if decision.repair_from == "PACKAGE":
                    root = LibraryStorage(settings.library_root).staged_version_dir(job.asset_id, version.version)
                    (root / "package" / ".inputs").unlink(missing_ok=True)
                rewind = False
                for row in self.scheduler.ensure_stage_records(session, job.id):
                    rewind |= row.stage == decision.repair_from
                    if rewind:
                        row.status, row.progress_percent = "PENDING", 0
                        row.started_at = row.finished_at = None
                        row.checkpoint_json = "{}"
        if not decision.retryable:
            asset = session.get(Asset, job.asset_id)
            if asset is not None and not asset.master_manifest_url and asset.state != "READY":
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
        # Only the production media handlers use these receipts. Old jobs
        # must never skip a changed plan or carry a browser pass into a new build.
        version = session.get(AssetVersion, job.asset_version_id) if job.asset_version_id else None
        identities = {}
        from app.worker.dv_handlers import DolbyVisionProductionHandlers
        owner = getattr(self.handlers.get(ProcessingStage.VIDEO), "__self__", None)
        if isinstance(owner, DolbyVisionProductionHandlers) and version and version.status != "PUBLISHED":
            from app.qc.identity import digest, encode_identity, player_identity, stamp, APP
            from pathlib import Path
            source = Path(version.source_path)
            origin = digest(version.source_sha256, stamp(source) if source.is_file() else None)
            identities["INTEGRITY"] = origin
            from app.db import VideoRendition, AudioRendition
            from app.package.incremental import PLAYLIST, packaged_track
            root = storage.staged_version_dir(job.asset_id, version.version)
            broken = set()
            for model, label in ((VideoRendition, "VIDEO"), (AudioRendition, "AUDIO_DELIVERY")):
                if any(row.stage == label and row.status == "COMPLETED" for row in stages):
                    records = list(session.scalars(select(model).where(model.asset_version_id == version.id)))
                    if not records or any(
                        not r.ready or not Path(r.path).is_file() or not Path(r.path).stat().st_size
                        or (Path(r.path).name == PLAYLIST and not packaged_track(root, r, version.source_sha256))
                        for r in records
                    ):
                        broken.add(label)
            from app.qc.identity import package_intact
            if not package_intact(root / "package"):
                broken.add("PACKAGE")
            identities["SCENES"] = digest(origin, encode_identity())
            identities["PACKAGE"] = digest(settings.segment_duration_seconds, *(
                path.read_bytes() for path in sorted([*(APP / "package").glob("*.py"),
                *(APP / "qc").glob("*.py"), APP / "worker/dv_handlers.py", APP / "worker/handlers.py"])
            ))
            identities["BROWSER_QUALIFICATION"] = player_identity()
            if not (root / "thumbnails" / "thumbs.vtt").is_file() or not any(
                (root / "thumbnails").glob("thumb-atlas*.webp")
            ):
                broken.add("THUMBNAILS")
            stale = False
            for checkpoint in stages:
                if checkpoint.status == "COMPLETED":
                    stale |= checkpoint.stage in broken
                    try:
                        saved = json.loads(checkpoint.checkpoint_json or "{}")
                        stale |= not isinstance(saved, dict) or not isinstance(saved.get("outputs"), list)
                        if checkpoint.stage in identities and not stale:
                            stale |= saved.get("identity") != identities[checkpoint.stage]
                    except (ValueError, TypeError):
                        stale = True
                if stale:
                    checkpoint.status = "PENDING"
                    checkpoint.progress_percent = 0
                    checkpoint.finished_at = checkpoint.started_at = None
                    checkpoint.checkpoint_json = "{}"
        session.commit()
        asset = session.get(Asset, job.asset_id)
        seconds = asset.duration_seconds if asset else None
        history = historical_stage_medians(session, seconds)
        weights = weights_for(stages, history, seconds)
        job.eta_seconds = None
        job.progress_percent = progress(stages, weights)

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
            future = sum(weights[row.stage] for row in stages
                         if row.status != "COMPLETED" and row is not stage_record)
            clock = Remaining(future)
            job.progress_percent = max(job.progress_percent, progress(stages, weights))
            stage_start = time.monotonic()
            if seconds and (stage.value in history or job.eta_seconds is not None):
                job.eta_seconds = max(1, round(future + weights[stage.value]))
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

            def _stage_progress_updater(percent: float, metrics: dict[str, Any] | None = None) -> None:
                clamped = min(99.9, max(stage_record.progress_percent, round(float(percent), 1)))
                stage_record.progress_percent = clamped
                overall = max(job.progress_percent, progress(stages, weights))
                job.progress_percent = overall
                eta = clock.update(time.monotonic() - stage_start, 100 if percent >= 100 else clamped,
                                   (metrics or {}).get("eta_seconds"))
                if eta is not None and seconds:
                    job.eta_seconds = eta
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
                            job.progress_percent = overall
                            job.eta_seconds = eta
                            self.scheduler.renew_lease(session, job, self.lease_seconds)
                            continue
                        break
                    except Exception:
                        session.rollback()
                        break

                payload = dict(metrics or {})
                payload["stage_percent"] = clamped
                if stage == ProcessingStage.VIDEO:
                    # Explicit rough warm-up range, not a statistical confidence interval.
                    warming = time.monotonic() - stage_start < 120 and clamped < 99
                    remaining = max(0, (job.eta_seconds or 0) - future)
                    payload["eta_range"] = (
                        [round(future + 0.75 * remaining), round(future + 1.25 * remaining)]
                        if warming and remaining >= 60 else None
                    )
                payload["overall_percent"] = job.progress_percent
                payload["eta_seconds"] = job.eta_seconds
                job.stages = stages
                payload["elapsed_seconds"] = job_elapsed_seconds(job)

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
                    job.max_attempts, stage.value,
                )
                _stage_logger(f"Recovery: {decision.reason} (attempt {job.attempt_count}/{job.max_attempts}, "
                              f"delay {decision.delay_seconds}s)", "WARNING")
                self._fail_job(session, job, message, decision, stage_record)
                return

            if self._cancel(session, job):
                job.status = JobStatus.CANCELLED.value
                self.scheduler.release_claim(job)
                session.commit()
                return

            self.scheduler.mark_stage_complete(stage_record)
            stage_record.checkpoint_json = serialize_json({"outputs": outputs, "identity": identities.get(stage_record.stage)})
            if stage == ProcessingStage.PROBE and asset and asset.duration_seconds != seconds:
                seconds = asset.duration_seconds
                history = historical_stage_medians(session, seconds)
                weights = weights_for(stages, history, seconds)
                future = sum(weights[r.stage] for r in stages if r.status != "COMPLETED")
            job.progress_percent = max(job.progress_percent, progress(stages, weights))
            job.eta_seconds = max(1, round(future)) if job.eta_seconds is not None else None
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
