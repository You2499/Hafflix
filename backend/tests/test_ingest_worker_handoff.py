from __future__ import annotations

from io import BytesIO
from pathlib import Path

from fastapi import UploadFile
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.api import ingest as ingest_api
from app.config import settings
from app.db import Asset, Base, JobStage, ProcessingJob
from app.domain.models import ProcessingStage
from app.worker.pipeline import OfflinePipeline, StageContext
from app.worker.runtime import WorkerRuntime


def test_ingest_creates_durable_job_for_worker_handoff(tmp_path: Path, monkeypatch) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'cinema.db'}")
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    Base.metadata.create_all(engine)

    original_library_root = settings.library_root
    settings.library_root = tmp_path / "library"
    monkeypatch.setattr(ingest_api, "SessionLocal", factory)
    try:
        upload = UploadFile(filename="wedding.mp4", file=BytesIO(b"fixture-video"))
        result = ingest_api.ingest("Wedding", upload)

        with factory() as session:
            job = session.get(ProcessingJob, result["job_id"])
            assert job is not None
            assert job.asset_id == result["asset_id"]
            assert job.status == "QUEUED"
            assert job.current_stage == ProcessingStage.INGEST.value
            assert session.get(Asset, result["asset_id"]).state == "PROCESSING"

        calls: list[ProcessingStage] = []

        def handler(context: StageContext) -> tuple[str, ...]:
            calls.append(context.stage)
            return ()

        pipeline = OfflinePipeline({stage: handler for stage in ProcessingStage})
        runtime = WorkerRuntime(factory, lambda: pipeline, "worker-test")
        run = runtime.run_once()

        assert run.claimed is not None
        assert run.claimed.job_id == result["job_id"]
        assert run.completed is False
        assert calls == list(ProcessingStage)

        with factory() as session:
            job = session.get(ProcessingJob, result["job_id"])
            assert job is not None
            assert job.status == "FAILED"
            assert "publish stage completed without atomic publication" in (
                job.error_message or ""
            )
            assert job.claimed_by is None
            assert session.get(Asset, result["asset_id"]).state == "FAILED"
            stages = session.scalars(
                select(JobStage).where(JobStage.job_id == result["job_id"])
            ).all()
            assert len(stages) == len(ProcessingStage)
    finally:
        settings.library_root = original_library_root
