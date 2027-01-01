from __future__ import annotations

import json
from pathlib import Path

from app.config import settings
from app.db import Asset, AssetVersion, Base, ProcessingJob
from app.domain.models import ProcessingStage
from app.domain.stages import OFFLINE_STAGE_ORDER, REQUIRED_PUBLISH_CONDITIONS
from app.qc.publication import PublicationEvidence
from app.storage import catalog as catalog_api
from app.storage.catalog import publish_asset
from app.storage.filesystem import LibraryStorage
from app.worker.pipeline import OfflinePipeline


def _session(tmp_path: Path):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    engine = create_engine(f"sqlite:///{tmp_path / 'db.sqlite'}")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, expire_on_commit=False)


def _seed_job(session) -> ProcessingJob:
    asset = Asset(id="a", title="A", state="PROCESSING")
    version = AssetVersion(
        id="v",
        asset_id="a",
        version=1,
        source_path="source.mov",
        staging_path="unused",
        source_sha256="abc",
    )
    job = ProcessingJob(
        id="j",
        asset_id="a",
        asset_version_id="v",
        status="RUNNING",
        current_stage=ProcessingStage.INGEST.value,
    )
    session.add_all([asset, version, job])
    session.commit()
    return job


def _handlers():
    handlers = {}
    for stage in OFFLINE_STAGE_ORDER:
        handlers[stage] = lambda _context: ()
    handlers[ProcessingStage.PUBLISH] = lambda _context: ("PUBLISHED",)
    return handlers


def _patch_durable_evidence(monkeypatch) -> None:
    monkeypatch.setattr(
        catalog_api,
        "build_publication_evidence",
        lambda *_args: type(
            "Result",
            (),
            {
                "evidence": PublicationEvidence(
                    True, True, True, True, True, True, True, True, True
                ),
                "failures": (),
            },
        )(),
    )


def test_pipeline_cannot_complete_or_mark_ready_without_atomic_publish(tmp_path: Path) -> None:
    factory = _session(tmp_path)
    with factory() as session:
        job = _seed_job(session)

        OfflinePipeline(_handlers()).run_job(session, job)

        session.refresh(job)
        asset = session.get(Asset, "a")
        assert job.status == "FAILED"
        assert job.error_message == "publish stage completed without atomic publication"
        assert asset is not None
        assert asset.state == "FAILED"
        assert session.query(AssetVersion).filter_by(id="v").one().status == "STAGED"


def test_pipeline_completes_only_after_publish_gateway_promotes_version(
    tmp_path: Path, monkeypatch
) -> None:
    factory = _session(tmp_path)
    storage = LibraryStorage(tmp_path / "library")
    evidence = PublicationEvidence(True, True, True, True, True, True, True, True, True)
    _patch_durable_evidence(monkeypatch)
    original_library_root = settings.library_root
    settings.library_root = storage.library_root
    try:
        with factory() as session:
            job = _seed_job(session)
            handlers = _handlers()

            def publish_handler(_context):
                staged = storage.version_dir("a", 1)
                (staged / "master.m3u8").write_text("#EXTM3U\n", encoding="utf-8")
                publish_asset(
                    session,
                    storage,
                    session.get(Asset, "a"),
                    session.get(AssetVersion, "v"),
                    evidence,
                    "/media/a/master.m3u8",
                    {"resolution": "2160p"},
                )
                return ("PUBLISHED",)

            handlers[ProcessingStage.PUBLISH] = publish_handler
            OfflinePipeline(handlers).run_job(session, job)

            session.refresh(job)
            asset = session.get(Asset, "a")
            version = session.get(AssetVersion, "v")
            assert asset is not None
            assert version is not None
            assert job.status == "COMPLETED"
            assert job.progress_percent == 100.0
            assert asset.state == "READY"
            assert version.status == "PUBLISHED"
            assert version.published_path is not None
            assert Path(version.published_path).joinpath("master.m3u8").is_file()

            payload = json.loads(session.get(Asset, "a").quality_badges_json)
            assert payload["resolution"] == "2160p"
    finally:
        settings.library_root = original_library_root


def test_checkpoint_tokens_do_not_control_publication(tmp_path: Path, monkeypatch) -> None:
    factory = _session(tmp_path)
    storage = LibraryStorage(tmp_path / "library")
    evidence = PublicationEvidence(True, True, True, True, True, True, True, True, True)
    _patch_durable_evidence(monkeypatch)
    original_library_root = settings.library_root
    settings.library_root = storage.library_root
    try:
        with factory() as session:
            job = _seed_job(session)

            def publish_handler(_context):
                staged = storage.version_dir("a", 1)
                staged.mkdir(parents=True, exist_ok=True)
                (staged / "master.m3u8").write_text("#EXTM3U\n", encoding="utf-8")
                publish_asset(
                    session,
                    storage,
                    session.get(Asset, "a"),
                    session.get(AssetVersion, "v"),
                    evidence,
                    "/media/a/master.m3u8",
                    {"resolution": "2160p"},
                )
                return ("PUBLISHED",)

            handlers = _handlers()
            handlers[ProcessingStage.PUBLISH] = publish_handler
            OfflinePipeline(handlers).run_job(session, job)
            assert job.status == "COMPLETED"
            assert session.get(Asset, "a").state == "READY"
            assert not REQUIRED_PUBLISH_CONDITIONS.issubset({"PUBLISHED"})
    finally:
        settings.library_root = original_library_root


def test_stale_code_baseline_aborts_before_any_stage(tmp_path: Path) -> None:
    import pytest

    from app.worker.pipeline import StaleCodeRestart, code_fingerprint

    session_factory = _session(tmp_path)
    with session_factory() as session:
        job = _seed_job(session)
        job.claimed_by = "old-process"
        calls: list[str] = []

        def handler(context) -> tuple[str, ...]:
            calls.append(context.stage.value)
            return ()

        handlers = {stage: handler for stage in OFFLINE_STAGE_ORDER}
        with pytest.raises(StaleCodeRestart):
            OfflinePipeline(handlers).run_job(
                session, job, code_baseline=code_fingerprint() + 10_000.0
            )
        # The new process must be able to reclaim this job immediately.
        assert calls == []
        session.refresh(job)
        assert job.status == "QUEUED"
        assert job.claimed_by is None and job.lease_expires_at is None


def test_progress_costs_and_time_based_eta():
    from types import SimpleNamespace
    from app.worker.progress import Remaining, progress, weights_for
    stages = [SimpleNamespace(stage=name.value, status="PENDING", progress_percent=0)
              for name in OFFLINE_STAGE_ORDER]
    weights = weights_for(stages, {}, 5400)
    for row in stages:
        if row.stage == "VIDEO":
            row.status = "RUNNING"
            break
        row.status = "COMPLETED"
    before = progress(stages, weights)
    row.progress_percent = 50
    assert before < 35 and progress(stages, weights) - before > 25
    estimate = Remaining(10)
    assert estimate.update(1, 0, float("nan")) is None
    assert estimate.update(20, 25, 60) == 70
    assert estimate.update(20, 25, 1000) == 70
    assert estimate.update(30, 30, 50) == 60


def test_corrupt_package_only_rewinds_dependent_stages(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "library_root", tmp_path)
    storage = LibraryStorage(settings.library_root)
    receipt = storage.version_dir("a", 1) / "package" / ".inputs"
    receipt.parent.mkdir()
    receipt.write_text("corrupt")
    with _session(tmp_path)() as session:
        job = _seed_job(session)
        job.attempt_count = 1
        job.max_attempts = 2
        handlers = _handlers()
        def broken(_):
            raise ValueError("Truncated CMAF header")
        handlers[ProcessingStage.QC] = broken
        pipeline = OfflinePipeline(handlers)
        pipeline.run_job(session, job)
        rows = {r.stage: r.status for r in pipeline.scheduler.ensure_stage_records(session, job.id)}
        assert job.status == "QUEUED" and not receipt.exists()
        assert rows["VIDEO"] == rows["AUDIO_DELIVERY"] == "COMPLETED"
        assert rows["PACKAGE"] == rows["QC"] == "PENDING"
        assert pipeline.scheduler.claim_next(session, "test")
        session.refresh(job)
        pipeline.run_job(session, job)
        assert job.status == "FAILED" and job.eta_seconds is None


def test_first_ingest_learns_duration_after_probe_and_does_not_rewind(tmp_path):
    with _session(tmp_path)() as session:
        job = _seed_job(session)
        job.attempt_count = 1
        observations = []
        handlers = _handlers()

        def probe(context):
            session.get(Asset, job.asset_id).duration_seconds = 4.0
            session.commit()
            return ()

        def quality(context):
            for percent in (30, 10, 50):
                context.update_progress(percent, {"eta_seconds": 40})
                observations.append((job.progress_percent, job.eta_seconds))
            raise RuntimeError("End of test")

        handlers[ProcessingStage.PROBE] = probe
        handlers[ProcessingStage.QUALITY_SEARCH] = quality
        OfflinePipeline(handlers).run_job(session, job)
        assert len(observations) == 3
        assert observations[0][0] == observations[1][0] < observations[2][0]
        assert all(40 < eta < 180 for _, eta in observations)
        assert job.eta_seconds is None
