from __future__ import annotations

import hashlib
from pathlib import Path

import pytest

from app.ingest.uploader import store_upload
from app.ingest.validation import safe_extension, safe_title
from app.storage.filesystem import LibraryStorage


def test_safe_title_normalizes_whitespace() -> None:
    assert safe_title("  Wedding   Day  ") == "Wedding Day"


def test_safe_title_rejects_blank() -> None:
    with pytest.raises(ValueError):
        safe_title("   ")


def test_upload_extensions_are_restricted() -> None:
    assert safe_extension("wedding.MP4", {".mp4"}) == ".mp4"
    with pytest.raises(ValueError):
        safe_extension("movie.exe", {".mp4"})


def test_store_upload_uses_sha256_name_and_read_only_mode(tmp_path: Path) -> None:
    storage = LibraryStorage(tmp_path / "library")
    source = storage.staging_dir("asset") / "unsafe name.mp4"
    source.write_bytes(b"hello")
    stored = store_upload(storage, "asset", "unsafe name.mp4", source)
    assert stored.sha256 == hashlib.sha256(b"hello").hexdigest()
    assert stored.path.name == f"source-{stored.sha256}.mp4"
    assert stored.path.stat().st_mode & 0o222 == 0
