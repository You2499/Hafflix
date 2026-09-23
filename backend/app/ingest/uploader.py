from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from app.storage.checksums import sha256_file
from app.storage.filesystem import LibraryStorage


@dataclass(frozen=True)
class StoredUpload:
    path: Path
    sha256: str
    size_bytes: int


def store_upload(
    storage: LibraryStorage,
    asset_id: str,
    original_name: str,
    source_path: Path,
) -> StoredUpload:
    digest = sha256_file(source_path)
    target = storage.staging_dir(asset_id) / storage.immutable_source_name(
        original_name, digest
    )
    if target != source_path:
        target.parent.mkdir(parents=True, exist_ok=True)
        source_path.replace(target)
    target.chmod(0o444)
    return StoredUpload(target, digest, target.stat().st_size)
