from __future__ import annotations

from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.db import Asset, AssetVersion, Base, JobStage, ProcessingJob
from app.domain.models import JobStatus, ProcessingStage
from app.worker.pipeline import OfflinePipeline, StageContext
from app.worker.runtime import WorkerRuntime


def _session_factory(tmp_path: Path) -> sessionmaker[Session]:
    engine = create_engine(f"sqlite:///{tmp_path / 'worker.db'}")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, expire_on_commit=False)


def _seed_job(session: Session) -> ProcessingJob:
    asset = Asset(id="asset-1", title="Test asset", state="PROCESSING")
    version = AssetVersion(
        id="version-1",
        asset_id=asset.id,
        version=1,
        source_path="/source/input.mkv",
        staging_path="/stage/asset-1",
        source_sha256="a" * 64,
    )
    job = ProcessingJob(
        id="job-1",
        asset_id=asset.id,
        asset_version_id=version.id,
        status=JobStatus.QUEUED.value,
        current_stage=ProcessingStage.INGEST.value,
    )
    session.add_all([asset, version, job])
    session.commit()
    return job


def test_pipeline_exposes_completed_outputs_to_resume_handler(tmp_path: Path) -> None:
    session_factory = _session_factory(tmp_path)
    seen: dict[str, tuple[str, ...]] = {}

    def probe(context: StageContext) -> tuple[str, ...]:
        seen.update({stage.value: outputs for stage, outputs in context.previous_outputs.items()})
        assert context.stage is ProcessingStage.PROBE
        return ("PROBE_COMPLETE",)

    with session_factory() as session:
        job = _seed_job(session)
        job.status = JobStatus.RUNNING.value
        stage = JobStage(
            id="job-1-ingest",
            job_id=job.id,
            stage=ProcessingStage.INGEST.value,
            status="COMPLETED",
            progress_percent=100.0,
            checkpoint_json='{"outputs":["SOURCE_STAGED"]}',
        )
        session.add(stage)
        session.commit()

        OfflinePipeline({ProcessingStage.PROBE: probe}).run_job(session, job)

    assert seen == {"INGEST": ("SOURCE_STAGED",)}


def test_worker_runtime_claims_and_runs_one_job(tmp_path: Path) -> None:
    session_factory = _session_factory(tmp_path)
    with session_factory() as session:
        _seed_job(session)

    class FakePipeline:
        lease_seconds = 60

        def __init__(self) -> None:
            self.scheduler = self

        def claim_next(self, session: Session, worker_id: str, lease_seconds: int):
            from app.worker.scheduler import JobScheduler

            return JobScheduler().claim_next(session, worker_id, lease_seconds)

        def run_job(self, session: Session, job: ProcessingJob, *, code_baseline: float | None) -> None:
            assert code_baseline == 123.0
            job.status = JobStatus.COMPLETED.value
            session.commit()

    pipeline = FakePipeline()
    runtime = WorkerRuntime(
        session_factory=session_factory,
        pipeline_factory=lambda: pipeline,
        worker_id="worker-test",
    )

    result = runtime.run_once(code_baseline=123.0)

    assert result.claimed is not None
    assert result.claimed.job_id == "job-1"
    assert result.completed is True
    with session_factory() as session:
        job = session.get(ProcessingJob, "job-1")
        assert job is not None
        assert job.status == JobStatus.COMPLETED.value

def test_active_or_published_jobs_cannot_be_requeued(tmp_path, monkeypatch):
    from fastapi import HTTPException
    import pytest
    from app.api import processing
    factory = _session_factory(tmp_path)
    monkeypatch.setattr(processing, "SessionLocal", factory)
    for state in ["QUEUED", "RUNNING", "COMPLETED"]:
        with factory() as session:
            job = session.get(ProcessingJob, "job-1") or _seed_job(session)
            job.status = state
            session.commit()
        with pytest.raises(HTTPException) as rejected:
            processing.retry_processing_job("job-1")
        assert rejected.value.status_code == 409


def test_delayed_retry_does_not_spin(tmp_path):
    from app.worker.scheduler import JobScheduler
    from app.db import utc_now
    from datetime import timedelta
    from app.worker.recovery import classify_failure

    decision = classify_failure("No space left on device", 1, 3, "PACKAGE")
    assert decision.retryable and decision.delay_seconds == 300
    assert not classify_failure("VideoToolbox unsupported input", 1, 3, "VIDEO").retryable
    with _session_factory(tmp_path)() as session:
        job = _seed_job(session)
        job.lease_expires_at = utc_now() + timedelta(seconds=decision.delay_seconds)
        session.commit()
        assert JobScheduler().claim_next(session, "test") is None
        job.lease_expires_at = utc_now() - timedelta(seconds=1)
        session.commit()
        assert JobScheduler().claim_next(session, "test")
