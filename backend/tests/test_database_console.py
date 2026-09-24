"""Safety tests for the /api/v3/database console.

Covers the Database Tab contract:
* A healthy published title (published dir exists, ingest source + version
  staging reclaimed by the pipeline) is NEVER flagged as orphaned and is
  NEVER deleted by the orphan cleanup — this is the "do not delete my movie"
  guarantee.
* A published version whose published directory is gone IS orphaned.
* An unpublished version whose staging directory is gone IS orphaned.
* Per-asset storage figures report real bytes on disk, not 0.
* DELETE /jobs/failed is reachable (not shadowed by /jobs/{job_id}).
"""

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker

from app.api import database as database_api
from app.config import settings
from app.db import (
    Asset,
    AssetVersion,
    Base,
    JobLog,
    JobStage,
    ProcessingJob,
)
from app.storage.filesystem import LibraryStorage


def _create_db(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'test.db'}")

    @event.listens_for(engine, "connect")
    def _set_fk(dbapi_con, _con_record):
        cursor = dbapi_con.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, expire_on_commit=False)


def _seed_healthy_movie(factory, storage: LibraryStorage, asset_id: str = "tony", title: str = "Tony"):
    """Seed a PUBLISHED asset exactly like a real post-publish title.

    Mirrors production reality: ``LibraryStorage.publish`` renames the
    version ``.staging`` dir to ``published``, and the PUBLISH handler
    deletes the ingest ``source-*.mkv``. Both transient paths are gone,
    the published output (72 GB in prod, bytes here) is intact.
    """
    published_dir = storage.published_dir(asset_id, 1)
    published_dir.mkdir(parents=True, exist_ok=True)
    chunk = published_dir / "chunk.m4s"
    chunk.write_bytes(b"x" * 4096)

    # Transient paths the pipeline reclaims — deliberately NOT created.
    missing_source = storage.staging_dir(asset_id) / "source-abc123.mkv"
    missing_staging = storage.staged_version_dir(asset_id, 1)

    with factory() as session:
        session.add(Asset(id=asset_id, title=title, state="READY"))
        session.add(
            AssetVersion(
                id=f"{asset_id}-v1",
                asset_id=asset_id,
                version=1,
                source_path=str(missing_source),
                staging_path=str(missing_staging),
                published_path=str(published_dir),
                source_sha256="abc123",
                status="PUBLISHED",
            )
        )
        session.add(
            ProcessingJob(
                id=f"{asset_id}-job",
                asset_id=asset_id,
                asset_version_id=f"{asset_id}-v1",
                status="COMPLETED",
                current_stage="PUBLISH",
                progress_percent=100.0,
            )
        )
        session.commit()
    return published_dir


def test_healthy_published_title_is_not_orphaned(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    factory = _create_db(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    monkeypatch.setattr(database_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", library_root)
    _seed_healthy_movie(factory, storage)

    result = database_api.scan_orphaned_records()

    assert result["orphans_found"] == 0
    assert result["orphans"] == []
    # The reclaimed source is surfaced as info, never as an orphan.
    assert len(result["warnings"]) == 1
    assert result["warnings"][0]["type"] == "source_reclaimed"
    assert result["warnings"][0]["asset_title"] == "Tony"


def test_clean_never_deletes_playable_movie(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    factory = _create_db(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    monkeypatch.setattr(database_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", library_root)
    _seed_healthy_movie(factory, storage)

    result = database_api.clean_orphaned_records()

    assert result["purged_assets_count"] == 0
    assert result["purged_jobs_count"] == 0
    assert result["purged_versions"] == []
    # Nothing broken, nothing to spare: Tony simply isn't touched at all.
    assert result["skipped_healthy_assets"] == []
    with factory() as session:
        assert session.get(Asset, "tony") is not None
        assert session.get(AssetVersion, "tony-v1") is not None
        assert session.get(ProcessingJob, "tony-job") is not None


def test_published_output_missing_is_orphaned_and_cleaned(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    factory = _create_db(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    monkeypatch.setattr(database_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", library_root)
    published_dir = _seed_healthy_movie(factory, storage, asset_id="gone", title="Gone")

    # Simulate disk loss of the finished files only.
    import shutil

    shutil.rmtree(published_dir)

    scan = database_api.scan_orphaned_records()
    assert scan["orphans_found"] == 1
    assert scan["orphans"][0]["reason"] == "published_missing"
    assert scan["orphans"][0]["asset_title"] == "Gone"

    # Scoped clean removes just this asset's broken rows.
    result = database_api.clean_orphaned_records(asset_id="gone")
    assert result["purged_assets_count"] == 1
    assert result["purged_assets"] == ["Gone"]
    with factory() as session:
        assert session.get(Asset, "gone") is None
        assert session.scalar(select(ProcessingJob).where(ProcessingJob.asset_id == "gone")) is None


def test_unpublished_version_with_lost_staging_is_orphaned(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    factory = _create_db(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    monkeypatch.setattr(database_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", library_root)

    # Never-published version whose staging dir was wiped mid-processing.
    with factory() as session:
        session.add(Asset(id="stuck", title="Stuck", state="PROCESSING"))
        session.add(
            AssetVersion(
                id="stuck-v1",
                asset_id="stuck",
                version=1,
                source_path=str(library_root / "staging" / "stuck" / "source-x.mkv"),
                staging_path=str(library_root / "assets" / "stuck" / "versions" / "v001" / ".staging"),
                published_path=None,
                source_sha256="xxx",
                status="STAGED",
            )
        )
        session.commit()

    scan = database_api.scan_orphaned_records()
    assert scan["orphans_found"] == 1
    assert scan["orphans"][0]["reason"] == "staging_missing"

    result = database_api.clean_orphaned_records()
    assert result["purged_assets_count"] == 1
    with factory() as session:
        assert session.get(Asset, "stuck") is None


def test_unpublished_version_with_intact_staging_is_not_orphaned(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    factory = _create_db(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    monkeypatch.setattr(database_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", library_root)

    staging = storage.version_dir("wip", 1)
    (staging / "probe.json").write_bytes(b"{}")
    with factory() as session:
        session.add(Asset(id="wip", title="Wip", state="PROCESSING"))
        session.add(
            AssetVersion(
                id="wip-v1",
                asset_id="wip",
                version=1,
                source_path=str(library_root / "staging" / "wip" / "source-x.mkv"),
                staging_path=str(staging),
                published_path=None,
                source_sha256="yyy",
                status="STAGED",
            )
        )
        session.commit()

    scan = database_api.scan_orphaned_records()
    assert scan["orphans_found"] == 0

    result = database_api.clean_orphaned_records()
    assert result["purged_assets_count"] == 0
    with factory() as session:
        assert session.get(Asset, "wip") is not None


def test_broken_version_on_healthy_asset_removes_only_that_version(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    factory = _create_db(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    monkeypatch.setattr(database_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", library_root)
    _seed_healthy_movie(factory, storage, asset_id="multi", title="Multi")

    # Second, never-published version whose staging is gone.
    with factory() as session:
        session.add(
            AssetVersion(
                id="multi-v2",
                asset_id="multi",
                version=2,
                source_path=str(library_root / "staging" / "multi" / "source-y.mkv"),
                staging_path=str(library_root / "assets" / "multi" / "versions" / "v002" / ".staging"),
                published_path=None,
                source_sha256="zzz",
                status="STAGED",
            )
        )
        session.add(
            ProcessingJob(
                id="multi-job-v2",
                asset_id="multi",
                asset_version_id="multi-v2",
                status="FAILED",
                current_stage="PROBE",
            )
        )
        session.commit()

    result = database_api.clean_orphaned_records()
    assert result["purged_assets_count"] == 0
    assert "multi-v2" in result["purged_versions"]
    # The playable title itself is reported as spared, not deleted.
    assert "Multi" in result["skipped_healthy_assets"]
    with factory() as session:
        # Asset, healthy version, and jobs all survive.
        assert session.get(Asset, "multi") is not None
        assert session.get(AssetVersion, "multi-v1") is not None
        assert session.get(AssetVersion, "multi-v2") is None
        assert session.get(ProcessingJob, "multi-job") is not None


def test_asset_storage_figures_report_real_disk_bytes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    factory = _create_db(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    monkeypatch.setattr(database_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", library_root)
    _seed_healthy_movie(factory, storage)

    assets = database_api.get_database_assets()

    assert len(assets) == 1
    assert assets[0]["estimated_size_bytes"] == 4096
    assert assets[0]["published_bytes"] == 4096
    assert assets[0]["versions"][0]["published_exists"] is True
    assert assets[0]["versions"][0]["healthy"] is True


def test_stats_include_library_storage_figure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    factory = _create_db(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    monkeypatch.setattr(database_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", library_root)
    _seed_healthy_movie(factory, storage)

    stats = database_api.get_database_stats()

    assert stats["library_size_bytes"] == 4096
    assert stats["counts"]["assets"] == 1


def test_delete_failed_jobs_route_is_reachable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """DELETE /jobs/failed must not be shadowed by DELETE /jobs/{job_id}."""
    factory = _create_db(tmp_path)
    library_root = tmp_path / "library"
    LibraryStorage(library_root)
    monkeypatch.setattr(database_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", library_root)

    with factory() as session:
        session.add(Asset(id="a", title="A", state="READY"))
        session.add(
            ProcessingJob(id="failed-1", asset_id="a", status="FAILED", current_stage="PROBE")
        )
        session.commit()
        # Stages/logs commit after the job row, mirroring production order.
        session.add(JobStage(id="s-1", job_id="failed-1", stage="PROBE", status="FAILED"))
        session.add(JobLog(job_id="failed-1", stage="PROBE", level="ERROR", message="boom"))
        session.commit()

    app = FastAPI()
    app.include_router(database_api.router)
    client = TestClient(app)

    response = client.delete("/api/v3/database/jobs/failed")

    assert response.status_code == 200, response.text
    assert response.json() == {"deleted_count": 1}
    with factory() as session:
        assert session.get(ProcessingJob, "failed-1") is None
        assert session.get(JobStage, "s-1") is None
        assert session.scalar(select(JobLog).where(JobLog.job_id == "failed-1")) is None


def test_rewrite_library_root_repairs_flattened_paths() -> None:
    from app.db import rewrite_library_root

    old = "/Users/gmgupta/Downloads/movie/moviev3/backend/cinema/library/assets/a/v001/published"
    assert (
        rewrite_library_root(old)
        == "/Users/gmgupta/Downloads/movie/backend/cinema/library/assets/a/v001/published"
    )
    # Every occurrence goes (evidence JSON blobs), not just the first.
    assert rewrite_library_root("/x/moviev3/a/moviev3/b") == "/x/a/b"
    # Non-paths and clean values pass through untouched.
    assert rewrite_library_root("/Users/gmgupta/Downloads/movie/backend/x") is None
    assert rewrite_library_root(None) is None
    assert rewrite_library_root(42) is None
