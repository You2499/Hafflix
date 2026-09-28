import sqlite3
from pathlib import Path

from app.storage.prune import (
    iter_published_dirs,
    live_version_keys,
    prune_video_intermediates,
    verify_package_complete,
)


def _complete_tree(root: Path) -> Path:
    published = root / "published"
    published.mkdir(parents=True, exist_ok=True)
    (published / "master.m3u8").write_text("#EXTM3U\n")
    for rendition in ("aaa", "bbb"):
        d = published / "package" / rendition
        d.mkdir(parents=True)
        (d / "playlist.m3u8").write_text("#EXTM3U\n")
        (d / "init.mp4").write_bytes(b"i" * 64)
        (d / "seg-1.m4s").write_bytes(b"0" * 100)
        (d / "seg-2.m4s").write_bytes(b"0" * 100)
    video = published / "video"
    video.mkdir(parents=True)
    (video / "h264-1280.mp4").write_bytes(b"v" * 1000)
    (video / "hevc-3840.mp4").write_bytes(b"v" * 2000)
    return published


def test_verify_accepts_complete_package(tmp_path: Path) -> None:
    result = verify_package_complete(_complete_tree(tmp_path))
    assert result.ok is True
    assert result.rendition_count == 2
    assert result.segment_count == 4


def test_verify_rejects_missing_init_segment(tmp_path: Path) -> None:
    published = _complete_tree(tmp_path)
    (published / "package" / "aaa" / "init.mp4").unlink()
    result = verify_package_complete(published)
    assert result.ok is False
    assert "init" in result.reason


def test_verify_rejects_missing_master(tmp_path: Path) -> None:
    published = _complete_tree(tmp_path)
    (published / "master.m3u8").unlink()
    result = verify_package_complete(published)
    assert result.ok is False


def test_dry_run_reports_without_deleting(tmp_path: Path) -> None:
    published = _complete_tree(tmp_path)
    result = prune_video_intermediates(published, dry_run=True)
    assert result["deleted"] is False
    assert result["files"] == 2
    assert result["bytes"] == 3000
    assert (published / "video" / "h264-1280.mp4").exists()


def test_apply_deletes_and_is_idempotent(tmp_path: Path) -> None:
    published = _complete_tree(tmp_path)
    result = prune_video_intermediates(published, dry_run=False)
    assert result["deleted"] is True
    assert result["bytes"] == 3000
    assert not (published / "video").exists()
    # Served segments untouched.
    assert (published / "package" / "aaa" / "seg-1.m4s").exists()
    again = prune_video_intermediates(published, dry_run=False)
    assert again["deleted"] is False
    assert again["reason"] == "nothing to prune"


def test_refuses_incomplete_package(tmp_path: Path) -> None:
    published = _complete_tree(tmp_path)
    (published / "package" / "bbb" / "init.mp4").unlink()
    result = prune_video_intermediates(published, dry_run=False)
    assert result["deleted"] is False
    # Intermediates survive a refused prune.
    assert (published / "video" / "hevc-3840.mp4").exists()


def _db_with_jobs(path: Path) -> Path:
    db_path = path / "cinema.db"
    connection = sqlite3.connect(db_path)
    connection.execute(
        "CREATE TABLE asset_versions (id TEXT PRIMARY KEY, asset_id TEXT, version INTEGER)"
    )
    connection.execute(
        "CREATE TABLE processing_jobs (id TEXT PRIMARY KEY, asset_version_id TEXT, status TEXT)"
    )
    connection.execute(
        "INSERT INTO asset_versions (id, asset_id, version) VALUES ('v1', 'a1', 1)"
    )
    connection.execute(
        "INSERT INTO asset_versions (id, asset_id, version) VALUES ('v2', 'a2', 1)"
    )
    connection.execute(
        "INSERT INTO processing_jobs (id, asset_version_id, status) "
        "VALUES ('j1', 'v1', 'RUNNING')"
    )
    connection.execute(
        "INSERT INTO processing_jobs (id, asset_version_id, status) "
        "VALUES ('j2', 'v2', 'COMPLETED')"
    )
    connection.commit()
    connection.close()
    return db_path


def test_live_version_keys_skip_completed_jobs(tmp_path: Path) -> None:
    assert live_version_keys(_db_with_jobs(tmp_path)) == {("a1", 1)}


def test_iter_published_dirs_shape(tmp_path: Path) -> None:
    published = tmp_path / "library" / "assets" / "a1" / "versions" / "v001" / "published"
    published.mkdir(parents=True)
    entries = iter_published_dirs(tmp_path / "library")
    assert entries == [("a1", 1, published)]
