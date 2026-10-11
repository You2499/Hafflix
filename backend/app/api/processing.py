from __future__ import annotations

import asyncio
import hashlib
import json
from datetime import UTC
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy import delete, func, select

from app.config import settings
from app.db import Asset, JobStage, ProcessingJob, SessionLocal, VideoRendition, job_elapsed_seconds, utc_now
from app.domain.models import JobStatus, ProcessingJobCard, ProcessingStage, TitleDisplay
from app.encode.labels import label_rendition
from app.storage.filesystem import LibraryStorage, media_file_url, version_artwork_url
from app.worker.broker import log_broker
from app.worker.scheduler import JobScheduler

router = APIRouter(prefix="/api/v3/processing", tags=["processing"])


@router.get("", response_model=list[ProcessingJobCard])
def list_processing_jobs(
    request: Request,
    response: Response,
    include_completed: bool = Query(default=True),
) -> list[ProcessingJobCard]:
    storage = LibraryStorage(settings.library_root)
    with SessionLocal() as session:
        # Cheap pre-query ETag: heartbeats/progress constantly touch
        # updated_at while running (200s, correctly), idle pipelines hash
        # stable and collapse to 304s.
        states = ["QUEUED", "RUNNING"] if not include_completed else None
        count_query = select(func.count(ProcessingJob.id), func.max(ProcessingJob.updated_at))
        if states is not None:
            count_query = count_query.where(ProcessingJob.status.in_(states))
        fingerprint = session.execute(count_query).one()
        # Cards also embed per-asset artwork, whose mutations bump the
        # Asset row (never the job): fold the global asset watermark in so
        # poster/treatment edits invalidate cached cards too.
        asset_mark = session.execute(
            select(func.max(Asset.updated_at))
        ).scalar()
        etag = hashlib.sha256(
            f"{include_completed}|{fingerprint[0]}|{fingerprint[1]}|{asset_mark}".encode()
        ).hexdigest()[:32]
        etag_quoted = f'"{etag}"'
        response.headers["ETag"] = etag_quoted
        response.headers["Cache-Control"] = "private, no-cache"
        if request.headers.get("if-none-match") == etag_quoted:
            raise HTTPException(status_code=304)
        query = (
            select(ProcessingJob, Asset)
            .join(Asset, Asset.id == ProcessingJob.asset_id)
            .order_by(ProcessingJob.created_at.desc())
        )
        if not include_completed:
            query = query.where(ProcessingJob.status.in_(["QUEUED", "RUNNING"]))

        rows = session.execute(query).all()
        now = utc_now()
        job_ids = [job.id for job, _ in rows]
        stage_map: dict[str, list[JobStage]] = {jid: [] for jid in job_ids}
        if job_ids:
            all_stages = session.execute(
                select(JobStage).where(JobStage.job_id.in_(job_ids))
            ).scalars().all()
            for s in all_stages:
                stage_map.setdefault(s.job_id, []).append(s)

        cards = []
        healed = False
        for job, asset in rows:
            job.stages = stage_map.get(job.id, [])
            # Active execution elapsed; frozen at completion for terminal states.
            elapsed = job_elapsed_seconds(job, now)

            # Custom poster upload is an explicit user choice and always takes priority
            custom_url = storage.custom_poster_url(asset.id)
            asset_dir = storage.library_root / "assets" / asset.id
            if custom_url is not None:
                poster = custom_url
                if asset.poster_url != custom_url:
                    asset.poster_url = custom_url
                    asset.updated_at = utc_now()
                    healed = True
            else:
                poster = asset.poster_url
                if not poster:
                    if asset_dir.is_dir():
                        for cand in asset_dir.glob("**/thumbnails/poster.webp"):
                            if cand.is_file():
                                poster = media_file_url(
                                    asset.id,
                                    str(cand.relative_to(asset_dir)),
                                    cand,
                                )
                                break
                    if not poster:
                        for v in range(10, 0, -1):
                            cand = storage.staged_version_dir(asset.id, v) / "thumbnails" / "poster.webp"
                            if cand.is_file():
                                poster = media_file_url(asset.id, "thumbnails/poster.webp", cand)
                                break
                else:
                    poster = version_artwork_url(asset.id, poster, storage.library_root)

            # Title treatment overlay (same source as the library): applied
            # to preparing tiles whenever the treatment has been cut.
            # Versioned by mtime so re-cuts beat the browser cache.
            treatment_path = asset_dir / "title-treatment.png"
            treatment_url = (
                media_file_url(asset.id, "title-treatment.png", treatment_path)
                if treatment_path.is_file()
                else None
            )
            treatment_display = None
            meta_path = asset_dir / "title-treatment.json"
            if meta_path.is_file():
                try:
                    meta = json.loads(meta_path.read_text(encoding="utf-8"))
                    display = meta.get("display") if isinstance(meta, dict) else None
                    if isinstance(display, dict):
                        def _coord(raw: object, lo: float, hi: float) -> float | None:
                            try:
                                value = float(raw)  # type: ignore[arg-type]
                            except (TypeError, ValueError):
                                return None
                            if value != value:
                                return None
                            return min(hi, max(lo, value))

                        try:
                            pscale = float(display.get("scale", 1.0))
                        except (TypeError, ValueError):
                            pscale = 1.0
                        px = _coord(display.get("x"), -25.0, 100.0)
                        py = _coord(display.get("y"), -25.0, 100.0)
                        pw = _coord(display.get("w"), 10.0, 100.0)
                        prot = _coord(display.get("rot"), -180.0, 180.0)
                        pscale = min(1.0, max(0.4, pscale))
                        if not (pscale == 1.0 and px is None and py is None and pw is None and prot is None):
                            treatment_display = TitleDisplay(
                                scale=pscale, x=px, y=py, w=pw, rot=prot
                            )
                except (OSError, ValueError):
                    treatment_display = None

            cards.append(
                ProcessingJobCard(
                    id=job.id,
                    asset_id=job.asset_id,
                    title=asset.title,
                    status=JobStatus(job.status),
                    current_stage=ProcessingStage(job.current_stage) if job.current_stage in ProcessingStage._value2member_map_ else ProcessingStage.INGEST,
                    progress_percent=job.progress_percent,
                    eta_seconds=job.eta_seconds if job.status == "RUNNING" else None,
                    elapsed_seconds=elapsed,
                    created_at=job.created_at,
                    playable=(asset.state == "READY"),
                    poster_url=poster,
                    backdrop_url=asset.backdrop_url,
                    title_treatment_url=treatment_url,
                    title_treatment_display=treatment_display,
                )
            )
        if healed:
            session.commit()
        return cards


@router.get("/{job_id}/renditions")
def get_job_renditions(job_id: str) -> list[dict[str, Any]]:
    """Authoritative per-rung encode state for a job.

    The admin ladder monitor seeds names, targets and done-state from here —
    log history is capped and can never prove a negative (a rung with no
    recent logs is pending *or* long finished). Ordering matches the
    worker's rendition enumeration (codec, height, width), so indices align
    with the rung numbers in telemetry.
    """
    with SessionLocal() as session:
        job = session.get(ProcessingJob, job_id)
        if job is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Job {job_id} not found",
            )
        if not job.asset_version_id:
            return []
        rows = list(
            session.scalars(
                select(VideoRendition)
                .where(VideoRendition.asset_version_id == job.asset_version_id)
                .order_by(
                    VideoRendition.codec,
                    VideoRendition.height,
                    VideoRendition.width,
                )
            )
        )
        result: list[dict[str, Any]] = []
        for position, row in enumerate(rows, start=1):
            label = label_rendition(row.width, row.height, row.codec, row.hdr_format)
            result.append(
                {
                    "index": position,
                    "codec": row.codec,
                    "width": row.width,
                    "height": row.height,
                    "bitrate_bps": row.bitrate_bps,
                    "peak_bitrate_bps": row.peak_bitrate_bps,
                    "average_bitrate_bps": row.average_bitrate_bps,
                    "ready": bool(row.ready),
                    "tier_key": label.tier_key,
                    "display_label": label.display,
                }
            )
        return result


@router.get("/{job_id}/logs")
def get_job_logs(job_id: str, limit: int = Query(default=300, le=20000)) -> list[dict[str, Any]]:
    entries = log_broker.get_recent_logs(job_id, limit=limit)
    return [
        {
            "id": e.id,
            "job_id": e.job_id,
            "stage": e.stage,
            "level": e.level,
            "message": e.message,
            "timestamp": e.timestamp,
            "payload": e.payload,
        }
        for e in entries
    ]


@router.get("/{job_id}/logs/stream")
async def stream_job_logs(job_id: str, request: Request):
    """Server-Sent Events (SSE) endpoint streaming real-time logs and FFmpeg telemetry."""
    async def event_generator():
        try:
            yield ": connected\n\n"
            yield "retry: 1000\n\n"
            async for entry in log_broker.subscribe(job_id=job_id, include_history=True):
                if await request.is_disconnected():
                    break
                if entry is None:
                    # RFC 8895 keepalive comment to prevent reverse-proxy socket idle timeout
                    yield ": keepalive\n\n"
                    continue
                data = {
                    "id": entry.id,
                    "job_id": entry.job_id,
                    "stage": entry.stage,
                    "level": entry.level,
                    "message": entry.message,
                    "timestamp": entry.timestamp,
                    "payload": entry.payload,
                }
                yield f"data: {json.dumps(data)}\n\n"
        except asyncio.CancelledError:
            pass

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/{job_id}/stages")
def get_job_stages(job_id: str) -> list[dict[str, Any]]:
    """Retrieve execution status for all 21 pipeline stages of a job."""
    with SessionLocal() as session:
        job = session.get(ProcessingJob, job_id)
        if job is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Job {job_id} not found",
            )
        stages = JobScheduler.ensure_stage_records(session, job_id)
        session.commit()
        now = utc_now()
        stage_list = []
        for s in stages:
            duration_s = None
            if s.started_at and s.finished_at:
                st = s.started_at if s.started_at.tzinfo else s.started_at.replace(tzinfo=UTC)
                ft = s.finished_at if s.finished_at.tzinfo else s.finished_at.replace(tzinfo=UTC)
                duration_s = max(0, int((ft - st).total_seconds()))
            elif s.started_at and s.status == "RUNNING":
                st = s.started_at if s.started_at.tzinfo else s.started_at.replace(tzinfo=UTC)
                duration_s = max(0, int((now - st).total_seconds()))
            stage_list.append(
                {
                    "id": s.id,
                    "job_id": s.job_id,
                    "stage": s.stage,
                    "status": s.status,
                    "progress_percent": s.progress_percent,
                    "started_at": s.started_at.isoformat() if s.started_at else None,
                    "finished_at": s.finished_at.isoformat() if s.finished_at else None,
                    "duration_seconds": duration_s,
                    "error_message": s.error_message,
                }
            )
        return stage_list


@router.post("/{job_id}/resume")
def resume_processing_job(
    job_id: str,
    from_stage: str | None = Query(default=None),
) -> dict[str, Any]:
    """Resume a job from any specified stage or the earliest non-completed stage."""
    with SessionLocal() as session:
        job = session.get(ProcessingJob, job_id)
        if job is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Job {job_id} not found",
            )

        stages = JobScheduler.ensure_stage_records(session, job_id)
        stage_names = [s.stage for s in stages]

        target_stage: str
        if from_stage:
            normalized_stage = from_stage.upper().strip()
            if normalized_stage not in stage_names:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Unknown stage '{from_stage}'. Must be one of {stage_names}",
                )
            target_stage = normalized_stage
            target_idx = stage_names.index(target_stage)
            for idx in range(target_idx, len(stages)):
                s = stages[idx]
                s.status = "PENDING"
                s.progress_percent = 0.0
                s.started_at = None
                s.finished_at = None
                s.error_message = None
                s.checkpoint_json = "{}"
        else:
            target_idx = 0
            for idx, s in enumerate(stages):
                if s.status != "COMPLETED":
                    target_idx = idx
                    break
            target_stage = stages[target_idx].stage
            for idx in range(target_idx, len(stages)):
                s = stages[idx]
                s.status = "PENDING"
                s.progress_percent = 0.0
                s.started_at = None
                s.finished_at = None
                s.error_message = None
                s.checkpoint_json = "{}"

        job.status = JobStatus.QUEUED.value
        job.current_stage = target_stage
        job.cancel_requested = False
        job.error_message = None
        job.claimed_by = None
        job.lease_expires_at = None
        job.attempt_count = 0
        job.updated_at = utc_now()
        # A cancelled/failed job flips its asset to FAILED worth healing:
        # requeueing means work is live again, so the tile must read
        # PROCESSING, not a terminal state, until publish says READY.
        asset = session.get(Asset, job.asset_id)
        if asset is not None and asset.state == "FAILED":
            asset.state = "PROCESSING"
            asset.updated_at = utc_now()
        session.commit()

    log_broker.record_and_publish(
        job_id,
        target_stage,
        "INFO",
        f"Pipeline resumed: queued to execute from stage {target_stage}",
    )
    return {
        "status": "queued",
        "job_id": job_id,
        "resumed_from_stage": target_stage,
    }


@router.post("/{job_id}/cancel")
def cancel_processing_job(job_id: str) -> dict[str, str]:
    with SessionLocal() as session:
        job = session.get(ProcessingJob, job_id)
        if job is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Job {job_id} not found",
            )
        job.cancel_requested = True
        session.commit()
    log_broker.record_and_publish(job_id, job.current_stage, "WARN", "Job cancellation requested by administrator")
    return {"status": "cancel_requested", "job_id": job_id}


@router.post("/{job_id}/retry")
def retry_processing_job(job_id: str) -> dict[str, str]:
    """Resume a failed or cancelled job from the last completed checkpoint."""
    with SessionLocal() as session:
        job = session.get(ProcessingJob, job_id)
        if job is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Job {job_id} not found",
            )
        job.status = JobStatus.QUEUED.value
        job.cancel_requested = False
        job.error_message = None
        job.claimed_by = None
        job.lease_expires_at = None
        job.attempt_count = 0
        job.updated_at = utc_now()
        asset = session.get(Asset, job.asset_id)
        if asset is not None and asset.state == "FAILED":
            asset.state = "PROCESSING"
            asset.updated_at = utc_now()
        session.commit()

    log_broker.record_and_publish(job_id, job.current_stage, "INFO", "Job queued for retry from checkpoint")
    return {"status": "queued_for_retry", "job_id": job_id}


@router.delete("/completed")
def clear_completed_jobs() -> dict[str, int]:
    """Dismiss completed job records from the queue."""
    with SessionLocal() as session:
        result = session.execute(
            delete(ProcessingJob).where(
                ProcessingJob.status.in_([JobStatus.COMPLETED.value, JobStatus.CANCELLED.value])
            )
        )
        session.commit()
        return {"cleared_count": result.rowcount}
