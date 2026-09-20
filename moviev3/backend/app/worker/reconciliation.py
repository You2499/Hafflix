from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from app.config import settings
from app.db import Asset, AssetVersion, ProcessingJob, utc_now
from app.storage.catalog import _rewrite_published_paths
from app.storage.filesystem import LibraryStorage


@dataclass(frozen=True)
class ReconciliationReport:
    repaired_publications: int = 0
    requeued_jobs: int = 0
    cleaned_intents: int = 0
    failed_intents: int = 0


def _is_lease_active(job: ProcessingJob, now: datetime) -> bool:
    return (
        job.status == "RUNNING"
        and job.lease_expires_at is not None
        and job.lease_expires_at > now
    )


def _intent_identity(payload: dict[str, Any]) -> tuple[str, str, int, str | None]:
    asset_id = payload.get("asset_id")
    version_id = payload.get("asset_version_id")
    version = payload.get("version")
    job_id = payload.get("job_id")
    if (
        not isinstance(asset_id, str)
        or not asset_id
        or not isinstance(version_id, str)
        or not version_id
        or not isinstance(version, int)
        or version < 1
        or (job_id is not None and (not isinstance(job_id, str) or not job_id))
    ):
        raise ValueError("publication intent has invalid identity")
    return asset_id, version_id, version, job_id


def _recover_published(
    session: Session,
    storage: LibraryStorage,
    asset: Asset,
    version: AssetVersion,
    job: ProcessingJob | None,
    payload: dict[str, Any],
) -> None:
    published = storage.published_dir(asset.id, version.version)
    if not published.is_dir():
        raise ValueError("published path is not a directory")

    manifest_url = payload.get("manifest_url")
    quality_badges = payload.get("quality_badges", {})
    if not isinstance(manifest_url, str) or not manifest_url:
        raise ValueError("publication intent is missing manifest_url")
    if not isinstance(quality_badges, dict):
        raise ValueError("publication intent quality_badges must be an object")

    _rewrite_published_paths(session, version, published)
    version.published_path = str(published)
    version.status = "PUBLISHED"
    asset.state = "READY"
    asset.master_manifest_url = manifest_url
    asset.quality_badges_json = json.dumps(
        quality_badges,
        separators=(",", ":"),
        sort_keys=True,
    )
    asset.updated_at = utc_now()
    if job is not None:
        job.status = "COMPLETED"
        job.progress_percent = 100.0
        job.error_message = None
        job.claimed_by = None
        job.lease_expires_at = None
        job.updated_at = utc_now()


def reconcile_publication_intents(
    session: Session,
    storage: LibraryStorage | None = None,
) -> ReconciliationReport:
    storage = storage or LibraryStorage(settings.library_root)
    report = ReconciliationReport()
    now = datetime.now(UTC)

    for intent_path in storage.list_publication_intents():
        try:
            payload = _read_intent_path(intent_path)
            asset_id, version_id, version_number, job_id = _intent_identity(payload)
            asset = session.get(Asset, asset_id)
            version = session.get(AssetVersion, version_id)
            job = session.get(ProcessingJob, job_id) if job_id else None
            if asset is None or version is None or version.asset_id != asset.id:
                raise ValueError("publication intent references missing asset version")
            if version.version != version_number:
                raise ValueError("publication intent version does not match asset version")
            if job_id is not None and (job is None or job.asset_version_id != version.id):
                raise ValueError("publication intent job does not match asset version")

            published = storage.published_dir(asset.id, version_number)
            staged = storage.staged_version_dir(asset.id, version_number)

            if version.status == "PUBLISHED" and asset.state == "READY":
                storage.remove_publication_intent(asset.id, version_number)
                session.commit()
                report = ReconciliationReport(
                    report.repaired_publications,
                    report.requeued_jobs,
                    report.cleaned_intents + 1,
                    report.failed_intents,
                )
                continue

            if published.is_dir():
                _recover_published(session, storage, asset, version, job, payload)
                storage.remove_publication_intent(asset.id, version_number)
                session.commit()
                report = ReconciliationReport(
                    report.repaired_publications + 1,
                    report.requeued_jobs,
                    report.cleaned_intents + 1,
                    report.failed_intents,
                )
                continue

            if staged.is_dir():
                if job is not None and not _is_lease_active(job, now):
                    if job.cancel_requested:
                        job.status = "CANCELLED"
                        job.claimed_by = None
                        job.lease_expires_at = None
                    elif job.attempt_count < job.max_attempts:
                        job.status = "QUEUED"
                        job.current_stage = "PUBLISH"
                        job.error_message = None
                        job.claimed_by = None
                        job.lease_expires_at = None
                        job.updated_at = utc_now()
                        report = ReconciliationReport(
                            report.repaired_publications,
                            report.requeued_jobs + 1,
                            report.cleaned_intents,
                            report.failed_intents,
                        )
                    else:
                        job.status = "FAILED"
                        job.error_message = "publication recovery retry limit exhausted"
                        job.claimed_by = None
                        job.lease_expires_at = None
                        asset.state = "FAILED"
                        asset.updated_at = utc_now()
                session.commit()
                continue

            if job is not None:
                job.status = "FAILED"
                job.error_message = "publication intent has neither staging nor published media"
                job.claimed_by = None
                job.lease_expires_at = None
                asset.state = "FAILED"
                asset.updated_at = utc_now()
            storage.remove_publication_intent(asset.id, version_number)
            session.commit()
            report = ReconciliationReport(
                report.repaired_publications,
                report.requeued_jobs,
                report.cleaned_intents,
                report.failed_intents + 1,
            )
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            session.rollback()
            raise RuntimeError(
                f"publication reconciliation failed for {intent_path}: {exc}"
            ) from exc

    return report


def reconcile_orphaned_jobs(session: Session, worker_id: str | None = None) -> int:
    """Requeues orphaned RUNNING jobs whose worker died or whose lease expired."""
    from app.db import JobStage
    from sqlalchemy import select

    now = datetime.now(UTC)
    stmt = select(ProcessingJob).where(
        ProcessingJob.status == "RUNNING",
        (ProcessingJob.lease_expires_at <= now) | (ProcessingJob.lease_expires_at.is_(None)),
    )
    orphaned = session.scalars(stmt).all()
    requeued = 0
    for job in orphaned:
        running_stages = session.scalars(
            select(JobStage).where(
                JobStage.job_id == job.id,
                JobStage.status == "RUNNING",
            )
        ).all()
        for stage in running_stages:
            stage.status = "PENDING"
        job.status = "QUEUED"
        job.claimed_by = None
        job.lease_expires_at = None
        job.updated_at = now
        requeued += 1
    if requeued > 0:
        session.commit()
    return requeued


def reconcile_startup(session: Session, storage: LibraryStorage | None = None) -> ReconciliationReport:
    """Full startup reconciliation for publication intents and interrupted jobs."""
    report = reconcile_publication_intents(session, storage)
    reconcile_orphaned_jobs(session)
    return report


def _read_intent_path(path: Path) -> dict[str, Any]:
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("publication intent must be an object")
    return value
