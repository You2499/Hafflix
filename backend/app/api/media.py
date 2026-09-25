from __future__ import annotations

import os
from collections.abc import Generator
from pathlib import Path

from fastapi import APIRouter, Header, HTTPException, Request, Response, status
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy import select

from app.config import settings
from app.db import Asset, AssetVersion, SessionLocal
from app.storage.filesystem import LibraryStorage

router = APIRouter(prefix="/media", tags=["media"])

CHUNK_SIZE = 256 * 1024  # 256 KB streaming chunks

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


def _file_chunk_generator(path: Path, start: int, length: int) -> Generator[bytes, None, None]:
    with open(path, "rb") as f:
        f.seek(start)
        remaining = length
        while remaining > 0:
            read_size = min(CHUNK_SIZE, remaining)
            data = f.read(read_size)
            if not data:
                break
            remaining -= len(data)
            yield data


@router.get("/{asset_id}/{file_path:path}")
@router.head("/{asset_id}/{file_path:path}")
async def serve_media(
    asset_id: str,
    file_path: str,
    request: Request,
    range_header: str | None = Header(default=None, alias="range"),
) -> Response:
    # Normalize nested /media/assets/{asset_id}/... paths
    if asset_id == "assets" and "/" in file_path:
        parts = file_path.split("/", 1)
        asset_id = parts[0]
        file_path = parts[1]

    storage = LibraryStorage(settings.library_root)

    # Check direct asset file (e.g., custom uploaded cover images, posters)
    try:
        asset_root = (storage.library_root / "assets" / asset_id).resolve()
        candidate_direct = (asset_root / file_path).resolve()
        if candidate_direct.is_file() and candidate_direct.is_relative_to(asset_root):
            file_size = candidate_direct.stat().st_size
            media_type = MIME_TYPES.get(candidate_direct.suffix.lower(), "application/octet-stream")
            return FileResponse(
                path=str(candidate_direct),
                media_type=media_type,
                headers={"Cache-Control": "public, max-age=3600"},
            )
    except (FileNotFoundError, OSError):
        pass

    # Resolve latest PUBLISHED version for the asset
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
        if version is None or not version.published_path:
            # Fallback: check if Asset exists and has a published directory on disk
            storage = LibraryStorage(settings.library_root)
            asset = session.get(Asset, asset_id)
            if asset is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Asset {asset_id} not found",
                )
            # Find latest published version dir
            published_dir = None
            for v in range(10, 0, -1):
                cand = storage.published_dir(asset_id, v)
                if cand.is_dir():
                    published_dir = cand
                    break
            if published_dir is None:
                # Fallback: check staged version directories (e.g. while processing)
                for v in range(10, 0, -1):
                    cand = storage.staged_version_dir(asset_id, v)
                    if cand.is_dir() and (cand / file_path).is_file():
                        published_dir = cand
                        break
            if published_dir is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Published or staged media for asset {asset_id} not found",
                )
        else:
            published_dir = Path(version.published_path)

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
    content_type = MIME_TYPES.get(ext, "application/octet-stream")
    file_size = target.stat().st_size

    # Cache control: Immutable for segments/sprites, no-cache for playlists
    cache_control = (
        "no-cache, no-store, must-revalidate"
        if ext == ".m3u8"
        else "public, max-age=31536000, immutable"
    )

    common_headers = {
        "Accept-Ranges": "bytes",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length",
        "Cache-Control": cache_control,
        "Content-Type": content_type,
    }

    if request.method == "HEAD":
        return Response(
            content=b"",
            status_code=status.HTTP_200_OK,
            headers={**common_headers, "Content-Length": str(file_size)},
        )

    # Handle HTTP Range header
    if range_header and range_header.startswith("bytes="):
        range_val = range_header[6:].strip()
        try:
            if "-" in range_val:
                start_str, end_str = range_val.split("-", 1)
                if start_str and end_str:
                    start = int(start_str)
                    end = int(end_str)
                elif start_str:
                    start = int(start_str)
                    end = file_size - 1
                elif end_str:
                    suffix = int(end_str)
                    start = max(0, file_size - suffix)
                    end = file_size - 1
                else:
                    start = 0
                    end = file_size - 1
            else:
                start = int(range_val)
                end = file_size - 1

            if start >= file_size or end < start or start < 0:
                return Response(
                    status_code=status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE,
                    headers={
                        "Content-Range": f"bytes */{file_size}",
                        **common_headers,
                    },
                )

            end = min(end, file_size - 1)
            content_length = end - start + 1
            headers = {
                **common_headers,
                "Content-Range": f"bytes {start}-{end}/{file_size}",
                "Content-Length": str(content_length),
            }
            return StreamingResponse(
                _file_chunk_generator(target, start, content_length),
                status_code=status.HTTP_206_PARTIAL_CONTENT,
                headers=headers,
            )
        except ValueError:
            pass

    # Standard full response
    headers = {
        **common_headers,
        "Content-Length": str(file_size),
    }
    return StreamingResponse(
        _file_chunk_generator(target, 0, file_size),
        status_code=status.HTTP_200_OK,
        headers=headers,
    )
