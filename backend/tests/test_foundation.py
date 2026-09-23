from __future__ import annotations

from pathlib import Path

from sqlalchemy import create_engine, inspect

from app.db import Base
from app.storage.checksums import sha256_bytes, sha256_file
from app.storage.filesystem import LibraryStorage


def test_sha256_helpers(tmp_path: Path) -> None:
    payload = b"cinema-v3"
    path = tmp_path / "sample.bin"
    path.write_bytes(payload)
    assert sha256_file(path) == sha256_bytes(payload)


def test_storage_publish_is_atomic_and_immutable(tmp_path: Path) -> None:
    storage = LibraryStorage(tmp_path / "library")
    staged = storage.version_dir("asset-1", 1)
    (staged / "master.m3u8").write_text("#EXTM3U\n", encoding="utf-8")
    published = storage.publish("asset-1", 1)
    expected = tmp_path / "library" / "assets" / "asset-1" / "versions" / "v001" / "published"
    assert published == expected
    assert (published / "master.m3u8").exists()
    assert not staged.exists()
    assert (published / "master.m3u8").read_text(encoding="utf-8") == "#EXTM3U\n"


def test_schema_contains_required_persistence_tables(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'test.db'}")
    Base.metadata.create_all(engine)
    tables = set(inspect(engine).get_table_names())
    required = {
        "assets",
        "asset_versions",
        "source_files",
        "processing_jobs",
        "job_stages",
        "video_renditions",
        "audio_renditions",
        "subtitle_tracks",
        "scenes",
        "thumbnail_sets",
        "thumbnail_entries",
        "iframe_sets",
        "qc_reports",
        "playback_qualifications",
        "watch_progress",
        "playback_telemetry",
    }
    assert required <= tables
