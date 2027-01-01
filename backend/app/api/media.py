from __future__ import annotations

import hashlib
import time
import stat
from email.utils import formatdate
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool
from sqlalchemy import select

from app.config import settings
from app.db import AssetVersion, SessionLocal
from app.package.forecast import with_forecast
from app.package.legacy import corrected_master
from app.security.playback import (
    is_protected_media_path,
    require_playback_ticket,
)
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
# Only immutable (asset_id, version) pairs are cached.
_PUBLISHED_DIR_CACHE: dict[tuple[str, int], tuple[Path, float]] = {}
_CACHE_TTL_SECONDS = 60.0

IMAGE_EXTS = {".webp", ".jpg", ".jpeg", ".png"}

# Session-scoped image caching.
# - `private`: browsers may cache, shared/proxy caches never store it.
# - Browser caches are keyed by origin; caches stay warm across sessions.
#   Versioned URLs (`?v=<mtime>`) change whenever the file is overwritten,
#   so they are safe to reuse long-term.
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


def _resolve_published_dir(
    asset_id: str, storage: LibraryStorage, number: int | None = None,
) -> Path:
    # Cache immutable identities only. Legacy URLs must follow the latest
    # publication immediately, including across separate API/worker processes.
    now = time.monotonic()
    key = (asset_id, number or 0)
    cached = _PUBLISHED_DIR_CACHE.get(key)
    if number and cached and cached[1] > now and cached[0].is_dir():
        return cached[0]
    with SessionLocal() as session:
        query = select(AssetVersion).where(
            AssetVersion.asset_id == asset_id, AssetVersion.status == "PUBLISHED",
        )
        if number is not None:
            query = query.where(AssetVersion.version == number)
        version = session.scalar(query.order_by(AssetVersion.version.desc()).limit(1))
        if version and version.published_path:
            path = Path(version.published_path)
            if path.is_dir():
                if number:
                    if len(_PUBLISHED_DIR_CACHE) >= 512:
                        _PUBLISHED_DIR_CACHE.clear()
                    _PUBLISHED_DIR_CACHE[key] = (path, now + _CACHE_TTL_SECONDS)
                return path
    raise HTTPException(status_code=404, detail="Published version not found")


@router.get("/{asset_id}/{file_path:path}")
@router.head("/{asset_id}/{file_path:path}")
async def serve_media(asset_id: str, file_path: str, request: Request) -> Response:
    # SQLite lookups and stat/resolve may block. Keep concurrent HLS
    # transfers flowing on the event loop during a cache miss.
    return await run_in_threadpool(_resolve_media, asset_id, file_path, request)


def _resolve_media(
    asset_id: str,
    file_path: str,
    request: Request,
) -> Response:
    # Normalize nested /media/assets/{asset_id}/... paths
    if asset_id == "assets" and "/" in file_path:
        parts = file_path.split("/", 1)
        asset_id = parts[0]
        file_path = parts[1]

    if asset_id in {".", ".."} or any(part in {".", ".."} for part in file_path.split("/")):
        raise HTTPException(status_code=403, detail="Invalid media path")
    number = None
    if file_path.startswith("v/"):
        _, digits, file_path = file_path.split("/", 2) if file_path.count("/") >= 2 else ("", "", "")
        if not digits.isascii() or not digits.isdecimal() or len(digits) > 9 or int(digits) < 1:
            raise HTTPException(status_code=404, detail="Invalid media version")
        number = int(digits)
    if (file_path.split("/", 1)[0] == "versions" or
            any(part.startswith(".") for part in file_path.split("/"))):
        raise HTTPException(status_code=404, detail="Invalid media path")
    storage = LibraryStorage(settings.library_root)

    # Movie delivery artifacts and scrubber sprite atlases require a short-lived,
    # asset-bound playback ticket. Catalog artwork remains public so Next.js image
    # optimization and catalog preloading retain their existing behavior.
    if is_protected_media_path(file_path):
        require_playback_ticket(request, asset_id)

    if number or is_protected_media_path(file_path):
        root = _resolve_published_dir(asset_id, storage, number)
        return published_response(root, file_path, request, pinned=number is not None)

    # Check direct asset file (e.g. custom uploaded cover images, posters)
    try:
        asset_root = (storage.library_root / "assets" / asset_id).resolve()
        candidate_direct = (asset_root / file_path).resolve()
        if (candidate_direct.is_file() and candidate_direct.is_relative_to(asset_root)
                and candidate_direct.suffix.lower() in IMAGE_EXTS):
            ext = candidate_direct.suffix.lower()
            media_type = MIME_TYPES.get(ext, "application/octet-stream")
            headers = {
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Expose-Headers": (
                    "Content-Range, Accept-Ranges, Content-Length, ETag"
                ),
                "X-Accel-Buffering": "no",
            }
            return _image_response(candidate_direct, media_type, request, headers)
    except (FileNotFoundError, OSError):
        pass

    published_dir = _resolve_published_dir(asset_id, storage)

    return published_response(published_dir, file_path, request)


def published_response(
    published_dir: Path, file_path: str, request: Request, *, pinned: bool = False,
) -> Response:
    # Shared by production and the isolated, authenticated qualification origin.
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

    try:
        file_stat = target.stat()
    except FileNotFoundError:
        file_stat = None
    if file_stat is None or not stat.S_ISREG(file_stat.st_mode):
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

    if ext == ".m3u8":
        cache_control = "no-store, no-cache, must-revalidate"
    else:
        cache_control = "private, max-age=60, must-revalidate" if pinned else "private, no-cache"

    headers = {**base_headers, "Cache-Control": cache_control}
    if ext == ".m3u8":
        headers["Pragma"] = "no-cache"
        headers["Expires"] = "0"
        master = corrected_master(target) if target.parent == resolved_dir else None
        if (target.parent == resolved_dir and target.name.startswith("master")
                and "vod-budget=1" in request.headers.get("accept", "")):
            master = with_forecast(target, master or target.read_bytes())
        if master:
            headers["Content-Length"] = str(len(master))
            return Response(
                b"" if request.method == "HEAD" else master, headers=headers, media_type=media_type,
            )

    response = FileResponse(
        path=str(target), media_type=media_type, headers=headers, stat_result=file_stat,
    )
    # Fewer threadpool reads per multi-megabyte CMAF fragment. Starlette
    # still handles byte ranges, HEAD and If-Range.
    response.chunk_size = 256 * 1024
    if not request.headers.get("range") and ext != ".m3u8":
        if request.headers.get("if-none-match") == response.headers.get("etag"):
            return Response(status_code=304, headers={**headers, "ETag": response.headers["etag"]})
    return response
