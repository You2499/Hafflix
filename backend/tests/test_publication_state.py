from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db import Asset, AssetVersion, Base, ProcessingJob, VideoRendition
from app.qc.publication import PublicationEvidence
from app.storage import catalog as catalog_api
from app.storage.catalog import PublicationError, publish_asset
from app.storage.filesystem import LibraryStorage


def _evidence() -> PublicationEvidence:
    return PublicationEvidence(True, True, True, True, True, True, True, True, True)


def _session(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'db.sqlite'}")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, expire_on_commit=False)


def test_publish_rejects_incomplete_evidence(tmp_path: Path) -> None:
    factory = _session(tmp_path)
    with factory() as session:
        asset = Asset(id="a", title="A", state="PROCESSING")
        version = AssetVersion(
            id="v",
            asset_id="a",
            version=1,
            source_path="x",
            staging_path=str(tmp_path),
            source_sha256="abc",
        )
        session.add_all([asset, version])
        session.commit()
        evidence = PublicationEvidence(False, True, True, True, True, True, True, True, True)
        with pytest.raises(PublicationError):
            publish_asset(
                session,
                LibraryStorage(tmp_path / "library"),
                asset,
                version,
                evidence,
                "/media/a/master.m3u8",
                {},
            )
        assert asset.state == "PROCESSING"
        published = (
            tmp_path / "library" / "assets" / "a" / "versions" / "v001" / "published"
        )
        assert not published.exists()


def test_publish_promotes_staging_and_completes_state(
    tmp_path: Path, monkeypatch
) -> None:
    factory = _session(tmp_path)
    library_root = tmp_path / "library"
    storage = LibraryStorage(library_root)
    monkeypatch.setattr(
        catalog_api,
        "build_publication_evidence",
        lambda *_args: type("Result", (), {"evidence": _evidence(), "failures": ()})(),
    )
    with factory() as session:
        asset = Asset(id="a", title="A", state="PROCESSING")
        version = AssetVersion(
            id="v",
            asset_id="a",
            version=1,
            source_path="x",
            staging_path=str(tmp_path),
            source_sha256="abc",
        )
        job = ProcessingJob(
            id="j",
            asset_id="a",
            asset_version_id="v",
            status="RUNNING",
            current_stage="PUBLISH",
        )
        session.add_all([asset, version, job])
        session.commit()
        staged = storage.version_dir("a", 1)
        (staged / "master.m3u8").write_text("#EXTM3U\n", encoding="utf-8")

        result = publish_asset(
            session,
            storage,
            asset,
            version,
            _evidence(),
            "/media/a/master.m3u8",
            {"resolution": "2160p"},
        )

        assert result.manifest_url == "/media/a/master.m3u8"
        assert asset.state == "READY"
        assert version.status == "PUBLISHED"
        assert Path(version.published_path or "").is_dir()
        assert job.status == "COMPLETED"
        assert job.progress_percent == 100.0
        assert (Path(version.published_path or "") / "master.m3u8").is_file()
        assert not staged.exists()


def test_publish_rewrites_version_artifact_paths(
    tmp_path: Path, monkeypatch
) -> None:
    factory = _session(tmp_path)
    storage = LibraryStorage(tmp_path / "library")
    monkeypatch.setattr(
        catalog_api,
        "build_publication_evidence",
        lambda *_args: type("Result", (), {"evidence": _evidence(), "failures": ()})(),
    )
    with factory() as session:
        asset = Asset(id="a", title="A", state="PROCESSING")
        version = AssetVersion(
            id="v",
            asset_id="a",
            version=1,
            source_path="x",
            staging_path=str(tmp_path / "staging"),
            source_sha256="abc",
        )
        job = ProcessingJob(
            id="j",
            asset_id="a",
            asset_version_id="v",
            status="RUNNING",
            current_stage="PUBLISH",
        )
        staging = Path(version.staging_path)
        staging.mkdir(parents=True)
        source = staging / "video-1.mp4"
        source.write_bytes(b"video")
        session.add_all(
            [
                asset,
                version,
                job,
                VideoRendition(
                    id="video-1",
                    asset_version_id="v",
                    codec="h264",
                    width=640,
                    height=360,
                    fps=24.0,
                    bitrate_bps=500000,
                    path=str(source),
                    ready=True,
                ),
            ]
        )
        session.commit()

        staging_version = storage.version_dir("a", 1)
        staging_version.mkdir(parents=True, exist_ok=True)
        (staging_version / "marker.txt").write_text("ok", encoding="utf-8")
        version.staging_path = str(staging_version)
        row = session.get(VideoRendition, "video-1")
        assert row is not None
        row.path = str(staging_version / "video-1.mp4")
        (staging_version / "video-1.mp4").write_bytes(b"video")
        session.commit()

        publish_asset(
            session,
            storage,
            asset,
            version,
            _evidence(),
            "/media/a/master.m3u8",
            {},
        )

        assert row.path == str(Path(version.published_path or "") / "video-1.mp4")
        assert Path(row.path).is_file()
        assert ".staging" not in row.path
