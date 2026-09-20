from __future__ import annotations

import json
import os
import shutil
import stat
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, HTTPException, UploadFile, status

from sqlalchemy import delete, select

from app.config import settings
from app.db import (
    Asset,
    AssetVersion,
    AudioRendition,
    IFrameSet,
    JobLog,
    JobStage,
    PlaybackQualification,
    ProcessingJob,
    QCReport,
    Scene,
    SessionLocal,
    SourceFile,
    SubtitleTrack,
    ThumbnailEntry,
    ThumbnailSet,
    VideoRendition,
    utc_now,
)
from app.domain.models import AssetMetadataUpdate
from app.storage.filesystem import LibraryStorage

router = APIRouter(prefix="/api/v3/assets", tags=["assets"])


def _force_rmtree(path: Path) -> None:
    if not path.exists():
        return

    def _remove_readonly(func, target_path, exc_info):
        try:
            os.chmod(target_path, stat.S_IWRITE | stat.S_IREAD | stat.S_IEXEC)
            func(target_path)
        except OSError:
            pass

    if path.is_file() or path.is_symlink():
        try:
            path.chmod(0o777)
            path.unlink()
        except OSError:
            pass
    elif path.is_dir():
        for root, dirs, files in os.walk(str(path)):
            for d in dirs:
                try:
                    os.chmod(os.path.join(root, d), 0o777)
                except OSError:
                    pass
            for f in files:
                try:
                    os.chmod(os.path.join(root, f), 0o777)
                except OSError:
                    pass
        shutil.rmtree(path, onerror=_remove_readonly)


@router.delete("/{asset_id}")
def delete_asset(asset_id: str) -> dict[str, str]:
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )

        storage = LibraryStorage(settings.library_root)

        # Remove published directories for this asset
        asset_published_dir = storage.library_root / "assets" / asset_id
        _force_rmtree(asset_published_dir)

        # Remove staging directories for this asset
        asset_staging_dir = storage.library_root / ".staging" / asset_id
        _force_rmtree(asset_staging_dir)
        alt_staging_dir = storage.library_root / "staging" / asset_id
        _force_rmtree(alt_staging_dir)

        # Remove state/publication intents for this asset
        intent_dir = storage.library_root / "state" / "publication-intents" / asset_id
        _force_rmtree(intent_dir)

        # Collect version IDs and job IDs for explicit cascade deletion in SQLite
        versions = session.scalars(select(AssetVersion).where(AssetVersion.asset_id == asset_id)).all()
        version_ids = [v.id for v in versions]
        jobs = session.scalars(select(ProcessingJob).where(ProcessingJob.asset_id == asset_id)).all()
        job_ids = [j.id for j in jobs]

        if job_ids:
            session.execute(delete(JobLog).where(JobLog.job_id.in_(job_ids)))
            session.execute(delete(JobStage).where(JobStage.job_id.in_(job_ids)))
            session.execute(delete(ProcessingJob).where(ProcessingJob.id.in_(job_ids)))

        if version_ids:
            thumb_sets = session.scalars(select(ThumbnailSet).where(ThumbnailSet.asset_version_id.in_(version_ids))).all()
            thumb_set_ids = [t.id for t in thumb_sets]
            if thumb_set_ids:
                session.execute(delete(ThumbnailEntry).where(ThumbnailEntry.thumbnail_set_id.in_(thumb_set_ids)))
                session.execute(delete(ThumbnailSet).where(ThumbnailSet.id.in_(thumb_set_ids)))

            session.execute(delete(SourceFile).where(SourceFile.asset_version_id.in_(version_ids)))
            session.execute(delete(VideoRendition).where(VideoRendition.asset_version_id.in_(version_ids)))
            session.execute(delete(AudioRendition).where(AudioRendition.asset_version_id.in_(version_ids)))
            session.execute(delete(SubtitleTrack).where(SubtitleTrack.asset_version_id.in_(version_ids)))
            session.execute(delete(Scene).where(Scene.asset_version_id.in_(version_ids)))
            session.execute(delete(IFrameSet).where(IFrameSet.asset_version_id.in_(version_ids)))
            session.execute(delete(QCReport).where(QCReport.asset_version_id.in_(version_ids)))
            session.execute(delete(PlaybackQualification).where(PlaybackQualification.asset_version_id.in_(version_ids)))
            session.execute(delete(AssetVersion).where(AssetVersion.id.in_(version_ids)))

        # Delete parent asset
        session.delete(asset)
        session.commit()

    return {"status": "deleted", "asset_id": asset_id}


@router.get("")
def list_assets() -> list[dict[str, Any]]:
    storage = LibraryStorage(settings.library_root)
    with SessionLocal() as session:
        rows = session.scalars(select(Asset).order_by(Asset.created_at.desc())).all()
        result: list[dict[str, Any]] = []
        for row in rows:
            poster = row.poster_url
            if not poster:
                asset_dir = storage.library_root / "assets" / row.id
                if asset_dir.is_dir():
                    for candidate in asset_dir.glob("**/thumbnails/poster.webp"):
                        if candidate.is_file():
                            poster = f"/media/{row.id}/thumbnails/poster.webp"
                            break
                    if not poster:
                        for cand in asset_dir.glob("poster_custom.*"):
                            if cand.is_file():
                                poster = f"/media/{row.id}/{cand.name}"
                                break

            result.append(
                {
                    "id": row.id,
                    "title": row.title,
                    "state": row.state,
                    "durationSeconds": row.duration_seconds,
                    "posterUrl": poster,
                    "releaseYear": row.release_year,
                    "synopsis": row.synopsis,
                    "masterManifestUrl": row.master_manifest_url or "",
                    "quality": json.loads(row.quality_badges_json or "{}"),
                }
            )
        return result


@router.patch("/{asset_id}/metadata")
def update_asset_metadata(asset_id: str, payload: AssetMetadataUpdate) -> dict[str, Any]:
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )

        if payload.title is not None:
            clean_title = payload.title.strip()
            if clean_title:
                asset.title = clean_title
                jobs = session.scalars(select(ProcessingJob).where(ProcessingJob.asset_id == asset_id)).all()
                for j in jobs:
                    j.title = clean_title

        if payload.release_year is not None:
            asset.release_year = payload.release_year

        if payload.synopsis is not None:
            asset.synopsis = payload.synopsis.strip()

        if payload.poster_url is not None:
            asset.poster_url = payload.poster_url.strip() or None

        asset.updated_at = utc_now()
        session.commit()

        return {
            "success": True,
            "id": asset.id,
            "title": asset.title,
            "releaseYear": asset.release_year,
            "synopsis": asset.synopsis,
            "posterUrl": asset.poster_url,
        }


@router.post("/{asset_id}/poster")
async def upload_asset_poster(asset_id: str, file: UploadFile = File(...)) -> dict[str, Any]:
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )

        filename = file.filename or "poster.webp"
        ext = Path(filename).suffix.lower()
        if ext not in [".webp", ".jpg", ".jpeg", ".png"]:
            ext = ".webp"

        storage = LibraryStorage(settings.library_root)
        # Store strictly in the asset's folder so deleting the movie removes all files
        asset_dir = storage.library_root / "assets" / asset_id
        asset_dir.mkdir(parents=True, exist_ok=True)

        target_file = asset_dir / f"poster_custom{ext}"
        content = await file.read()
        target_file.write_bytes(content)

        poster_url = f"/media/{asset_id}/poster_custom{ext}"
        asset.poster_url = poster_url
        asset.updated_at = utc_now()
        session.commit()

        return {
            "success": True,
            "posterUrl": poster_url,
            "assetId": asset_id,
        }

