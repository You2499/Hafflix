from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, case, select, update
from sqlalchemy.orm import Session

from app.db import Asset, JobStage, ProcessingJob, utc_now
from app.domain.models import JobStatus, ProcessingStage
from app.domain.stages import OFFLINE_STAGE_ORDER

DEFAULT_LEASE_SECONDS = 300


@dataclass(frozen=True)
class ClaimedJob:
    job_id: str
    asset_id: str
    attempt_count: int


class JobScheduler:
    @staticmethod
    def ensure_stage_records(session: Session, job_id: str) -> list[JobStage]:
        stages = session.scalars(select(JobStage).where(JobStage.job_id == job_id)).all()
        by_stage = {stage.stage: stage for stage in stages}
        for stage in OFFLINE_STAGE_ORDER:
            if stage.value not in by_stage:
                record = JobStage(
                    id=f"{job_id}-{stage.value.lower()}",
                    job_id=job_id,
                    stage=stage.value,
                )
                session.add(record)
                stages.append(record)
        stages.sort(key=lambda item: OFFLINE_STAGE_ORDER.index(ProcessingStage(item.stage)))
        return stages

    def claim_next(
        self,
        session: Session,
        worker_id: str,
        lease_seconds: int = DEFAULT_LEASE_SECONDS,
    ) -> ClaimedJob | None:
        if not worker_id.strip():
            raise ValueError("worker_id must not be blank")
        if lease_seconds < 1:
            raise ValueError("lease_seconds must be positive")

        self.requeue_expired(session)
        now = utc_now()
        lease_expires_at = now + timedelta(seconds=lease_seconds)
        candidate_id = (
            select(ProcessingJob.id)
            .where(
                ProcessingJob.status == JobStatus.QUEUED.value,
                ProcessingJob.cancel_requested.is_(False),
                ProcessingJob.lease_expires_at.is_(None) | (ProcessingJob.lease_expires_at <= now),
            )
            .order_by(ProcessingJob.created_at, ProcessingJob.id)
            .limit(1)
            .scalar_subquery()
        )
        statement = (
            update(ProcessingJob)
            .where(
                ProcessingJob.id == candidate_id,
                ProcessingJob.status == JobStatus.QUEUED.value,
                ProcessingJob.cancel_requested.is_(False),
            )
            .values(
                status=JobStatus.RUNNING.value,
                claimed_by=worker_id,
                lease_expires_at=lease_expires_at,
                eta_seconds=None,
                attempt_count=ProcessingJob.attempt_count + 1,
                updated_at=now,
            )
            .returning(
                ProcessingJob.id,
                ProcessingJob.asset_id,
                ProcessingJob.attempt_count,
            )
        )
        claimed = session.execute(statement).mappings().first()
        if claimed is None:
            session.commit()
            return None
        self.ensure_stage_records(session, claimed["id"])
        session.commit()
        return ClaimedJob(
            job_id=claimed["id"],
            asset_id=claimed["asset_id"],
            attempt_count=claimed["attempt_count"],
        )

    @staticmethod
    def requeue_expired(session: Session) -> int:
        now = utc_now()
        exhausted = and_(ProcessingJob.attempt_count >= ProcessingJob.max_attempts,
                         ProcessingJob.cancel_requested.is_(False))
        reason = "Worker lost its lease and exhausted the retry limit"
        statement = (
            update(ProcessingJob)
            .where(
                ProcessingJob.status == JobStatus.RUNNING.value,
                # A RUNNING job with no live lease is orphaned — either its
                # lease expired, or it was released/crashed before the first
                # renewal. Requeue in both cases; never strand it.
                (
                    ProcessingJob.lease_expires_at.is_(None)
                    | (ProcessingJob.lease_expires_at <= now)
                ),
            )
            .values(
                status=case((exhausted, JobStatus.FAILED.value), else_=JobStatus.QUEUED.value),
                error_message=case((exhausted, reason), else_=ProcessingJob.error_message),
                eta_seconds=None,
                claimed_by=None,
                lease_expires_at=None,
                updated_at=now,
            )
        )
        expired = session.execute(statement.returning(
            ProcessingJob.id, ProcessingJob.asset_id, ProcessingJob.status
        )).all()
        for job_id, asset_id, new_status in expired:
            if new_status == JobStatus.FAILED.value:
                session.execute(update(JobStage).where(
                    JobStage.job_id == job_id, JobStage.status == "RUNNING",
                ).values(status="FAILED", error_message=reason, finished_at=now))
                session.execute(update(Asset).where(
                    Asset.id == asset_id, Asset.state == "PROCESSING", Asset.master_manifest_url.is_(None),
                ).values(state="FAILED", updated_at=now))
        cancelled = update(ProcessingJob).where(
            ProcessingJob.status == JobStatus.QUEUED.value,
            ProcessingJob.cancel_requested.is_(True),
        ).values(status=JobStatus.CANCELLED.value, updated_at=now)
        session.execute(cancelled)
        return len(expired)

    @staticmethod
    def renew_lease(session: Session, job: ProcessingJob, lease_seconds: int) -> None:
        if lease_seconds < 1:
            raise ValueError("lease_seconds must be positive")
        now = utc_now()
        job.lease_expires_at = now + timedelta(seconds=lease_seconds)
        job.updated_at = now

    @staticmethod
    def release_claim(job: ProcessingJob) -> None:
        if job.status != JobStatus.COMPLETED.value:
            job.eta_seconds = None
        job.claimed_by = None
        job.lease_expires_at = None
        job.updated_at = utc_now()

    @staticmethod
    def mark_stage_started(stage: JobStage) -> None:
        stage.status = "RUNNING"
        stage.progress_percent = 0.0
        stage.started_at = datetime.now(UTC)
        stage.finished_at = None
        stage.error_message = None

    @staticmethod
    def mark_stage_complete(stage: JobStage) -> None:
        stage.status = "COMPLETED"
        stage.progress_percent = 100.0
        stage.finished_at = datetime.now(UTC)
        stage.error_message = None

    @staticmethod
    def mark_stage_failed(stage: JobStage, message: str) -> None:
        stage.status = "FAILED"
        stage.error_message = message[:4000]
        stage.finished_at = datetime.now(UTC)
