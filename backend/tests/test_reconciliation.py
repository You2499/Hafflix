from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db import Asset, AssetVersion, Base, ProcessingJob
from app.qc.publication import PublicationEvidence
from app.storage import catalog as catalog_api
from app.storage.catalog import publish_asset
from app.storage.filesystem import LibraryStorage
from app.worker.reconciliation import reconcile_publication_intents


def _evidence() -> PublicationEvidence:
    return PublicationEvidence(True, True, True, True, True, True, True, True, True)


def _session(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'db.sqlite'}")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, expire_on_commit=False)


def _asset_version_job(session, tmp_path: Path, status: str = "RUNNING"):
    asset = Asset(id="asset-1", title="Recovery Test", state="PROCESSING")
    version = AssetVersion(
        id="version-1",
        asset_id=asset.id,
        version=1,
        source_path="/source/video.mov",
        staging_path=str(tmp_path / "library"),
        source_sha256="a" * 64,
    )
    job = ProcessingJob(
        id="job-1",
        asset_id=asset.id,
        asset_version_id=version.id,
        status=status,
        current_stage="PUBLISH",
        attempt_count=1,
        max_attempts=3,
    )
    session.add_all([asset, version, job])
    session.commit()
    return asset, version, job


def _intent(storage: LibraryStorage, job: ProcessingJob) -> None:
    storage.write_publication_intent(
        "asset-1",
        1,
        {
            "asset_id": "asset-1",
            "asset_version_id": "version-1",
            "version": 1,
            "job_id": job.id,
            "manifest_url": "/media/asset-1/master.m3u8",
            "quality_badges": {"resolution": "1080p"},
            "evidence": {"qc_pass": True, "browser_qualification_pass": True},
            "status": "PREPARED",
            "created_at": datetime.now(UTC).isoformat(),
        },
    )


def test_publish_asset_cleans_intent_after_success(tmp_path: Path, monkeypatch) -> None:
    factory = _session(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    monkeypatch.setattr(
        catalog_api,
        "build_publication_evidence",
        lambda *_args: type(
            "Result", (), {"evidence": _evidence(), "failures": ()}
        )(),
    )
    with factory() as session:
        asset, version, job = _asset_version_job(session, tmp_path)
        staged = storage.version_dir(asset.id, version.version)
        (staged / "master.m3u8").write_text("#EXTM3U\n", encoding="utf-8")

        publish_asset(
            session,
            storage,
            asset,
            version,
            _evidence(),
            "/media/asset-1/master.m3u8",
            {"resolution": "1080p"},
        )

        assert asset.state == "READY"
        assert version.status == "PUBLISHED"
        assert job.status == "COMPLETED"
        assert storage.list_publication_intents() == []


def test_reconcile_repairs_database_after_filesystem_publish(tmp_path: Path) -> None:
    factory = _session(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    with factory() as session:
        asset, version, job = _asset_version_job(session, tmp_path)
        published = storage.published_dir(asset.id, version.version)
        published.mkdir(parents=True)
        (published / "master.m3u8").write_text("#EXTM3U\n", encoding="utf-8")
        _intent(storage, job)

        report = reconcile_publication_intents(session, storage)

        assert report.repaired_publications == 1
        assert asset.state == "READY"
        assert version.status == "PUBLISHED"
        assert version.published_path == str(published)
        assert job.status == "COMPLETED"
        assert job.lease_expires_at is None
        assert storage.list_publication_intents() == []


def test_reconcile_requeues_interrupted_publish_before_rename(tmp_path: Path) -> None:
    factory = _session(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    with factory() as session:
        asset, version, job = _asset_version_job(session, tmp_path)
        job.lease_expires_at = datetime.now(UTC) - timedelta(seconds=1)
        session.commit()
        storage.version_dir(asset.id, version.version)
        _intent(storage, job)

        report = reconcile_publication_intents(session, storage)

        session.refresh(job)
        assert report.requeued_jobs == 1
        assert job.status == "QUEUED"
        assert job.current_stage == "PUBLISH"
        assert job.claimed_by is None
        assert job.lease_expires_at is None
        assert asset.state == "PROCESSING"
        assert storage.publication_intent_path(asset.id, version.version).is_file()


def test_reconcile_marks_unrecoverable_intent_failed(tmp_path: Path) -> None:
    factory = _session(tmp_path)
    storage = LibraryStorage(tmp_path / "library")
    with factory() as session:
        asset, _, job = _asset_version_job(session, tmp_path)
        _intent(storage, job)

        report = reconcile_publication_intents(session, storage)

        session.refresh(job)
        session.refresh(asset)
        assert report.failed_intents == 1
        assert job.status == "FAILED"
        assert asset.state == "FAILED"
        assert storage.list_publication_intents() == []
