from __future__ import annotations

from pathlib import Path


def asset_version_root(library_root: Path, asset_id: str, version: int) -> Path:
    return library_root / "assets" / asset_id / "versions" / f"v{version:03d}"


def staging_root(library_root: Path, asset_id: str) -> Path:
    return library_root / "staging" / asset_id


def version_staging_root(library_root: Path, asset_id: str, version: int) -> Path:
    return asset_version_root(library_root, asset_id, version) / ".staging"


def published_root(library_root: Path, asset_id: str, version: int) -> Path:
    return asset_version_root(library_root, asset_id, version) / "published"
