from __future__ import annotations

from datetime import timedelta
from pathlib import Path

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.config import settings
from app.db import Asset, AssetVersion, Base, JobStage, ProcessingJob, utc_now
from app.domain.models import JobStatus, ProcessingStage
from app.domain.stages import OFFLINE_STAGE_ORDER
from app.storage.filesystem import LibraryStorage
from app.worker.pipeline import OfflinePipeline, StageContext
from app.worker.recovery import classify_failure
from app.worker.scheduler import JobScheduler


def test_failure_classification_respects_retry_limit() -> None:
    assert classify_failure("temporary resource busy", 1, 3).retryable is True
    assert classify_failure("temporary resource busy", 3, 3).status is JobStatus.FAILED
    assert classify_failure("invalid source", 1, 3).retryable is False


def test_scheduler_claims_oldest_job_atomically(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'jobs.db'}")
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    with session_factory() as session:
        session.add_all(
            [
                Asset(id="a1", title="A1", state="PROCESSING"),
                Asset(id="a2", title="A2", state="PROCESSING"),
                ProcessingJob(
                    id="j1", asset_id="a1", status="QUEUED", current_stage="INGEST"
                ),
                ProcessingJob(
                    id="j2", asset_id="a2", status="QUEUED", current_stage="INGEST"
                ),
            ]
        )
        session.commit()
        claimed = JobScheduler().claim_next(session, "worker-a")
        assert claimed is not None
        assert claimed.job_id == "j1"
        assert claimed.attempt_count == 1
        assert session.get(ProcessingJob, "j1").claimed_by == "worker-a"
        assert session.get(ProcessingJob, "j1").lease_expires_at is not None
        assert session.scalars(select(JobStage).where(JobStage.job_id == "j1")).all()
        second = JobScheduler().claim_next(session, "worker-b")
        assert second is not None
        assert second.job_id == "j2"


def test_scheduler_does_not_claim_cancelled_queue_entry(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'jobs.db'}")
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    with session_factory() as session:
        session.add(Asset(id="a", title="A", state="PROCESSING"))
        session.add(
            ProcessingJob(
                id="j",
                asset_id="a",
                status="QUEUED",
                current_stage="INGEST",
                cancel_requested=True,
            )
        )
        session.commit()
        assert JobScheduler().claim_next(session, "worker") is None
        assert session.get(ProcessingJob, "j").status == JobStatus.CANCELLED.value


def test_scheduler_requeues_expired_lease(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'jobs.db'}")
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    with session_factory() as session:
        session.add(Asset(id="a", title="A", state="PROCESSING"))
        session.add(
            ProcessingJob(
                id="j",
                asset_id="a",
                status="RUNNING",
                current_stage="INGEST",
                claimed_by="dead-worker",
                lease_expires_at=utc_now() - timedelta(seconds=1),
            )
        )
        session.commit()
        assert JobScheduler().requeue_expired(session) == 1
        session.commit()
        job = session.get(ProcessingJob, "j")
        assert job.status == JobStatus.QUEUED.value
        assert job.claimed_by is None
        assert job.lease_expires_at is None


def test_pipeline_resumes_completed_stage_and_persists_checkpoint(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'jobs.db'}")
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    calls: list[str] = []
    original_library_root = settings.library_root
    settings.library_root = tmp_path / "library"
    try:
        with session_factory() as session:
            storage = LibraryStorage(settings.library_root)
            staged = storage.version_dir("a", 1)
            published = storage.published_dir("a", 1)
            session.add(Asset(id="a", title="A", state="PROCESSING"))
            version = AssetVersion(
                id="v",
                asset_id="a",
                version=1,
                source_path="x",
                staging_path=str(staged),
                source_sha256="abc",
            )
            job = ProcessingJob(
                id="j",
                asset_id="a",
                asset_version_id="v",
                status="RUNNING",
                current_stage="INGEST",
                attempt_count=1,
                claimed_by="worker",
            )
            session.add_all([version, job])
            session.flush()
            stages = JobScheduler().ensure_stage_records(session, job.id)
            first = stages[0]
            first.status = "COMPLETED"
            first.progress_percent = 100.0
            first.checkpoint_json = '{"outputs":[]}'
            session.commit()

            def handler(context: StageContext) -> tuple[str, ...]:
                calls.append(context.stage.value)
                if context.stage is ProcessingStage.PUBLISH:
                    published.mkdir(parents=True, exist_ok=True)
                    asset = session.get(Asset, "a")
                    published_version = session.get(AssetVersion, "v")
                    assert asset is not None
                    assert published_version is not None
                    asset.state = "READY"
                    published_version.status = "PUBLISHED"
                    return ("PUBLISHED",)
                return ()

            OfflinePipeline({stage: handler for stage in ProcessingStage}).run_job(
                session, job
            )
            assert job.status == JobStatus.COMPLETED.value
            assert job.progress_percent == 100.0
            assert job.claimed_by is None
            assert calls == [stage.value for stage in OFFLINE_STAGE_ORDER[1:]]
            completed = session.get(JobStage, first.id)
            assert completed is not None
            assert completed.checkpoint_json == '{"outputs":[]}'
            assert session.get(Asset, "a").state == "READY"
            assert session.get(AssetVersion, "v").status == "PUBLISHED"
    finally:
        settings.library_root = original_library_root


def test_pipeline_refuses_ready_without_publish(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'jobs.db'}")
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine, expire_on_commit=False)

    def handler(_context: StageContext) -> tuple[str, ...]:
        return ("PUBLISHED",)

    handlers = {stage: handler for stage in ProcessingStage}
    with session_factory() as session:
        session.add(Asset(id="a", title="A", state="PROCESSING"))
        job = ProcessingJob(
            id="j",
            asset_id="a",
            status="RUNNING",
            current_stage="INGEST",
            attempt_count=1,
            claimed_by="worker",
        )
        session.add(job)
        session.commit()
        OfflinePipeline(handlers).run_job(session, job)
        assert job.status == JobStatus.FAILED.value
        assert job.error_message == "publish stage completed without atomic publication"
        assert session.get(Asset, "a").state == "FAILED"


def test_expired_leases_cannot_restart_forever(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'expired.db'}")
    Base.metadata.create_all(engine)
    with sessionmaker(bind=engine)() as session:
        session.add(Asset(id="a", title="A", state="READY", master_manifest_url="/live.m3u8"))
        session.add(ProcessingJob(id="j", asset_id="a", status="RUNNING", current_stage="VIDEO",
                                  claimed_by="crashed", attempt_count=3, max_attempts=3,
                                  lease_expires_at=utc_now() - timedelta(seconds=1)))
        session.commit()
        assert JobScheduler().claim_next(session, "next") is None
        assert session.get(ProcessingJob, "j").status == "FAILED"
        assert session.get(Asset, "a").state == "READY"
