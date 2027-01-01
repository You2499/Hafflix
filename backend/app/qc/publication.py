from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import (
    Asset,
    AssetVersion,
    AudioRendition,
    IFrameSet,
    PlaybackQualification,
    ProcessingJob,
    QCReport,
    SubtitleTrack,
    VideoRendition,
)
from app.ingest.integrity import validate_source
from app.qc.decisions import verified_samples
from app.qc.identity import families, package_identity, player_identity
from app.qc.manifests import validate_hls_master
from app.storage.filesystem import LibraryStorage


@dataclass(frozen=True)
class PublicationEvidence:
    source_verified: bool
    video_renditions_ready: bool
    audio_delivery_ready: bool
    subtitles_valid: bool
    package_ready: bool
    manifests_ready: bool
    trickplay_ready: bool
    qc_pass: bool
    browser_qualification_pass: bool

    def can_publish(self) -> bool:
        return all(
            (
                self.source_verified,
                self.video_renditions_ready,
                self.audio_delivery_ready,
                self.subtitles_valid,
                self.package_ready,
                self.manifests_ready,
                self.trickplay_ready,
                self.qc_pass,
                self.browser_qualification_pass,
            )
        )


@dataclass(frozen=True)
class PublicationEvidenceResult:
    evidence: PublicationEvidence
    failures: tuple[str, ...]


def _package_ready(
    version_dir: Path,
    videos: tuple[VideoRendition, ...],
    audios: tuple[AudioRendition, ...],
) -> bool:
    package_dir = version_dir / "package"
    if not package_dir.is_dir():
        return False
    return all(
        (package_dir / rendition.id).is_dir()
        and bool(list((package_dir / rendition.id).glob("*.m3u8")))
        for rendition in (*videos, *audios)
    )


def build_publication_evidence(
    session: Session,
    storage: LibraryStorage,
    asset: Asset,
    version: AssetVersion,
    job: ProcessingJob | None = None,
    notify: Callable[[float, str], None] | None = None,
) -> PublicationEvidenceResult:
    failures: list[str] = []
    version_dir = storage.version_dir(asset.id, version.version)

    try:
        source_report = validate_source(Path(version.source_path), version.source_sha256)
        source_verified = source_report.passed
    except (OSError, ValueError):
        source_verified = False
    if not source_verified:
        failures.append("SOURCE_VERIFIED")

    if notify:
        notify(40, "Checking video, audio and subtitle files")
    videos = tuple(
        session.scalars(
            select(VideoRendition).where(VideoRendition.asset_version_id == version.id)
        )
    )
    video_ready = bool(videos) and all(
        rendition.ready and Path(rendition.path).is_file() for rendition in videos
    )
    if not video_ready:
        failures.append("VIDEO_RENDITIONS_READY")

    audios = tuple(
        session.scalars(
            select(AudioRendition).where(AudioRendition.asset_version_id == version.id)
        )
    )
    audio_ready = bool(audios) and all(
        rendition.ready and Path(rendition.path).is_file() for rendition in audios
    )
    if not audio_ready:
        failures.append("AUDIO_DELIVERY_READY")

    subtitles = tuple(
        session.scalars(
            select(SubtitleTrack).where(SubtitleTrack.asset_version_id == version.id)
        )
    )
    subtitles_valid = all(
        track.valid and Path(track.webvtt_path).is_file() for track in subtitles
    )
    if not subtitles_valid:
        failures.append("SUBTITLES_VALID")

    package_ready = _package_ready(version_dir, videos, audios)
    if not package_ready:
        failures.append("PACKAGE_READY")

    if notify:
        notify(50, "Checking manifests and segment alignment")
    master = version_dir / "master.m3u8"
    manifest_valid = validate_hls_master(master)[0] if master.is_file() else False
    manifests_ready = manifest_valid and bool(videos)
    if not manifests_ready:
        failures.append("MANIFESTS_PRESENT")

    iframe = session.scalar(
        select(IFrameSet).where(IFrameSet.asset_version_id == version.id)
    )
    trickplay_ready = (
        iframe is not None
        and iframe.ready
        and Path(iframe.playlist_path).is_file()
    )
    if not trickplay_ready:
        failures.append("TRICKPLAY_READY")

    qc = session.scalar(
        select(QCReport)
        .where(QCReport.asset_version_id == version.id)
        .order_by(QCReport.created_at.desc())
    )
    if notify:
        notify(65, "Matching quality and browser results to this package")
    package = package_identity(version_dir, version.source_sha256)
    required = families(version_dir)
    player = player_identity()
    report = json.loads(qc.report_json) if qc else {}
    qc_pass = bool(qc and qc.passed and report.get("package_identity") == package
                   and report.get("families") == required and verified_samples(report, videos))
    if not qc_pass:
        failures.append("QC_PASS")

    proven = set()
    for row in session.scalars(select(PlaybackQualification).where(
        PlaybackQualification.asset_version_id == version.id,
    )):
        data = json.loads(row.evidence_json)
        if (row.passed and data.get("package_identity") == package
                and data.get("player_identity") == player
                and data.get("capability_family") == row.capability_family
                and all(data.get(k) is True for k in (
                    "manifest_retrievable", "first_frame", "audio_start", "subtitles_available", "hardware",
                    "top_resolution", "sustained",
                ))):
            proven.add(row.capability_family)
    browser_pass = bool(required) and proven == set(required)
    if not browser_pass:
        failures.append("BROWSER_PASS")

    if job is not None:
        if job.asset_version_id != version.id:
            failures.append("JOB_VERSION_IDENTITY")
        if job.asset_id != asset.id:
            failures.append("JOB_ASSET_IDENTITY")

    evidence = PublicationEvidence(
        source_verified=source_verified,
        video_renditions_ready=video_ready,
        audio_delivery_ready=audio_ready,
        subtitles_valid=subtitles_valid,
        package_ready=package_ready,
        manifests_ready=manifests_ready,
        trickplay_ready=trickplay_ready,
        qc_pass=qc_pass,
        browser_qualification_pass=browser_pass,
    )
    return PublicationEvidenceResult(evidence, tuple(failures))
