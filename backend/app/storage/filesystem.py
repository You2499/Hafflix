from __future__ import annotations

import json
import os
from contextlib import suppress
from pathlib import Path
from typing import Any

from app.storage.paths import published_root, staging_root, version_staging_root


def media_file_url(asset_id: str, filename: str, path: Path) -> str:
    """Versioned `/media/` URL for a mutable asset file.

    Artwork/overlays are served with long browser caching under stable
    URLs, so a re-cut treatment or re-uploaded poster would look stale for
    up to an hour. Appending the file mtime makes every overwrite a new
    cache entry — all cards pick up the latest file on next data refresh.
    Query strings never reach the file resolver, so serving is unaffected.
    """
    url = f"/media/{asset_id}/{filename}"
    try:
        if path.is_file():
            url += f"?v={int(path.stat().st_mtime)}"
    except OSError:
        pass
    return url


class StorageError(RuntimeError):
    pass


class LibraryStorage:
    def __init__(self, library_root: Path):
        self.library_root = library_root.resolve()
        self.library_root.mkdir(parents=True, exist_ok=True)

    def staging_dir(self, asset_id: str) -> Path:
        path = staging_root(self.library_root, asset_id)
        path.mkdir(parents=True, exist_ok=True)
        return path

    def staged_version_dir(self, asset_id: str, version: int) -> Path:
        return version_staging_root(self.library_root, asset_id, version)

    def version_dir(self, asset_id: str, version: int) -> Path:
        path = self.staged_version_dir(asset_id, version)
        path.mkdir(parents=True, exist_ok=True)
        return path

    def published_dir(self, asset_id: str, version: int) -> Path:
        return published_root(self.library_root, asset_id, version)

    def publication_intent_path(self, asset_id: str, version: int) -> Path:
        return (
            self.library_root
            / "state"
            / "publication-intents"
            / asset_id
            / f"v{version:03d}.json"
        )

    def write_publication_intent(
        self,
        asset_id: str,
        version: int,
        payload: dict[str, Any],
    ) -> Path:
        destination = self.publication_intent_path(asset_id, version)
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = destination.with_suffix(destination.suffix + ".tmp")
        temporary.write_text(
            json.dumps(payload, separators=(",", ":"), sort_keys=True),
            encoding="utf-8",
        )
        os.replace(temporary, destination)
        return destination

    def read_publication_intent(
        self,
        asset_id: str,
        version: int,
    ) -> dict[str, Any] | None:
        path = self.publication_intent_path(asset_id, version)
        if not path.is_file():
            return None
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise StorageError(f"invalid publication intent: {path}") from exc
        if not isinstance(value, dict):
            raise StorageError(f"publication intent must be an object: {path}")
        return value

    def list_publication_intents(self) -> list[Path]:
        root = self.library_root / "state" / "publication-intents"
        if not root.exists():
            return []
        return sorted(path for path in root.glob("*/v*.json") if path.is_file())

    def remove_publication_intent(self, asset_id: str, version: int) -> None:
        path = self.publication_intent_path(asset_id, version)
        try:
            path.unlink()
        except FileNotFoundError:
            return

    def publish(self, asset_id: str, version: int) -> Path:
        source = self.version_dir(asset_id, version)
        published = self.published_dir(asset_id, version)
        if not source.exists():
            raise StorageError("staged version does not exist")
        if published.exists():
            raise StorageError("published version already exists")
        published.parent.mkdir(parents=True, exist_ok=True)
        os.replace(source, published)
        return published

    def immutable_source_name(self, original_name: str, sha256: str) -> str:
        suffix = Path(original_name).suffix.lower()
        safe_suffix = suffix if suffix and suffix[1:].isalnum() and len(suffix) <= 10 else ".bin"
        return f"source-{sha256}{safe_suffix}"

    def replace_custom_poster(self, asset_id: str, ext: str) -> Path:
        """Delete stale `poster_custom.*` leftovers before a poster write.

        Uploads with different extensions (`.jpg` then `.webp`) otherwise
        pile up orphan files — only the DB-pointed one is ever served.
        Returns the target path `poster_custom<ext>`.
        """
        asset_dir = self.library_root / "assets" / asset_id
        asset_dir.mkdir(parents=True, exist_ok=True)
        for stale in asset_dir.glob("poster_custom.*"):
            if stale.name != f"poster_custom{ext}" and stale.is_file():
                with suppress(OSError):
                    stale.unlink()
        return asset_dir / f"poster_custom{ext}"
