from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Annotated, Any
from uuid import uuid4

from fastapi import APIRouter, File, Form, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.db import Asset, AssetVersion, ProcessingJob, SessionLocal, SourceFile
from app.ingest.discovery import (
    LocalFileCandidate,
    apfs_clone_file,
    clean_title_from_filename,
    discover_input_files,
    parse_title_and_year_from_filename,
)
from app.ingest.uploader import store_upload
from app.ingest.validation import (
    SUBTITLE_EXTENSIONS,
    VIDEO_EXTENSIONS,
    safe_extension,
    safe_title,
)
from app.storage.checksums import sha256_file
from app.storage.filesystem import LibraryStorage, media_file_url

router = APIRouter(prefix="/api/v3/ingest", tags=["ingest"])


class LocalIngestRequest(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    video_filename: str = Field(description="Filename or relative path inside data/input/")
    subtitle_filename: str | None = Field(default=None, description="Optional subtitle filename inside data/input/")
    poster_filename: str | None = Field(default=None, description="Optional poster filename inside data/input/")
    release_year: int | None = Field(default=None, ge=1900, le=2100)


@router.get("/local-files")
def list_local_files() -> list[dict[str, Any]]:
    """Scan data/input/ for movie and subtitle files available for instantaneous ingest."""
    candidates = discover_input_files(settings.input_dir)
    return [
        {
            "filename": c.filename,
            "relative_path": c.relative_path,
            "size_bytes": c.size_bytes,
            "size_formatted": c.size_formatted,
            "modified_epoch": c.modified_epoch,
            "modified_iso": c.modified_iso,
            "clean_title": c.clean_title,
            "detected_year": c.detected_year,
            "companion_subtitle": c.companion_subtitle,
            "companion_poster": c.companion_poster,
            "all_subtitles_found": c.all_subtitles_found,
            "already_ingested": c.already_ingested,
            "ingested_asset_id": c.ingested_asset_id,
            "media_info": c.media_info,
        }
        for c in candidates
    ]


@router.get("/input-preview/{filename:path}")
def preview_input_file(filename: str) -> FileResponse:
    """Serve an image from data/input/ for poster preview."""
    input_root = settings.input_dir.resolve()
    target = (input_root / filename).resolve()
    if not target.is_relative_to(input_root) or not target.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")
    ext = target.suffix.lower()
    if ext not in {".jpg", ".jpeg", ".png", ".webp"}:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only image previews allowed")
    media_type = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
    }.get(ext, "image/jpeg")
    return FileResponse(
        target,
        media_type=media_type,
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )


@router.post("/local", status_code=status.HTTP_202_ACCEPTED)
async def ingest_local(req: LocalIngestRequest) -> dict[str, str]:
    """Ingest an existing movie file from data/input/ using zero-cost APFS clone or hardlink."""
    input_root = settings.input_dir.resolve()
    source_video = (input_root / req.video_filename).resolve()

    # Traversal security check
    if not source_video.is_relative_to(input_root) or not source_video.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Video file '{req.video_filename}' not found in input directory",
        )

    ext = source_video.suffix.lower()
    if ext not in VIDEO_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported video extension: {ext}",
        )

    # Optional subtitle
    source_sub: Path | None = None
    if req.subtitle_filename:
        candidate_sub = (input_root / req.subtitle_filename).resolve()
        if candidate_sub.is_relative_to(input_root) and candidate_sub.is_file():
            sub_ext = candidate_sub.suffix.lower()
            if sub_ext in SUBTITLE_EXTENSIONS:
                source_sub = candidate_sub

    # Optional poster
    source_poster: Path | None = None
    if req.poster_filename:
        candidate_poster = (input_root / req.poster_filename).resolve()
        if candidate_poster.is_relative_to(input_root) and candidate_poster.is_file():
            poster_ext = candidate_poster.suffix.lower()
            if poster_ext in {".jpg", ".jpeg", ".png", ".webp"}:
                source_poster = candidate_poster

    clean_name, extracted_year = parse_title_and_year_from_filename(source_video.name)
    user_title = req.title.strip() if req.title else ""
    if user_title:
        norm_user, user_year = parse_title_and_year_from_filename(user_title)
        final_title = norm_user or clean_name
        final_year = req.release_year or user_year or extracted_year
    else:
        final_title = clean_name
        final_year = req.release_year or extracted_year
    norm_title = safe_title(final_title)

    asset_id = uuid4().hex
    version_id = uuid4().hex
    job_id = uuid4().hex
    storage = LibraryStorage(settings.library_root)
    staging_dir = storage.staging_dir(asset_id)
    version_staging_dir = storage.staged_version_dir(asset_id, 1)
    staging_dir.mkdir(parents=True, exist_ok=True)
    version_staging_dir.mkdir(parents=True, exist_ok=True)

    # Clone video file into staging (zero-cost APFS CoW or hardlink)
    staged_video_path = staging_dir / f"source{ext}"
    apfs_clone_file(source_video, staged_video_path)

    # Compute SHA-256 asynchronously without blocking event loop
    digest = await asyncio.to_thread(sha256_file, staged_video_path)
    final_video_name = storage.immutable_source_name(source_video.name, digest)
    final_video_path = staging_dir / final_video_name
    if staged_video_path != final_video_path:
        staged_video_path.replace(final_video_path)
    final_video_path.chmod(0o444)

    # Handle subtitle if present
    stored_subtitle: tuple[Path, str, int] | None = None
    if source_sub is not None:
        sub_ext = source_sub.suffix.lower()
        staged_sub_path = staging_dir / f"subtitle{sub_ext}"
        apfs_clone_file(source_sub, staged_sub_path)
        sub_digest = await asyncio.to_thread(sha256_file, staged_sub_path)
        staged_sub_path.chmod(0o444)
        stored_subtitle = (staged_sub_path, sub_digest, staged_sub_path.stat().st_size)

    # Handle poster if present
    stored_poster_url: str | None = None
    if source_poster is not None:
        p_ext = source_poster.suffix.lower()
        dest_poster = storage.replace_custom_poster(asset_id, p_ext)
        apfs_clone_file(source_poster, dest_poster)
        stored_poster_url = media_file_url(asset_id, dest_poster.name, dest_poster)

    with SessionLocal() as session:
        try:
            asset = Asset(
                id=asset_id,
                title=norm_title,
                release_year=final_year,
                state="PROCESSING",
                source_sha256=digest,
                poster_url=stored_poster_url,
            )
            version = AssetVersion(
                id=version_id,
                asset_id=asset_id,
                version=1,
                source_path=str(final_video_path),
                staging_path=str(version_staging_dir),
                source_sha256=digest,
            )
            source = SourceFile(
                id=uuid4().hex,
                asset_version_id=version_id,
                original_name=source_video.name,
                path=str(final_video_path),
                mime_type="video/x-matroska" if ext == ".mkv" else "video/mp4",
                size_bytes=final_video_path.stat().st_size,
                sha256=digest,
                immutable=True,
            )
            session.add_all([asset, version, source])

            if stored_subtitle is not None:
                sub_p, sub_dig, sub_sz = stored_subtitle
                session.add(
                    SourceFile(
                        id=uuid4().hex,
                        asset_version_id=version_id,
                        original_name=source_sub.name if source_sub else "subtitle.vtt",
                        path=str(sub_p),
                        mime_type="text/vtt" if sub_p.suffix == ".vtt" else "application/x-subrip",
                        size_bytes=sub_sz,
                        sha256=sub_dig,
                        immutable=True,
                    )
                )

            session.add(
                ProcessingJob(
                    id=job_id,
                    asset_id=asset_id,
                    asset_version_id=version_id,
                    status="QUEUED",
                    current_stage="INGEST",
                )
            )
            session.commit()
        except IntegrityError as exc:
            session.rollback()
            raise HTTPException(
                status_code=409,
                detail="A movie with this content has already been ingested into the library",
            ) from exc

    return {"asset_id": asset_id, "job_id": job_id, "status": "QUEUED"}


async def _stream_upload_to_file(upload: UploadFile, target_path: Path) -> tuple[str, int]:
    """Stream file upload directly to disk in 4MB chunks, calculating SHA-256 single-pass."""
    import hashlib

    hasher = hashlib.sha256()
    bytes_written = 0
    target_path.parent.mkdir(parents=True, exist_ok=True)

    with target_path.open("wb") as out_file:
        while True:
            chunk = await upload.read(4 * 1024 * 1024)  # 4 MB chunk
            if not chunk:
                break
            out_file.write(chunk)
            hasher.update(chunk)
            bytes_written += len(chunk)

    return hasher.hexdigest(), bytes_written


@router.post("/upload", status_code=status.HTTP_202_ACCEPTED)
async def ingest_upload(
    title: Annotated[str, Form(min_length=1, max_length=300)],
    video: Annotated[UploadFile, File(...)],
    subtitle: Annotated[UploadFile | None, File()] = None,
    poster: Annotated[UploadFile | None, File()] = None,
) -> dict[str, str]:
    try:
        clean_name, extracted_year = parse_title_and_year_from_filename(video.filename or "")
        clean_user, user_year = parse_title_and_year_from_filename(title)
        final_title = clean_user or clean_name or title
        final_year = user_year or extracted_year
        normalized_title = safe_title(final_title)
        safe_extension(video.filename or "", VIDEO_EXTENSIONS)
        if subtitle is not None:
            safe_extension(subtitle.filename or "", SUBTITLE_EXTENSIONS)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    asset_id = uuid4().hex
    version_id = uuid4().hex
    job_id = uuid4().hex
    storage = LibraryStorage(settings.library_root)
    staging_dir = storage.staging_dir(asset_id)
    version_staging_dir = storage.staged_version_dir(asset_id, 1)

    ext = Path(video.filename or "video.mp4").suffix.lower()
    temp_target = staging_dir / f"upload{ext}"
    digest, total_bytes = await _stream_upload_to_file(video, temp_target)

    final_name = storage.immutable_source_name(video.filename or "video.mp4", digest)
    final_video_path = staging_dir / final_name
    if temp_target != final_video_path:
        temp_target.replace(final_video_path)
    final_video_path.chmod(0o444)

    stored_subtitle: tuple[Path, str, int] | None = None
    if subtitle is not None:
        sub_ext = Path(subtitle.filename or "sub.vtt").suffix.lower()
        sub_target = staging_dir / f"sub{sub_ext}"
        sub_digest, sub_bytes = await _stream_upload_to_file(subtitle, sub_target)
        sub_target.chmod(0o444)
        stored_subtitle = (sub_target, sub_digest, sub_bytes)

    # Handle poster upload
    stored_poster_url: str | None = None
    if poster is not None:
        p_filename = poster.filename or "poster.webp"
        p_ext = Path(p_filename).suffix.lower()
        if p_ext not in {".jpg", ".jpeg", ".png", ".webp"}:
            p_ext = ".webp"
        asset_dir = storage.library_root / "assets" / asset_id
        asset_dir.mkdir(parents=True, exist_ok=True)
        dest_poster = asset_dir / f"poster_custom{p_ext}"
        content = await poster.read()
        dest_poster.write_bytes(content)
        stored_poster_url = media_file_url(asset_id, dest_poster.name, dest_poster)

    with SessionLocal() as session:
        try:
            asset = Asset(
                id=asset_id,
                title=normalized_title,
                release_year=final_year,
                state="PROCESSING",
                source_sha256=digest,
                poster_url=stored_poster_url,
            )
            version = AssetVersion(
                id=version_id,
                asset_id=asset_id,
                version=1,
                source_path=str(final_video_path),
                staging_path=str(version_staging_dir),
                source_sha256=digest,
            )
            source = SourceFile(
                id=uuid4().hex,
                asset_version_id=version_id,
                original_name=video.filename or "source.bin",
                path=str(final_video_path),
                mime_type=video.content_type,
                size_bytes=total_bytes,
                sha256=digest,
                immutable=True,
            )
            session.add_all([asset, version, source])
            if stored_subtitle is not None:
                path, s_digest, s_size = stored_subtitle
                session.add(
                    SourceFile(
                        id=uuid4().hex,
                        asset_version_id=version_id,
                        original_name=subtitle.filename if subtitle else "subtitle.vtt",
                        path=str(path),
                        mime_type=subtitle.content_type if subtitle else None,
                        size_bytes=s_size,
                        sha256=s_digest,
                        immutable=True,
                    )
                )
            session.add(
                ProcessingJob(
                    id=job_id,
                    asset_id=asset_id,
                    asset_version_id=version_id,
                    status="QUEUED",
                    current_stage="INGEST",
                )
            )
            session.commit()
        except IntegrityError as exc:
            session.rollback()
            raise HTTPException(
                status_code=409,
                detail="A movie with this content has already been ingested into the library",
            ) from exc

    return {"asset_id": asset_id, "job_id": job_id, "status": "QUEUED"}


@router.post("", status_code=status.HTTP_202_ACCEPTED)
def ingest(
    title: Annotated[str, Form(min_length=1, max_length=300)],
    video: Annotated[UploadFile, File(...)],
    subtitle: Annotated[UploadFile | None, File()] = None,
    poster: Annotated[UploadFile | None, File()] = None,
) -> dict[str, str]:
    """Default multipart endpoint supporting synchronous upload and full test contract compatibility."""
    import shutil

    try:
        clean_name, extracted_year = parse_title_and_year_from_filename(video.filename or "")
        clean_user, user_year = parse_title_and_year_from_filename(title)
        final_title = clean_user or clean_name or title
        final_year = user_year or extracted_year
        normalized_title = safe_title(final_title)
        safe_extension(video.filename or "", VIDEO_EXTENSIONS)
        if subtitle is not None:
            safe_extension(subtitle.filename or "", SUBTITLE_EXTENSIONS)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    asset_id = uuid4().hex
    version_id = uuid4().hex
    job_id = uuid4().hex
    storage = LibraryStorage(settings.library_root)
    staging_dir = storage.staging_dir(asset_id)
    version_staging_dir = storage.staged_version_dir(asset_id, 1)

    temp_video = staging_dir / f"upload_{uuid4().hex}_{video.filename or 'video.mp4'}"
    with temp_video.open("wb") as dst:
        if hasattr(video.file, "seek"):
            video.file.seek(0)
        shutil.copyfileobj(video.file, dst)
    stored_video = store_upload(storage, asset_id, video.filename or "video.mp4", temp_video)

    stored_subtitle = None
    if subtitle is not None:
        temp_sub = staging_dir / f"upload_{uuid4().hex}_{subtitle.filename or 'subtitle.vtt'}"
        with temp_sub.open("wb") as dst:
            if hasattr(subtitle.file, "seek"):
                subtitle.file.seek(0)
            shutil.copyfileobj(subtitle.file, dst)
        stored_subtitle = store_upload(
            storage, asset_id, subtitle.filename or "subtitle.vtt", temp_sub
        )
    stored_poster_url = None
    if poster is not None:
        p_filename = poster.filename or "poster.webp"
        p_ext = Path(p_filename).suffix.lower()
        if p_ext not in {".jpg", ".jpeg", ".png", ".webp"}:
            p_ext = ".webp"
        dest_poster = storage.replace_custom_poster(asset_id, p_ext)
        with dest_poster.open("wb") as dst:
            if hasattr(poster.file, "seek"):
                poster.file.seek(0)
            shutil.copyfileobj(poster.file, dst)
        stored_poster_url = media_file_url(asset_id, dest_poster.name, dest_poster)

    with SessionLocal() as session:
        try:
            asset = Asset(
                id=asset_id,
                title=normalized_title,
                release_year=final_year,
                state="PROCESSING",
                source_sha256=stored_video.sha256,
                poster_url=stored_poster_url,
            )
            version = AssetVersion(
                id=version_id,
                asset_id=asset_id,
                version=1,
                source_path=str(stored_video.path),
                staging_path=str(version_staging_dir),
                source_sha256=stored_video.sha256,
            )
            source = SourceFile(
                id=uuid4().hex,
                asset_version_id=version_id,
                original_name=video.filename or "source.bin",
                path=str(stored_video.path),
                mime_type=video.content_type,
                size_bytes=stored_video.size_bytes,
                sha256=stored_video.sha256,
                immutable=True,
            )
            session.add_all([asset, version, source])
            if stored_subtitle is not None:
                session.add(
                    SourceFile(
                        id=uuid4().hex,
                        asset_version_id=version_id,
                        original_name=subtitle.filename if subtitle else "subtitle.vtt",
                        path=str(stored_subtitle.path),
                        mime_type=subtitle.content_type if subtitle else None,
                        size_bytes=stored_subtitle.size_bytes,
                        sha256=stored_subtitle.sha256,
                        immutable=True,
                    )
                )
            session.add(
                ProcessingJob(
                    id=job_id,
                    asset_id=asset_id,
                    asset_version_id=version_id,
                    status="QUEUED",
                    current_stage="INGEST",
                )
            )
            session.commit()
        except IntegrityError as exc:
            session.rollback()
            raise HTTPException(
                status_code=409,
                detail="A movie with this content has already been ingested into the library",
            ) from exc

    return {"asset_id": asset_id, "job_id": job_id, "status": "QUEUED"}
