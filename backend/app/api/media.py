from __future__ import annotations

import hashlib
import time
from email.utils import formatdate
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import FileResponse
from sqlalchemy import select

from app.config import settings
from app.db import Asset, AssetVersion, SessionLocal
from app.security.playback import PROTECTED_MEDIA_EXTS, require_playback_ticket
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

IMAGE_EXTS = {".webp", ".jpg", ".jpeg", ".png"}

# Session-scoped image caching.
# - `private`: browsers may cache, shared/proxy caches never store it.
#   (Public traffic arrives over the private Funnel, not a CDN, so
#   browser-keyed caching is the only layer that matters.)
# - Browser caches are keyed by origin; the funnel hostname is stable, so
#   caches stay warm across sessions. Versioned URLs (`?v=<mtime>`) change
#   whenever the file is overwritten, so they are safe to reuse long-term.
# - Unversioned URLs revalidate every time, but a matching ETag returns a
#   bodyless 304 instead of re-sending megabytes of artwork.
_VERSIONED_IMAGE_CACHE = "private, max-age=86400, immutable"
_REVALIDATE_IMAGE_CACHE = "private, no-cache"


def _image_response(
    path: Path, media_type: str, request: Request, base_headers: dict[str, str]
) -> Response:
    stat = path.stat()
    # Same token Starlette's FileResponse would emit, so both paths agree.
    etag = '"' + hashlib.md5(f"{stat.st_mtime}-{stat.st_size}".encode()).hexdigest() + '"'
    headers = {
        **base_headers,
        "Cache-Control": _VERSIONED_IMAGE_CACHE
        if request.query_params.get("v")
        else _REVALIDATE_IMAGE_CACHE,
        "ETag": etag,
        "Last-Modified": formatdate(stat.st_mtime, usegmt=True),
    }
    if_none_match = request.headers.get("if-none-match")
    if if_none_match:
        tokens = {t.strip().removeprefix("W/") for t in if_none_match.split(",")}
        if "*" in tokens or etag in tokens:
            return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return FileResponse(path=str(path), media_type=media_type, headers=headers, stat_result=stat)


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

    # Movie delivery artifacts require a short-lived, asset-bound playback
    # ticket. Artwork remains public so Next.js image optimization and catalog
    # preloading retain their existing behavior.
    requested_ext = Path(file_path).suffix.lower()
    if requested_ext in PROTECTED_MEDIA_EXTS:
        require_playback_ticket(request, asset_id)

    # Check direct asset file (e.g. custom uploaded cover images, posters)
    try:
        asset_root = (storage.library_root / "assets" / asset_id).resolve()
        candidate_direct = (asset_root / file_path).resolve()
        if candidate_direct.is_file() and candidate_direct.is_relative_to(asset_root):
            ext = candidate_direct.suffix.lower()
            media_type = MIME_TYPES.get(ext, "application/octet-stream")
            headers = {
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Expose-Headers": (
                    "Content-Range, Accept-Ranges, Content-Length, ETag"
                ),
                "X-Accel-Buffering": "no",
            }
            if ext in IMAGE_EXTS:
                return _image_response(candidate_direct, media_type, request, headers)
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

    base_headers = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": (
            "Content-Range, Accept-Ranges, Content-Length, ETag"
        ),
        "X-Accel-Buffering": "no",
    }
    if ext in IMAGE_EXTS:
        return _image_response(target, media_type, request, base_headers)

    # Playlists must never be cached (they change during processing/publish).
    # Segments/sprites are content-addressed per version: immutable-year.
    if ext == ".m3u8":
        cache_control = "no-store, no-cache, must-revalidate"
    else:
        cache_control = "public, max-age=31536000, immutable"

    headers = {**base_headers, "Cache-Control": cache_control}
    if ext == ".m3u8":
        headers["Pragma"] = "no-cache"
        headers["Expires"] = "0"

    return FileResponse(
        path=str(target),
        media_type=media_type,
        headers=headers,
    )
