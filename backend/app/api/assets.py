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
    CastMember,
    IFrameSet,
    JobLog,
    JobStage,
    PlaybackQualification,
    PlaybackTelemetry,
    ProcessingJob,
    QCReport,
    Scene,
    SessionLocal,
    SourceFile,
    SubtitleTrack,
    ThumbnailEntry,
    ThumbnailSet,
    VideoRendition,
    WatchProgress,
    utc_now,
)
from app.domain.models import AssetMetadataUpdate
from app.storage.filesystem import LibraryStorage, media_file_url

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

        session.execute(delete(CastMember).where(CastMember.asset_id == asset_id))
        session.execute(delete(WatchProgress).where(WatchProgress.asset_id == asset_id))
        session.execute(delete(PlaybackTelemetry).where(PlaybackTelemetry.asset_id == asset_id))

        # Delete parent asset
        session.delete(asset)
        session.commit()

        # Delete from Convex in background (fire-and-forget)
        try:
            from app.storage.convex_sync import delete_movie_from_convex
            delete_movie_from_convex(asset_id)
        except Exception:
            pass

    return {"status": "deleted", "asset_id": asset_id}


@router.get("")
def list_assets() -> list[dict[str, Any]]:
    storage = LibraryStorage(settings.library_root)
    with SessionLocal() as session:
        rows = session.scalars(select(Asset).order_by(Asset.created_at.desc())).all()
        result: list[dict[str, Any]] = []
        healed = False
        for row in rows:
            # Custom poster upload is an explicit user choice and always takes priority
            custom_url = storage.custom_poster_url(row.id)
            if custom_url is not None:
                poster = custom_url
                if row.poster_url != custom_url:
                    row.poster_url = custom_url
                    healed = True
            else:
                poster = row.poster_url
                asset_dir = storage.library_root / "assets" / row.id
                if not poster:
                    if asset_dir.is_dir():
                        for candidate in asset_dir.glob("**/thumbnails/poster.webp"):
                            if candidate.is_file():
                                poster = media_file_url(row.id, str(candidate.relative_to(asset_dir)), candidate)
                                break
                    if not poster:
                        for v in range(10, 0, -1):
                            cand = storage.staged_version_dir(row.id, v) / "thumbnails" / "poster.webp"
                            if cand.is_file():
                                poster = media_file_url(row.id, "thumbnails/poster.webp", cand)
                                break
                elif poster:
                    prefix = f"/media/{row.id}/"
                    rel = poster.split("?")[0][len(prefix):] if poster.startswith(prefix) else None
                    poster_file = asset_dir / rel if rel else None
                    if poster_file is not None and poster_file.is_file():
                        poster = media_file_url(row.id, rel, poster_file)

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
        if healed:
            session.commit()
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

        # ── Convex sync for published assets (best-effort) ───────────
        if asset.state == "READY":
            try:
                from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
                from app.analysis.tint_extractor import extract_tint_from_image_path
                import json as _json

                storage = LibraryStorage(settings.library_root)
                badges = _json.loads(asset.quality_badges_json or "{}")

                # Resolve best available poster on disk for tint extraction
                poster_path = None
                asset_dir = storage.library_root / "assets" / asset.id
                for candidate in [
                    asset_dir / "title-treatment-source.webp",
                    asset_dir / "title-treatment-source.png",
                    storage.library_root / "assets" / asset.id / "poster_custom.webp",
                    storage.library_root / "assets" / asset.id / "poster_custom.png",
                    asset_dir / "thumbnails" / "poster.webp",
                ]:
                    if candidate.is_file():
                        poster_path = candidate
                        break

                backdrop_path = None
                if getattr(asset, "backdrop_url", None):
                    b_url = asset.backdrop_url.split("?")[0]
                    prefix = f"/media/{asset.id}/"
                    if b_url.startswith(prefix):
                        cand = asset_dir / b_url[len(prefix):]
                        if cand.is_file():
                            backdrop_path = cand

                if not backdrop_path:
                    for candidate in [
                        storage.library_root / "assets" / asset.id / "backdrop_custom.webp",
                        storage.library_root / "assets" / asset.id / "backdrop_custom.png",
                        asset_dir / "tmdb" / "backdrop.jpg",
                        asset_dir / "thumbnails" / "thumb-atlas-0.webp",
                        asset_dir / "thumbnails" / "backdrop.webp",
                    ]:
                        if candidate.is_file():
                            backdrop_path = candidate
                            break

                poster_tint = extract_tint_from_image_path(poster_path)
                backdrop_tint = extract_tint_from_image_path(backdrop_path)
                treatment_path = asset_dir / "title-treatment.png"
                treatment_url = (
                    media_file_url(asset.id, "title-treatment.png", treatment_path)
                    if treatment_path.is_file()
                    else None
                )

                sync_payload = build_sync_payload(
                    asset_id=asset.id,
                    title=asset.title,
                    synopsis=asset.synopsis,
                    release_year=asset.release_year,
                    runtime_min=asset.runtime_min if hasattr(asset, "runtime_min") else None,
                    genres=[],
                    poster_url=asset.poster_url,
                    backdrop_url=asset.backdrop_url if hasattr(asset, "backdrop_url") else None,
                    duration_seconds=asset.duration_seconds or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    poster_tint=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                )
                sync_movie_to_convex(sync_payload)
            except Exception:
                pass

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
        # Store strictly in the asset's folder so deleting the movie removes all files.
        # replace_custom_poster also clears other-extension leftovers first.
        target_file = storage.replace_custom_poster(asset_id, ext)
        content = await file.read()
        target_file.write_bytes(content)

        poster_url = media_file_url(asset_id, f"poster_custom{ext}", target_file)
        asset.poster_url = poster_url
        asset.updated_at = utc_now()
        session.commit()

        # Extract dominant tint from the newly uploaded poster
        from app.analysis.tint_extractor import extract_tint_from_image_path
        poster_tint = extract_tint_from_image_path(target_file)

        # Resolve backdrop tint if available
        asset_dir = storage.library_root / "assets" / asset_id
        backdrop_path = None
        if getattr(asset, "backdrop_url", None):
            b_url = asset.backdrop_url.split("?")[0]
            prefix = f"/media/{asset_id}/"
            if b_url.startswith(prefix):
                cand = asset_dir / b_url[len(prefix):]
                if cand.is_file():
                    backdrop_path = cand

        if not backdrop_path:
            for candidate in [
                storage.library_root / "assets" / asset_id / "backdrop_custom.webp",
                storage.library_root / "assets" / asset_id / "backdrop_custom.png",
                asset_dir / "tmdb" / "backdrop.jpg",
                asset_dir / "thumbnails" / "thumb-atlas-0.webp",
                asset_dir / "thumbnails" / "backdrop.webp",
            ]:
                if candidate.is_file():
                    backdrop_path = candidate
                    break

        backdrop_tint = extract_tint_from_image_path(backdrop_path)

        # If already published, sync updated poster & tints to Convex immediately
        if asset.state == "READY":
            try:
                from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
                badges = json.loads(asset.quality_badges_json or "{}")
                treatment_path = storage.library_root / "assets" / asset_id / "title-treatment.png"
                treatment_url = (
                    media_file_url(asset_id, "title-treatment.png", treatment_path)
                    if treatment_path.is_file()
                    else None
                )
                sync_payload = build_sync_payload(
                    asset_id=asset.id,
                    title=asset.title,
                    synopsis=asset.synopsis,
                    release_year=asset.release_year,
                    runtime_min=asset.runtime_min if hasattr(asset, "runtime_min") else None,
                    genres=[],
                    poster_url=poster_url,
                    backdrop_url=asset.backdrop_url if hasattr(asset, "backdrop_url") else None,
                    duration_seconds=asset.duration_seconds or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    poster_tint=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                )
                sync_movie_to_convex(sync_payload)
            except Exception:
                pass

        return {
            "success": True,
            "posterUrl": poster_url,
            "assetId": asset_id,
            "tintColor": poster_tint,
            "posterTint": poster_tint,
            "backdropTint": backdrop_tint,
        }


@router.post("/{asset_id}/backdrop")
async def upload_asset_backdrop(asset_id: str, file: UploadFile = File(...)) -> dict[str, Any]:
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )

        filename = file.filename or "backdrop.webp"
        ext = Path(filename).suffix.lower()
        if ext not in [".webp", ".jpg", ".jpeg", ".png"]:
            ext = ".webp"

        storage = LibraryStorage(settings.library_root)
        target_file = storage.replace_custom_backdrop(asset_id, ext)
        content = await file.read()
        target_file.write_bytes(content)

        backdrop_url = media_file_url(asset_id, f"backdrop_custom{ext}", target_file)
        asset.backdrop_url = backdrop_url
        asset.updated_at = utc_now()
        session.commit()

        # Extract dominant tint from the newly uploaded backdrop
        from app.analysis.tint_extractor import extract_tint_from_image_path
        backdrop_tint = extract_tint_from_image_path(target_file)

        # Resolve poster tint if available
        asset_dir = storage.library_root / "assets" / asset_id
        poster_path = None
        for candidate in [
            asset_dir / "title-treatment-source.webp",
            asset_dir / "title-treatment-source.png",
            storage.library_root / "assets" / asset_id / "poster_custom.webp",
            storage.library_root / "assets" / asset_id / "poster_custom.png",
            asset_dir / "thumbnails" / "poster.webp",
        ]:
            if candidate.is_file():
                poster_path = candidate
                break

        poster_tint = extract_tint_from_image_path(poster_path)

        # If already published, sync updated backdrop & tints to Convex immediately
        if asset.state == "READY":
            try:
                from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
                badges = json.loads(asset.quality_badges_json or "{}")
                treatment_path = storage.library_root / "assets" / asset_id / "title-treatment.png"
                treatment_url = (
                    media_file_url(asset_id, "title-treatment.png", treatment_path)
                    if treatment_path.is_file()
                    else None
                )
                sync_payload = build_sync_payload(
                    asset_id=asset.id,
                    title=asset.title,
                    synopsis=asset.synopsis,
                    release_year=asset.release_year,
                    runtime_min=asset.runtime_min if hasattr(asset, "runtime_min") else None,
                    genres=[],
                    poster_url=asset.poster_url,
                    backdrop_url=backdrop_url,
                    duration_seconds=asset.duration_seconds or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    poster_tint=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                )
                sync_movie_to_convex(sync_payload)
            except Exception:
                pass

        return {
            "success": True,
            "backdropUrl": backdrop_url,
            "assetId": asset_id,
            "backdropTint": backdrop_tint,
            "posterTint": poster_tint,
        }

