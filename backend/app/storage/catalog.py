from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import (
    Asset,
    AssetVersion,
    AudioRendition,
    IFrameSet,
    ProcessingJob,
    SubtitleTrack,
    ThumbnailSet,
    VideoRendition,
    utc_now,
)
from app.qc.publication import (
    PublicationEvidence,
    build_publication_evidence,
)
from app.storage.filesystem import LibraryStorage


@dataclass(frozen=True)
class PublishedAsset:
    asset_id: str
    version: int
    manifest_url: str


class PublicationError(RuntimeError):
    pass


def _publication_intent(
    asset: Asset,
    version: AssetVersion,
    job: ProcessingJob | None,
    evidence: PublicationEvidence,
    manifest_url: str,
    quality_badges: dict[str, object],
) -> dict[str, object]:
    return {
        "asset_id": asset.id,
        "asset_version_id": version.id,
        "version": version.version,
        "job_id": job.id if job is not None else None,
        "manifest_url": manifest_url,
        "quality_badges": quality_badges,
        "evidence": asdict(evidence),
        "status": "PREPARED",
        "created_at": utc_now().isoformat(),
    }


def _published_path(staged_path: str, staging_root: Path, published_root: Path) -> str:
    path = Path(staged_path)
    try:
        relative = path.relative_to(staging_root)
    except ValueError:
        return staged_path
    return str(published_root / relative)


def _rewrite_published_paths(
    session: Session,
    version: AssetVersion,
    published_root: Path,
) -> None:
    staging_root = Path(version.staging_path)
    for row in session.scalars(
        select(VideoRendition).where(VideoRendition.asset_version_id == version.id)
    ):
        row.path = _published_path(row.path, staging_root, published_root)
    for row in session.scalars(
        select(AudioRendition).where(AudioRendition.asset_version_id == version.id)
    ):
        row.path = _published_path(row.path, staging_root, published_root)
    for row in session.scalars(
        select(SubtitleTrack).where(SubtitleTrack.asset_version_id == version.id)
    ):
        row.source_path = _published_path(row.source_path, staging_root, published_root)
        row.webvtt_path = _published_path(row.webvtt_path, staging_root, published_root)
    for row in session.scalars(
        select(ThumbnailSet).where(ThumbnailSet.asset_version_id == version.id)
    ):
        row.atlas_path = _published_path(row.atlas_path, staging_root, published_root)
        row.index_path = _published_path(row.index_path, staging_root, published_root)
    for row in session.scalars(
        select(IFrameSet).where(IFrameSet.asset_version_id == version.id)
    ):
        row.playlist_path = _published_path(row.playlist_path, staging_root, published_root)


def publish_asset(
    session: Session,
    storage: LibraryStorage,
    asset: Asset,
    version: AssetVersion,
    evidence: PublicationEvidence | None,
    manifest_url: str,
    quality_badges: dict[str, object],
    *,
    notify: Callable[[float, str], None] | None = None,
    complete_job: bool = True,
) -> PublishedAsset:
    job = session.scalar(
        select(ProcessingJob)
        .where(ProcessingJob.asset_id == asset.id, ProcessingJob.asset_version_id == version.id)
        .order_by(ProcessingJob.created_at.desc())
        .limit(1)
    )
    durable = build_publication_evidence(session, storage, asset, version, job, notify)
    if not durable.evidence.can_publish():
        raise PublicationError(
            "asset does not satisfy publish prerequisites: "
            + ", ".join(durable.failures)
        )
    # Caller evidence is intentionally not trusted for publication. Keep the parameter
    # for API compatibility while deriving the durable record from current state.
    del evidence
    evidence = durable.evidence

    if notify:
        notify(75, "Saving recovery point and promoting approved files")
    storage.write_publication_intent(
        asset.id,
        version.version,
        _publication_intent(asset, version, job, evidence, manifest_url, quality_badges),
    )

    # Commit the durable intent before changing the filesystem. If the worker dies after
    # the rename but before the DB transaction below commits, startup reconciliation can
    # finish the publication from the intent alone.
    session.commit()

    published_path = storage.publish(asset.id, version.version)
    _rewrite_published_paths(session, version, published_path)
    version.published_path = str(published_path)
    version.status = "PUBLISHED"
    asset.state = "READY"
    asset.master_manifest_url = manifest_url
    asset.quality_badges_json = json.dumps(quality_badges, separators=(",", ":"), sort_keys=True)
    custom_poster = storage.custom_poster_url(asset.id)
    if custom_poster is not None:
        asset.poster_url = custom_poster
    asset.updated_at = utc_now()
    if job is not None and complete_job:
        job.status = "COMPLETED"
        job.progress_percent = 100.0
        job.updated_at = utc_now()
    session.commit()
    storage.remove_publication_intent(asset.id, version.version)
    return PublishedAsset(asset.id, version.version, manifest_url)
