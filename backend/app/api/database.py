from __future__ import annotations

import os
import shutil
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import delete, func, select, text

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
    job_elapsed_seconds,
    utc_now,
)
from app.domain.models import JobStatus
from app.api.library import _treatment_source
from app.storage.filesystem import media_file_url

router = APIRouter(prefix="/api/v3/database", tags=["database"])


def _get_file_size(path: Path) -> int:
    try:
        return path.stat().st_size if path.exists() else 0
    except Exception:
        return 0


def _dir_size_bytes(path: Path) -> int:
    """Recursively sum file sizes under a directory without following symlinks."""
    try:
        if not path.exists():
            return 0
        if path.is_file() or path.is_symlink():
            try:
                return path.stat().st_size
            except OSError:
                return 0
        total = 0
        for root, _dirs, files in os.walk(path, followlinks=False):
            for name in files:
                try:
                    total += Path(root, name).stat().st_size
                except OSError:
                    continue
        return total
    except Exception:
        return 0


def _classify_version(version: AssetVersion) -> dict[str, Any]:
    """Classify one asset version against the disk.

    Lifecycle truth (see PUBLISH handler + ``LibraryStorage.publish``):
    * ``staging_path`` (``.../vNNN/.staging``) is RENAMED to ``published``
      on publish, so it is expected to be missing for every published title.
    * The ingest ``source-*.mkv`` under ``staging/<asset_id>/`` is
      deliberately deleted after a successful publish to reclaim space.
    * Playback only ever needs ``published_path``.

    A version is therefore broken ("orphaned") ONLY when:
    * it was published but the published directory is gone, or
    * it was never published and its staging directory is gone.
    A missing source file alone is normal pipeline hygiene and is reported
    as a warning, never as an orphan.
    """
    published_path = Path(version.published_path) if version.published_path else None
    staging_path = Path(version.staging_path) if version.staging_path else None
    source_path = Path(version.source_path) if version.source_path else None

    published_ok = bool(published_path is not None and published_path.is_dir())
    staging_ok = bool(staging_path is not None and staging_path.exists())
    source_ok = bool(source_path is not None and source_path.exists())
    expects_published = bool(version.published_path) or version.status == "PUBLISHED"

    missing_paths: list[dict[str, str]] = []
    if source_path is not None and not source_ok:
        missing_paths.append({"type": "source", "path": str(source_path)})
    if staging_path is not None and not staging_ok:
        missing_paths.append({"type": "staging", "path": str(staging_path)})
    if published_path is not None and not published_ok:
        missing_paths.append({"type": "published", "path": str(published_path)})

    reason: str | None = None
    severity: str | None = None
    if published_ok:
        # Healthy, playable title. Transient ingest paths are irrelevant.
        reason = None
    elif expects_published:
        reason = "published_missing"
        severity = "critical"
    elif not staging_ok:
        reason = "staging_missing"
        severity = "critical"

    return {
        "published_ok": published_ok,
        "staging_ok": staging_ok,
        "source_ok": source_ok,
        "expects_published": expects_published,
        "missing_paths": missing_paths,
        "reason": reason,
        "severity": severity,
        "is_orphan": reason is not None,
    }


@router.get("/stats")
def get_database_stats() -> dict[str, Any]:
    """Retrieve live row counts, SQLite file metrics, and storage diagnostics."""
    db_path = Path(settings.database_path)
    wal_path = Path(f"{settings.database_path}-wal")
    shm_path = Path(f"{settings.database_path}-shm")

    with SessionLocal() as session:
        # Table row counts
        asset_count = session.scalar(select(func.count()).select_from(Asset)) or 0
        version_count = session.scalar(select(func.count()).select_from(AssetVersion)) or 0
        job_count = session.scalar(select(func.count()).select_from(ProcessingJob)) or 0
        stage_count = session.scalar(select(func.count()).select_from(JobStage)) or 0
        log_count = session.scalar(select(func.count()).select_from(JobLog)) or 0
        source_file_count = session.scalar(select(func.count()).select_from(SourceFile)) or 0
        video_rendition_count = session.scalar(select(func.count()).select_from(VideoRendition)) or 0
        audio_rendition_count = session.scalar(select(func.count()).select_from(AudioRendition)) or 0
        watch_count = session.scalar(select(func.count()).select_from(WatchProgress)) or 0

        # Jobs by status
        job_rows = session.execute(
            select(ProcessingJob.status, func.count(ProcessingJob.id)).group_by(ProcessingJob.status)
        ).all()
        jobs_by_status = {r[0]: r[1] for r in job_rows}

        # PRAGMA diagnostics
        journal_mode = session.execute(text("PRAGMA journal_mode")).scalar()
        foreign_keys = session.execute(text("PRAGMA foreign_keys")).scalar()
        busy_timeout = session.execute(text("PRAGMA busy_timeout")).scalar()
        page_count = session.execute(text("PRAGMA page_count")).scalar() or 0
        page_size = session.execute(text("PRAGMA page_size")).scalar() or 4096

    # On-disk media storage (the actual movies, not the SQLite file).
    library_root = Path(settings.library_root)
    assets_size = _dir_size_bytes(library_root / "assets")
    staging_size = _dir_size_bytes(library_root / "staging")
    library_size = assets_size + staging_size

    return {
        "database_file": str(db_path),
        "db_size_bytes": _get_file_size(db_path),
        "wal_size_bytes": _get_file_size(wal_path),
        "shm_size_bytes": _get_file_size(shm_path),
        "total_size_bytes": _get_file_size(db_path) + _get_file_size(wal_path) + _get_file_size(shm_path),
        "library_size_bytes": library_size,
        "assets_size_bytes": assets_size,
        "staging_size_bytes": staging_size,
        "counts": {
            "assets": asset_count,
            "versions": version_count,
            "jobs": job_count,
            "stages": stage_count,
            "logs": log_count,
            "source_files": source_file_count,
            "video_renditions": video_rendition_count,
            "audio_renditions": audio_rendition_count,
            "watch_progress": watch_count,
        },
        "jobs_by_status": {
            "QUEUED": jobs_by_status.get("QUEUED", 0),
            "RUNNING": jobs_by_status.get("RUNNING", 0),
            "COMPLETED": jobs_by_status.get("COMPLETED", 0),
            "FAILED": jobs_by_status.get("FAILED", 0),
            "CANCELLED": jobs_by_status.get("CANCELLED", 0),
        },
        "sqlite": {
            "journal_mode": str(journal_mode).upper() if journal_mode else "UNKNOWN",
            "foreign_keys": bool(foreign_keys),
            "busy_timeout_ms": busy_timeout,
            "page_count": page_count,
            "page_size_bytes": page_size,
        },
    }


@router.get("/orphans")
def scan_orphaned_records() -> dict[str, Any]:
    """Detect database records whose playable/processing data is actually gone.

    A version counts as orphaned ONLY when its published output (for
    published titles) or its staging directory (for unpublished titles) is
    missing. A missing ingest source file is normal — the pipeline deletes
    it after a successful publish — and is reported under ``warnings``,
    never as an orphan. Playable titles are therefore never flagged.
    """
    orphans: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []

    with SessionLocal() as session:
        versions = session.execute(
            select(AssetVersion, Asset).join(Asset, Asset.id == AssetVersion.asset_id)
        ).all()

        for version, asset in versions:
            verdict = _classify_version(version)

            if not verdict["is_orphan"]:
                # The pipeline deliberately deletes the ingest source after a
                # successful publish; for a playable title that is hygiene,
                # not breakage. Surface it as info so nobody "cleans" it.
                if verdict["published_ok"] and not verdict["source_ok"]:
                    warnings.append({
                        "asset_id": asset.id,
                        "asset_title": asset.title,
                        "version_id": version.id,
                        "version_number": version.version,
                        "type": "source_reclaimed",
                        "detail": (
                            "Original ingest file was reclaimed after publishing. "
                            "The movie plays normally; re-ingest would be needed "
                            "only to re-process it from scratch."
                        ),
                    })
                continue

            # Find related jobs
            jobs = session.scalars(
                select(ProcessingJob).where(ProcessingJob.asset_id == asset.id)
            ).all()

            orphans.append({
                "asset_id": asset.id,
                "asset_title": asset.title,
                "asset_state": asset.state,
                "version_id": version.id,
                "version_number": version.version,
                "reason": verdict["reason"],
                "severity": verdict["severity"],
                "safe_to_clean": True,
                "missing_paths": verdict["missing_paths"],
                "related_job_ids": [j.id for j in jobs],
                "related_job_statuses": [j.status for j in jobs],
            })

    return {
        "orphans_found": len(orphans),
        "orphans": orphans,
        "warnings": warnings,
    }


def _delete_version_rows(session: Any, version_id: str) -> None:
    """Delete one version and every row that references it."""
    thumb_sets = session.scalars(
        select(ThumbnailSet).where(ThumbnailSet.asset_version_id == version_id)
    ).all()
    thumb_set_ids = [t.id for t in thumb_sets]
    if thumb_set_ids:
        session.execute(delete(ThumbnailEntry).where(ThumbnailEntry.thumbnail_set_id.in_(thumb_set_ids)))
        session.execute(delete(ThumbnailSet).where(ThumbnailSet.id.in_(thumb_set_ids)))

    session.execute(delete(SourceFile).where(SourceFile.asset_version_id == version_id))
    session.execute(delete(VideoRendition).where(VideoRendition.asset_version_id == version_id))
    session.execute(delete(AudioRendition).where(AudioRendition.asset_version_id == version_id))
    session.execute(delete(SubtitleTrack).where(SubtitleTrack.asset_version_id == version_id))
    session.execute(delete(Scene).where(Scene.asset_version_id == version_id))
    session.execute(delete(IFrameSet).where(IFrameSet.asset_version_id == version_id))
    session.execute(delete(QCReport).where(QCReport.asset_version_id == version_id))
    session.execute(delete(PlaybackQualification).where(PlaybackQualification.asset_version_id == version_id))
    session.execute(delete(AssetVersion).where(AssetVersion.id == version_id))


@router.post("/orphans/clean")
def clean_orphaned_records(asset_id: str | None = None) -> dict[str, Any]:
    """Remove database rows for versions whose data is genuinely gone.

    ``asset_id`` is an optional query parameter (plain default keeps the
    function directly callable in tests; FastAPI still binds it from
    ``?asset_id=...``).

    SAFETY CONTRACT (this is what protects playable movies):
    * Any asset with at least one healthy, playable published version keeps
      its asset row, its healthy versions, and its jobs — always. A broken
      sibling version on such an asset removes ONLY that version's rows.
    * The parent asset row (plus its jobs/logs/stages) is removed ONLY when
      every version it has is broken and none of them is playable.
    * Pass ``?asset_id=...`` to scope the cleanup to a single asset.
    """
    cleaned_assets: list[str] = []
    cleaned_versions: list[str] = []
    cleaned_jobs: list[str] = []
    skipped_healthy: list[str] = []

    with SessionLocal() as session:
        version_rows = session.execute(
            select(AssetVersion, Asset).join(Asset, Asset.id == AssetVersion.asset_id)
        ).all()

        if asset_id is not None:
            version_rows = [(v, a) for v, a in version_rows if a.id == asset_id]
            if not version_rows and session.get(Asset, asset_id) is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Asset {asset_id} not found",
                )

        # Group by asset so per-asset health can be judged as a whole.
        by_asset: dict[str, dict[str, Any]] = {}
        for version, asset in version_rows:
            entry = by_asset.setdefault(asset.id, {"asset": asset, "items": []})
            entry["items"].append((version, _classify_version(version)))

        for asset_key, entry in by_asset.items():
            asset = entry["asset"]
            items = entry["items"]
            broken = [(v, verdict) for v, verdict in items if verdict["is_orphan"]]
            if not broken:
                continue

            if any(verdict["published_ok"] for _, verdict in items):
                # Playable movie — the asset row, its healthy versions and its
                # jobs are untouchable. Remove ONLY the broken version rows.
                for version, _verdict in broken:
                    _delete_version_rows(session, version.id)
                    cleaned_versions.append(version.id)
                skipped_healthy.append(asset.title)
                continue

            if len(broken) < len(items):
                # Healthy-but-unpublished versions remain: drop only the
                # broken version rows, keep the asset and its jobs.
                for version, _verdict in broken:
                    _delete_version_rows(session, version.id)
                    cleaned_versions.append(version.id)
            else:
                # Every version is broken and nothing is playable: remove the
                # asset, its jobs/logs/stages, then every broken version.
                jobs = session.scalars(
                    select(ProcessingJob).where(ProcessingJob.asset_id == asset_key)
                ).all()
                job_ids = [j.id for j in jobs]
                if job_ids:
                    session.execute(delete(JobLog).where(JobLog.job_id.in_(job_ids)))
                    session.execute(delete(JobStage).where(JobStage.job_id.in_(job_ids)))
                    session.execute(delete(ProcessingJob).where(ProcessingJob.id.in_(job_ids)))
                    cleaned_jobs.extend(job_ids)

                for version, _verdict in broken:
                    _delete_version_rows(session, version.id)
                    cleaned_versions.append(version.id)

                session.delete(asset)
                cleaned_assets.append(asset.title)

        session.commit()

    return {
        "status": "cleaned",
        "purged_assets_count": len(cleaned_assets),
        "purged_assets": cleaned_assets,
        "purged_versions": cleaned_versions,
        "purged_jobs_count": len(cleaned_jobs),
        "purged_jobs": cleaned_jobs,
        "skipped_healthy_assets": skipped_healthy,
    }


@router.get("/jobs")
def get_database_jobs() -> list[dict[str, Any]]:
    """Retrieve full registry of jobs in database with asset metadata and stages."""
    with SessionLocal() as session:
        rows = session.execute(
            select(ProcessingJob, Asset)
            .join(Asset, Asset.id == ProcessingJob.asset_id)
            .order_by(ProcessingJob.created_at.desc())
        ).all()
        now = utc_now()
        job_ids = [job.id for job, _ in rows]
        stage_map: dict[str, list[JobStage]] = {jid: [] for jid in job_ids}
        if job_ids:
            all_stages = session.execute(
                select(JobStage).where(JobStage.job_id.in_(job_ids))
            ).scalars().all()
            for s in all_stages:
                stage_map.setdefault(s.job_id, []).append(s)

        result = []
        for job, asset in rows:
            job.stages = stage_map.get(job.id, [])
            # Active execution elapsed; frozen at completion for terminal states.
            elapsed = job_elapsed_seconds(job, now)
            result.append(
                {
                    "id": job.id,
                    "asset_id": job.asset_id,
                    "asset_title": asset.title,
                    "status": job.status,
                    "current_stage": job.current_stage,
                    "progress_percent": job.progress_percent,
                    "error_message": job.error_message,
                    "claimed_by": job.claimed_by,
                    "lease_expires_at": job.lease_expires_at.isoformat() if job.lease_expires_at else None,
                    "elapsed_seconds": elapsed,
                    "created_at": job.created_at.isoformat() if job.created_at else None,
                    "updated_at": job.updated_at.isoformat() if job.updated_at else None,
                }
            )
        return result


def _friendly_aspect_ratio(w: int | None, h: int | None) -> str:
    if not w or not h:
        return "16:9 Widescreen"
    ratio = w / h
    if abs(ratio - 2.39) <= 0.12 or abs(ratio - 2.40) <= 0.12:
        return "2.39:1 Anamorphic"
    elif abs(ratio - 1.85) <= 0.04:
        return "1.85:1 Flat"
    elif abs(ratio - (16 / 9)) <= 0.04:
        return "16:9 Widescreen"
    elif abs(ratio - (4 / 3)) <= 0.05:
        return "4:3 Classic"
    return f"{ratio:.2f}:1"


def _resolution_label(w: int | None, h: int | None) -> str:
    if not w or not h:
        return "Unknown"
    if w >= 3800 or h >= 2000:
        return "4K UHD"
    elif w >= 2500 or h >= 1400:
        return "1440p QHD"
    elif w >= 1900 or h >= 1000:
        return "1080p FHD"
    elif w >= 1200 or h >= 680:
        return "720p HD"
    elif w >= 800 or h >= 480:
        return "480p SD"
    return f"{h}p"


def _channel_label(channels: int | None) -> str:
    if channels == 6:
        return "5.1 Surround"
    elif channels == 8:
        return "7.1 Surround"
    elif channels == 2:
        return "Stereo 2.0"
    elif channels == 1:
        return "Mono 1.0"
    return f"{channels or 0}ch"


@router.get("/assets")
def get_database_assets() -> list[dict[str, Any]]:
    """Retrieve full registry of assets with granular on-disk storage breakdown and rendition specs."""
    import json
    library_root = Path(settings.library_root)
    with SessionLocal() as session:
        assets = session.scalars(select(Asset).order_by(Asset.created_at.desc())).all()
        result = []
        for a in assets:
            versions = session.scalars(
                select(AssetVersion).where(AssetVersion.asset_id == a.id).order_by(AssetVersion.version.desc())
            ).all()
            primary_v = versions[0] if versions else None

            # Original ingest size is remembered in source_files even after the
            # pipeline reclaims the source file post-publish.
            source_rows = session.scalars(
                select(SourceFile).where(
                    SourceFile.asset_version_id.in_([v.id for v in versions])
                )
            ).all() if versions else []
            source_size_by_version: dict[str, int] = {}
            for row in source_rows:
                source_size_by_version[row.asset_version_id] = (
                    source_size_by_version.get(row.asset_version_id, 0)
                    + (row.size_bytes or 0)
                )

            total_size = 0
            v_info = []
            for v in versions:
                verdict = _classify_version(v)
                published_dir = Path(v.published_path) if v.published_path else None
                staging_dir = Path(v.staging_path) if v.staging_path else None
                source_file = Path(v.source_path) if v.source_path else None
                published_bytes = _dir_size_bytes(published_dir) if published_dir else 0
                staging_bytes = _dir_size_bytes(staging_dir) if staging_dir else 0
                source_bytes = _get_file_size(source_file) if source_file else 0
                version_bytes = published_bytes + staging_bytes + source_bytes
                total_size += version_bytes
                v_info.append({
                    "id": v.id,
                    "version": v.version,
                    "status": v.status,
                    "source_exists": verdict["source_ok"],
                    "staging_exists": verdict["staging_ok"],
                    "published_exists": verdict["published_ok"],
                    "published_path": v.published_path,
                    "source_path": v.source_path,
                    "published_bytes": published_bytes,
                    "staging_bytes": staging_bytes,
                    "source_bytes_live": source_bytes,
                    "source_size_bytes": source_size_by_version.get(v.id, source_bytes),
                    "disk_bytes": version_bytes,
                    "healthy": verdict["published_ok"] or (
                        not verdict["expects_published"] and verdict["staging_ok"]
                    ),
                })

            # Asset-level extras (posters, TMDB art, title treatment) live
            # outside version dirs; include them so the total is truthful.
            asset_dir = library_root / "assets" / a.id
            extras_bytes = _dir_size_bytes(asset_dir)
            for v in v_info:
                extras_bytes -= (v["published_bytes"] + v["staging_bytes"])
            extras_bytes = max(0, extras_bytes)
            staging_area_bytes = _dir_size_bytes(library_root / "staging" / a.id)
            total_size += extras_bytes + staging_area_bytes

            treatment_source_path = _treatment_source(asset_dir)
            treatment_source_url = (
                media_file_url(a.id, treatment_source_path.name, treatment_source_path)
                if treatment_source_path is not None
                else None
            )

            # Granular renditions breakdown
            video_renditions_list: list[dict[str, Any]] = []
            audio_renditions_list: list[dict[str, Any]] = []
            subtitles_list: list[dict[str, Any]] = []
            trickplay_bytes = 0
            trickplay_count = 0
            subtitles_bytes = 0
            video_total_bytes = 0
            audio_total_bytes = 0

            if primary_v:
                pub_path = Path(primary_v.published_path) if primary_v.published_path else None
                stg_path = Path(primary_v.staging_path) if primary_v.staging_path else None
                pkg_path = pub_path / "package" if pub_path else None

                # Video renditions
                vr_rows = session.scalars(
                    select(VideoRendition)
                    .where(VideoRendition.asset_version_id == primary_v.id)
                    .order_by(VideoRendition.width.desc(), VideoRendition.bitrate_bps.desc())
                ).all()
                for vr in vr_rows:
                    vr_dir = (pkg_path / vr.id) if (pkg_path and (pkg_path / vr.id).exists()) else (
                        (stg_path / "video" / vr.id) if (stg_path and (stg_path / "video" / vr.id).exists()) else None
                    )
                    vr_size = _dir_size_bytes(vr_dir)
                    video_total_bytes += vr_size
                    video_renditions_list.append({
                        "id": vr.id,
                        "codec": vr.codec,
                        "width": vr.width,
                        "height": vr.height,
                        "resolution_label": _resolution_label(vr.width, vr.height),
                        "aspect_ratio": _friendly_aspect_ratio(vr.width, vr.height),
                        "fps": vr.fps,
                        "bitrate_bps": vr.bitrate_bps,
                        "hdr_format": vr.hdr_format or "SDR",
                        "dolby_vision_profile": vr.dolby_vision_profile,
                        "size_bytes": vr_size,
                        "ready": bool(vr.ready),
                    })

                # Audio renditions
                ar_rows = session.scalars(
                    select(AudioRendition)
                    .where(AudioRendition.asset_version_id == primary_v.id)
                    .order_by(AudioRendition.channels.desc(), AudioRendition.bitrate_bps.desc())
                ).all()
                for ar in ar_rows:
                    ar_dir = (pkg_path / ar.id) if (pkg_path and (pkg_path / ar.id).exists()) else None
                    ar_size = _dir_size_bytes(ar_dir)
                    audio_total_bytes += ar_size
                    audio_renditions_list.append({
                        "id": ar.id,
                        "codec": ar.codec,
                        "channels": ar.channels,
                        "channel_label": _channel_label(ar.channels),
                        "bitrate_bps": ar.bitrate_bps,
                        "language": ar.language or "en",
                        "size_bytes": ar_size,
                        "ready": bool(ar.ready),
                    })

                # Subtitles
                sub_rows = session.scalars(
                    select(SubtitleTrack).where(SubtitleTrack.asset_version_id == primary_v.id)
                ).all()
                for s in sub_rows:
                    subtitles_list.append({
                        "id": s.id,
                        "language": s.language,
                        "label": s.label or s.language,
                        "cue_count": s.cue_count or 0,
                        "valid": bool(s.valid),
                    })
                if pub_path and (pub_path / "subtitles").exists():
                    subtitles_bytes = _dir_size_bytes(pub_path / "subtitles")

                # Trickplay
                if pub_path and (pub_path / "trickplay").exists():
                    tp_dir = pub_path / "trickplay"
                    trickplay_bytes = _dir_size_bytes(tp_dir)
                    try:
                        trickplay_count = len(list(tp_dir.glob("*")))
                    except OSError:
                        trickplay_count = 0

            # Quality badges
            quality_parsed: dict[str, Any] = {}
            if a.quality_badges_json:
                try:
                    quality_parsed = json.loads(a.quality_badges_json)
                except Exception:
                    quality_parsed = {}

            # Primary aspect ratio & size insight
            primary_aspect = (
                video_renditions_list[0]["aspect_ratio"]
                if video_renditions_list
                else "16:9 Widescreen"
            )

            # Consolidated storage breakdown
            active_staging_bytes = staging_area_bytes + sum(v["staging_bytes"] for v in v_info)
            breakdown = {
                "total_disk_bytes": total_size,
                "video_bytes": video_total_bytes,
                "audio_bytes": audio_total_bytes,
                "trickplay_bytes": trickplay_bytes,
                "subtitles_bytes": subtitles_bytes,
                "extras_bytes": extras_bytes,
                "staging_bytes": active_staging_bytes,
            }

            result.append({
                "id": a.id,
                "title": a.title,
                "state": a.state,
                "duration_seconds": a.duration_seconds,
                "runtime_min": a.runtime_min or (int(round(a.duration_seconds / 60)) if a.duration_seconds else None),
                "release_year": a.release_year,
                "poster_url": a.poster_url,
                "backdrop_url": a.backdrop_url,
                "title_treatment_source_url": treatment_source_url,
                "quality_badges": quality_parsed,
                "primary_aspect_ratio": primary_aspect,
                "size_insight": None,
                "breakdown": breakdown,
                "video_renditions": video_renditions_list,
                "audio_renditions": audio_renditions_list,
                "subtitles": subtitles_list,
                "trickplay_count": trickplay_count,
                "created_at": a.created_at.isoformat() if a.created_at else None,
                "versions": v_info,
                "estimated_size_bytes": total_size,
                "published_bytes": sum(v["published_bytes"] for v in v_info),
                "extras_bytes": extras_bytes,
                "staging_area_bytes": staging_area_bytes,
            })
        return result


@router.post("/reset-stale-leases")
def reset_stale_job_leases() -> dict[str, Any]:
    """Detect and mark FAILED for any jobs stuck in RUNNING state whose worker lease expired."""
    now = utc_now()
    reset_count = 0
    reset_jobs: list[dict[str, Any]] = []

    with SessionLocal() as session:
        running_jobs = session.scalars(
            select(ProcessingJob).where(ProcessingJob.status == JobStatus.RUNNING.value)
        ).all()

        for job in running_jobs:
            if not job.lease_expires_at:
                continue
            lease_dt = job.lease_expires_at if job.lease_expires_at.tzinfo else job.lease_expires_at.replace(tzinfo=UTC)
            if lease_dt < now:
                job.status = JobStatus.FAILED.value
                job.error_message = f"Worker lease expired at {lease_dt.isoformat()} (worker process lost)"
                job.claimed_by = None
                job.lease_expires_at = None
                job.updated_at = now
                reset_count += 1
                reset_jobs.append({"id": job.id, "stage": job.current_stage})

        session.commit()

    return {
        "status": "ok",
        "reset_count": reset_count,
        "jobs": reset_jobs,
    }


@router.post("/jobs/reset-all-running")
def reset_all_running_jobs() -> dict[str, Any]:
    """Force-reset all RUNNING jobs to FAILED/CANCELLED so they don't block the UI or queue."""
    now = utc_now()
    with SessionLocal() as session:
        running = session.scalars(
            select(ProcessingJob).where(ProcessingJob.status == JobStatus.RUNNING.value)
        ).all()
        count = len(running)
        for j in running:
            j.status = JobStatus.FAILED.value
            j.error_message = "Manually stopped and reset via Database Console"
            j.claimed_by = None
            j.lease_expires_at = None
            j.updated_at = now
        session.commit()
    return {"status": "reset_complete", "reset_count": count}


@router.delete("/assets/{asset_id}")
def purge_single_asset(asset_id: str, delete_disk: bool = Query(default=True)) -> dict[str, Any]:
    """Purge asset from SQLite and optionally remove all disk files from cinema/library."""
    from app.api.assets import _force_rmtree
    from app.storage.filesystem import LibraryStorage

    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if not asset:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Asset {asset_id} not found")

        title = asset.title

        if delete_disk:
            storage = LibraryStorage(settings.library_root)
            _force_rmtree(storage.library_root / "assets" / asset_id)
            _force_rmtree(storage.library_root / ".staging" / asset_id)
            _force_rmtree(storage.library_root / "staging" / asset_id)
            _force_rmtree(storage.library_root / "state" / "publication-intents" / asset_id)

        jobs = session.scalars(select(ProcessingJob).where(ProcessingJob.asset_id == asset_id)).all()
        job_ids = [j.id for j in jobs]
        if job_ids:
            session.execute(delete(JobLog).where(JobLog.job_id.in_(job_ids)))
            session.execute(delete(JobStage).where(JobStage.job_id.in_(job_ids)))
            session.execute(delete(ProcessingJob).where(ProcessingJob.id.in_(job_ids)))

        versions = session.scalars(select(AssetVersion).where(AssetVersion.asset_id == asset_id)).all()
        v_ids = [v.id for v in versions]
        if v_ids:
            thumb_sets = session.scalars(select(ThumbnailSet).where(ThumbnailSet.asset_version_id.in_(v_ids))).all()
            thumb_set_ids = [t.id for t in thumb_sets]
            if thumb_set_ids:
                session.execute(delete(ThumbnailEntry).where(ThumbnailEntry.thumbnail_set_id.in_(thumb_set_ids)))
                session.execute(delete(ThumbnailSet).where(ThumbnailSet.id.in_(thumb_set_ids)))

            session.execute(delete(SourceFile).where(SourceFile.asset_version_id.in_(v_ids)))
            session.execute(delete(VideoRendition).where(VideoRendition.asset_version_id.in_(v_ids)))
            session.execute(delete(AudioRendition).where(AudioRendition.asset_version_id.in_(v_ids)))
            session.execute(delete(SubtitleTrack).where(SubtitleTrack.asset_version_id.in_(v_ids)))
            session.execute(delete(Scene).where(Scene.asset_version_id.in_(v_ids)))
            session.execute(delete(IFrameSet).where(IFrameSet.asset_version_id.in_(v_ids)))
            session.execute(delete(QCReport).where(QCReport.asset_version_id.in_(v_ids)))
            session.execute(delete(PlaybackQualification).where(PlaybackQualification.asset_version_id.in_(v_ids)))
            session.execute(delete(AssetVersion).where(AssetVersion.id.in_(v_ids)))

        session.execute(delete(CastMember).where(CastMember.asset_id == asset_id))
        session.execute(delete(WatchProgress).where(WatchProgress.asset_id == asset_id))
        session.execute(delete(PlaybackTelemetry).where(PlaybackTelemetry.asset_id == asset_id))

        session.delete(asset)
        session.commit()

        # Delete from Convex (movies row + watchlist/continue/history/
        # spotlight cascade) in background (fire-and-forget) — without this
        # the title ghosts across every Convex-backed surface.
        try:
            from app.storage.convex_sync import delete_movie_from_convex
            delete_movie_from_convex(asset_id)
        except Exception:
            pass

    return {"status": "purged", "asset_id": asset_id, "title": title}


@router.delete("/jobs/failed")
def delete_all_failed_jobs() -> dict[str, int]:
    """Delete all FAILED and CANCELLED jobs from the database.

    NOTE: declared BEFORE ``/jobs/{job_id}`` — FastAPI matches routes in
    declaration order, so defining this after the parameterized route would
    shadow it and every call would 404 as "Job failed not found".
    """
    with SessionLocal() as session:
        jobs = session.scalars(
            select(ProcessingJob).where(
                ProcessingJob.status.in_([JobStatus.FAILED.value, JobStatus.CANCELLED.value])
            )
        ).all()
        job_ids = [j.id for j in jobs]

        if job_ids:
            session.execute(delete(JobLog).where(JobLog.job_id.in_(job_ids)))
            session.execute(delete(JobStage).where(JobStage.job_id.in_(job_ids)))
            session.execute(delete(ProcessingJob).where(ProcessingJob.id.in_(job_ids)))
            session.commit()

        return {"deleted_count": len(job_ids)}


@router.delete("/jobs/{job_id}")
def delete_single_job(job_id: str) -> dict[str, str]:
    """Delete a specific job and its stages/logs from the database."""
    with SessionLocal() as session:
        job = session.get(ProcessingJob, job_id)
        if not job:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Job {job_id} not found",
            )
        session.execute(delete(JobLog).where(JobLog.job_id == job_id))
        session.execute(delete(JobStage).where(JobStage.job_id == job_id))
        session.delete(job)
        session.commit()

    return {"status": "deleted", "job_id": job_id}


@router.delete("/logs")
def clear_all_logs() -> dict[str, int]:
    """Truncate the job_logs table to reclaim SQLite storage."""
    with SessionLocal() as session:
        result = session.execute(delete(JobLog))
        session.commit()
        return {"deleted_log_rows": result.rowcount}


@router.post("/vacuum")
def vacuum_database() -> dict[str, str]:
    """Execute SQLite VACUUM to reclaim free space from deleted rows."""
    with SessionLocal() as session:
        session.execute(text("VACUUM"))
    return {"status": "vacuum_complete"}


@router.post("/integrity-check")
def run_integrity_check() -> dict[str, Any]:
    """Execute SQLite PRAGMA integrity_check."""
    with SessionLocal() as session:
        result = session.execute(text("PRAGMA integrity_check")).scalars().all()
    return {
        "status": "ok" if result == ["ok"] else "warning",
        "details": result,
    }


@router.post("/reset")
def nuclear_database_reset(confirm: bool = Query(default=False)) -> dict[str, str]:
    """Nuclear reset: Delete all assets, jobs, stages, logs, while preserving database schema."""
    if not confirm:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Must pass ?confirm=true to execute a nuclear database reset",
        )

    with SessionLocal() as session:
        session.execute(delete(JobLog))
        session.execute(delete(JobStage))
        session.execute(delete(ProcessingJob))
        session.execute(delete(ThumbnailEntry))
        session.execute(delete(ThumbnailSet))
        session.execute(delete(SourceFile))
        session.execute(delete(VideoRendition))
        session.execute(delete(AudioRendition))
        session.execute(delete(SubtitleTrack))
        session.execute(delete(Scene))
        session.execute(delete(IFrameSet))
        session.execute(delete(QCReport))
        session.execute(delete(PlaybackQualification))
        session.execute(delete(WatchProgress))
        session.execute(delete(AssetVersion))
        session.execute(delete(Asset))
        session.commit()
        session.execute(text("VACUUM"))

    return {"status": "database_reset_complete"}
