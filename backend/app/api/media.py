from __future__ import annotations

import time
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import FileResponse
from sqlalchemy import select

from app.config import settings
from app.db import Asset, AssetVersion, SessionLocal
from app.storage.filesystem import LibraryStorage

router = APIRouter(prefix="/media", tags=["media"])

MIME_TYPES: dict[str, str] = {
    ".m3u8": "application/vnd.apple.mpegurl",
    ".m4s": "video/iso.segment",
    ".mp4": "video/mp4",
    ".vtt": "text/vtt; charset=utf-8",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".json": "application/json",
}

# Cache version directories in memory to eliminate SQLite queries on every 6-second segment
# Mapping: asset_id -> (published_dir_path, expiry_timestamp)
_PUBLISHED_DIR_CACHE: dict[str, tuple[Path, float]] = {}
_CACHE_TTL_SECONDS = 60.0


def _resolve_published_dir(asset_id: str, storage: LibraryStorage) -> Path:
    now = time.monotonic()
    cached = _PUBLISHED_DIR_CACHE.get(asset_id)
    if cached and cached[1] > now and cached[0].is_dir():
        return cached[0]

    with SessionLocal() as session:
        version = session.scalar(
            select(AssetVersion)
            .where(
                AssetVersion.asset_id == asset_id,
                AssetVersion.status == "PUBLISHED",
            )
            .order_by(AssetVersion.version.desc())
            .limit(1)
        )
        if version and version.published_path:
            p = Path(version.published_path)
            if p.is_dir():
                _PUBLISHED_DIR_CACHE[asset_id] = (p, now + _CACHE_TTL_SECONDS)
                return p

        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )

        published_dir: Path | None = None
        for v in range(10, 0, -1):
            cand = storage.published_dir(asset_id, v)
            if cand.is_dir():
                published_dir = cand
                break

        if published_dir is None:
            for v in range(10, 0, -1):
                cand = storage.staged_version_dir(asset_id, v)
                if cand.is_dir():
                    published_dir = cand
                    break

        if published_dir is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Published or staged media for asset {asset_id} not found",
            )

        _PUBLISHED_DIR_CACHE[asset_id] = (published_dir, now + _CACHE_TTL_SECONDS)
        return published_dir


@router.get("/{asset_id}/{file_path:path}")
@router.head("/{asset_id}/{file_path:path}")
async def serve_media(
    asset_id: str,
    file_path: str,
    request: Request,
) -> Response:
    # Normalize nested /media/assets/{asset_id}/... paths
    if asset_id == "assets" and "/" in file_path:
        parts = file_path.split("/", 1)
        asset_id = parts[0]
        file_path = parts[1]

    storage = LibraryStorage(settings.library_root)

    # Check direct asset file (e.g. custom uploaded cover images, posters)
    try:
        asset_root = (storage.library_root / "assets" / asset_id).resolve()
        candidate_direct = (asset_root / file_path).resolve()
        if candidate_direct.is_file() and candidate_direct.is_relative_to(asset_root):
            ext = candidate_direct.suffix.lower()
            media_type = MIME_TYPES.get(ext, "application/octet-stream")
            headers = {
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, ETag",
                "X-Accel-Buffering": "no",
            }
            if ext in {".webp", ".jpg", ".jpeg", ".png"}:
                headers["Cache-Control"] = "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0"
                headers["Pragma"] = "no-cache"
                headers["Expires"] = "0"
            else:
                headers["Cache-Control"] = "public, max-age=3600"
            return FileResponse(
                path=str(candidate_direct),
                media_type=media_type,
                headers=headers,
            )
    except (FileNotFoundError, OSError):
        pass

    published_dir = _resolve_published_dir(asset_id, storage)

    # Path traversal security sandbox
    try:
        resolved_dir = published_dir.resolve(strict=True)
        target = (resolved_dir / file_path).resolve()
        if not target.is_relative_to(resolved_dir):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied: path outside media root",
            )
    except FileNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Media file {file_path} not found",
        ) from None

    if not target.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Media file {file_path} not found",
        )

    ext = target.suffix.lower()
    media_type = MIME_TYPES.get(ext, "application/octet-stream")

    # Cache control: playlists and images must NEVER be edge-cached or browser-cached
    # (Cloudflare tunnel URLs change dynamically). Segments/sprites stay immutable-year.
    if ext == ".m3u8":
        cache_control = "no-store, no-cache, must-revalidate"
    elif ext in {".webp", ".jpg", ".jpeg", ".png"}:
        cache_control = "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0"
    else:
        cache_control = "public, max-age=31536000, immutable"

    headers = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, ETag",
        "Cache-Control": cache_control,
        "X-Accel-Buffering": "no",
    }
    if ext in {".webp", ".jpg", ".jpeg", ".png", ".m3u8"}:
        headers["Pragma"] = "no-cache"
        headers["Expires"] = "0"

    return FileResponse(
        path=str(target),
        media_type=media_type,
        headers=headers,
    )
