from pathlib import Path
import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker

from app.api import assets as assets_api
from app.api import library as library_api
from app.api import processing as processing_api
from app.config import settings
from app.db import (
    Asset,
    AssetVersion,
    Base,
    ProcessingJob,
    VideoRendition,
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


def test_delete_asset_cleans_storage_and_cascades_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    factory = _create_db(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    monkeypatch.setattr(assets_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", library_root)

    # Create published dir with read-only file
    published_dir = storage.published_dir("asset-1", 1)
    published_dir.mkdir(parents=True, exist_ok=True)
    ro_file = published_dir / "read_only.mp4"
    ro_file.write_bytes(b"data")
    ro_file.chmod(0o444)

    # Create staging dir with read-only source
    staging_dir = storage.staging_dir("asset-1")
    staging_dir.mkdir(parents=True, exist_ok=True)
    ro_source = staging_dir / "source-abc.mkv"
    ro_source.write_bytes(b"source")
    ro_source.chmod(0o444)

    # Insert DB records
    with factory() as session:
        asset = Asset(id="asset-1", title="Test Movie", state="READY")
        version = AssetVersion(
            id="v-1",
            asset_id="asset-1",
            version=1,
            source_path=str(ro_source),
            staging_path=str(storage.version_dir("asset-1", 1)),
            published_path=str(published_dir),
            source_sha256="abc",
            status="PUBLISHED",
        )
        rendition = VideoRendition(
            id="vr-1",
            asset_version_id="v-1",
            codec="h264",
            width=1920,
            height=1080,
            fps=24.0,
            bitrate_bps=2000000,
            path=str(ro_file),
            ready=True,
        )
        job = ProcessingJob(
            id="j-1",
            asset_id="asset-1",
            asset_version_id="v-1",
            status="COMPLETED",
            current_stage="PUBLISH",
        )
        session.add_all([asset, version, rendition, job])
        session.commit()

    # Call DELETE /api/v3/assets/asset-1
    result = assets_api.delete_asset("asset-1")
    assert result == {"status": "deleted", "asset_id": "asset-1"}

    # Verify directories removed
    assert not (library_root / "assets" / "asset-1").exists()
    assert not (library_root / ".staging" / "asset-1").exists()

    # Verify DB records cascaded
    with factory() as session:
        assert session.get(Asset, "asset-1") is None
        assert session.get(AssetVersion, "v-1") is None
        assert session.get(VideoRendition, "vr-1") is None
        assert session.get(ProcessingJob, "j-1") is None


def test_delete_nonexistent_asset_returns_404(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    factory = _create_db(tmp_path)
    monkeypatch.setattr(assets_api, "SessionLocal", factory)

    with pytest.raises(HTTPException) as exc:
        assets_api.delete_asset("nonexistent")
    assert exc.value.status_code == 404


def test_cancel_processing_job(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    factory = _create_db(tmp_path)
    monkeypatch.setattr(processing_api, "SessionLocal", factory)

    with factory() as session:
        asset = Asset(id="asset-2", title="Processing Movie", state="PROCESSING")
        job = ProcessingJob(
            id="job-cancel-1",
            asset_id="asset-2",
            status="RUNNING",
            current_stage="VIDEO",
            cancel_requested=False,
        )
        session.add_all([asset, job])
        session.commit()

    result = processing_api.cancel_processing_job("job-cancel-1")
    assert result == {"status": "cancel_requested", "job_id": "job-cancel-1"}

    with factory() as session:
        saved = session.get(ProcessingJob, "job-cancel-1")
        assert saved is not None
        assert saved.cancel_requested is True


def test_cancel_nonexistent_job_returns_404(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    factory = _create_db(tmp_path)
    monkeypatch.setattr(processing_api, "SessionLocal", factory)

    with pytest.raises(HTTPException) as exc:
        processing_api.cancel_processing_job("nonexistent-job")
    assert exc.value.status_code == 404


def test_library_endpoint_filters_missing_disk_assets(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    factory = _create_db(tmp_path)
    library_root = tmp_path / "library"
    monkeypatch.setattr(library_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", library_root)

    # Asset A has published disk directory with poster
    asset_a_dir = library_root / "assets" / "asset-a" / "versions" / "v001" / "published" / "thumbnails"
    asset_a_dir.mkdir(parents=True, exist_ok=True)
    (asset_a_dir / "poster.webp").write_bytes(b"poster")

    # Asset B is only in DB, no disk dir
    with factory() as session:
        asset_a = Asset(
            id="asset-a",
            title="Present Movie",
            state="READY",
            duration_seconds=120.0,
            master_manifest_url="/media/asset-a/master.m3u8",
        )
        asset_b = Asset(
            id="asset-b",
            title="Ghost Movie",
            state="READY",
            duration_seconds=90.0,
            master_manifest_url="/media/asset-b/master.m3u8",
        )
        session.add_all([asset_a, asset_b])
        session.commit()

    results = library_api.library()
    assert len(results) == 1
    assert results[0].id == "asset-a"
    # Poster URLs carry an mtime cache-buster so re-uploads beat caches.
    assert (results[0].poster_url or "").startswith("/media/asset-a/thumbnails/poster.webp")


def test_custom_poster_url_prefers_user_upload(tmp_path: Path) -> None:
    storage = LibraryStorage(tmp_path / "library")
    asset_dir = tmp_path / "library" / "assets" / "a1"
    asset_dir.mkdir(parents=True)
    assert storage.custom_poster_url("a1") is None
    (asset_dir / "poster_custom.webp").write_bytes(b"cover")
    assert (storage.custom_poster_url("a1") or "").startswith("/media/a1/poster_custom.webp")


def test_custom_poster_url_ignores_directories(tmp_path: Path) -> None:
    storage = LibraryStorage(tmp_path / "library")
    asset_dir = tmp_path / "library" / "assets" / "a1"
    (asset_dir / "poster_custom.webp").mkdir(parents=True)
    assert storage.custom_poster_url("a1") is None


def test_custom_poster_outranks_thumbnails_in_apis(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    factory = _create_db(tmp_path)
    monkeypatch.setattr(assets_api, "SessionLocal", factory)
    monkeypatch.setattr(library_api, "SessionLocal", factory)
    monkeypatch.setattr(settings, "library_root", tmp_path / "library")
    storage = LibraryStorage(tmp_path / "library")
    asset_dir = storage.library_root / "assets" / "asset-custom"
    (asset_dir / "thumbnails").mkdir(parents=True)
    (asset_dir / "thumbnails" / "poster.webp").write_bytes(b"auto-thumbnail")
    (asset_dir / "poster_custom.webp").write_bytes(b"user-cover")

    with factory() as session:
        # Simulate worker having set poster_url to thumbnails
        asset = Asset(
            id="asset-custom",
            title="Custom Test",
            state="READY",
            duration_seconds=120.0,
            poster_url="/media/asset-custom/thumbnails/poster.webp",
            master_manifest_url="/media/asset-custom/master.m3u8",
        )
        session.add(asset)
        session.commit()

    # In library API, custom poster must win and heal DB row
    items = library_api.library()
    custom_items = [i for i in items if i.id == "asset-custom"]
    assert len(custom_items) == 1
    assert "poster_custom.webp" in (custom_items[0].poster_url or "")

    # In assets API, custom poster must also win
    asset_rows = assets_api.list_assets()
    matching = [a for a in asset_rows if a["id"] == "asset-custom"]
    assert len(matching) == 1
    assert "poster_custom.webp" in (matching[0]["posterUrl"] or "")


