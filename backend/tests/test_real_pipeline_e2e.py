from __future__ import annotations

import os
import shutil
import subprocess
from io import BytesIO
from pathlib import Path

import pytest
from fastapi import UploadFile
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.api import ingest as ingest_api
from app.api import playback as playback_api
from app.config import settings
from app.db import (
    Asset,
    AssetVersion,
    AudioRendition,
    Base,
    IFrameSet,
    JobStage,
    PlaybackQualification,
    ProcessingJob,
    QCReport,
    SubtitleTrack,
    VideoRendition,
)
from app.worker.dv_handlers import build_production_handlers
from app.worker.handlers import ProductionServices
from app.worker.pipeline import OfflinePipeline
from app.worker.runtime import WorkerRuntime


def _required_tool(env_name: str, binary_name: str) -> str:
    value = os.environ.get(env_name) or shutil.which(binary_name)
    if not value:
        pytest.skip(f"{binary_name} is not available for the real pipeline test")
    return value


def _create_source(ffmpeg: str, path: Path) -> None:
    command = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=854x480:rate=24:duration=8",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000:duration=8",
        "-c:v",
        "h264_videotoolbox",
        "-allow_sw", "0",
        "-b:v", "2000000",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-shortest",
        str(path),
    ]
    completed = subprocess.run(command, capture_output=True, text=True, check=False)
    if completed.returncode != 0:
        raise RuntimeError(completed.stderr.strip() or "unable to create media fixture")


def test_real_upload_worker_pipeline_reaches_ready(tmp_path: Path, monkeypatch) -> None:
    ffmpeg = _required_tool("CINEMA_E2E_FFMPEG", "ffmpeg")
    ffprobe = _required_tool("CINEMA_E2E_FFPROBE", "ffprobe")
    packager = _required_tool("CINEMA_E2E_PACKAGER", "packager")

    engine = create_engine(f"sqlite:///{tmp_path / 'cinema.db'}")
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    Base.metadata.create_all(engine)

    source_path = tmp_path / "wedding.mp4"
    subtitle_path = tmp_path / "wedding.srt"
    clip = os.getenv("CINEMA_TEST_CLIP")
    if clip:
        shutil.copyfile(clip, source_path)
    else:
        _create_source(ffmpeg, source_path)
    subtitle_path.write_text(
        "1\n00:00:00,000 --> 00:00:03,000\nWelcome to the wedding.\n\n"
        "2\n00:00:03,000 --> 00:00:07,500\nA real end-to-end pipeline test.\n",
        encoding="utf-8",
    )

    original_settings = {
        "library_root": settings.library_root,
        "ffmpeg_binary": settings.ffmpeg_binary,
        "ffprobe_binary": settings.ffprobe_binary,
        "shaka_packager_binary": settings.shaka_packager_binary,
    }
    settings.library_root = tmp_path / "library"
    settings.ffmpeg_binary = ffmpeg
    settings.ffprobe_binary = ffprobe
    settings.shaka_packager_binary = packager
    monkeypatch.setattr(ingest_api, "SessionLocal", factory)
    monkeypatch.setattr(playback_api, "SessionLocal", factory)

    # Observe the actual storage handoff. A completed input must be gone
    # before the next track starts, including the audio-only invocations.
    from app.worker import handlers
    package_track = handlers.package_track
    packaged = []

    def observe_track(root, row, *args, **kwargs):
        source = Path(row.path)
        assert not (root / ".packaging").exists()
        size = source.stat().st_size
        count = package_track(root, row, *args, **kwargs)
        assert not source.exists()
        assert Path(row.path).is_file() and not (root / ".packaging").exists()
        packaged.append((row.id, size, sum(p.stat().st_size for p in Path(row.path).parent.iterdir())))
        return count

    monkeypatch.setattr(handlers, "package_track", observe_track)

    try:
        video_upload = UploadFile(
            filename="wedding.mp4",
            file=BytesIO(source_path.read_bytes()),
        )
        subtitle_upload = UploadFile(
            filename="wedding.srt",
            file=BytesIO(subtitle_path.read_bytes()),
        )
        result = ingest_api.ingest("Wedding", video_upload, subtitle_upload)

        with factory() as session:
            job = session.get(ProcessingJob, result["job_id"])
            asset = session.get(Asset, result["asset_id"])
            version = session.scalar(
                select(AssetVersion).where(
                    AssetVersion.id == job.asset_version_id if job else False
                )
            )
            assert job is not None
            assert asset is not None
            assert version is not None
            assert job.status == "QUEUED"
            assert asset.state == "PROCESSING"

        services = ProductionServices(
            ffmpeg_binary=ffmpeg,
            packager_binary=packager,
            use_videotoolbox=True,
        )
        runtime = WorkerRuntime(
            factory,
            lambda: OfflinePipeline(build_production_handlers(services)),
            "worker-real-e2e",
            poll_interval_seconds=0.01,
        )
        run = runtime.run_once()

        with factory() as session:
            finished_job = session.get(ProcessingJob, result["job_id"])
            failed_stages = session.scalars(
                select(JobStage)
                .where(
                    JobStage.job_id == result["job_id"],
                    JobStage.status == "FAILED",
                )
            ).all()
        assert run.claimed is not None
        assert run.claimed.job_id == result["job_id"]
        assert finished_job is not None
        assert run.completed is True, (
            f"real pipeline stopped at stage={finished_job.current_stage!r}, "
            f"status={finished_job.status!r}, error={finished_job.error_message!r}, "
            f"failed_stages={[stage.stage for stage in failed_stages]!r}"
        )

        with factory() as session:
            asset = session.get(Asset, result["asset_id"])
            assert asset is not None
            version = session.scalar(
                select(AssetVersion)
                .where(AssetVersion.asset_id == asset.id)
                .order_by(AssetVersion.version.desc())
                .limit(1)
            )
            assert version is not None
            job = session.get(ProcessingJob, result["job_id"])
            stages = session.scalars(
                select(JobStage)
                .where(JobStage.job_id == result["job_id"])
                .order_by(JobStage.id)
            ).all()
            videos = session.scalars(
                select(VideoRendition).where(VideoRendition.asset_version_id == version.id)
            ).all()
            audios = session.scalars(
                select(AudioRendition).where(AudioRendition.asset_version_id == version.id)
            ).all()
            subtitles = session.scalars(
                select(SubtitleTrack).where(SubtitleTrack.asset_version_id == version.id)
            ).all()
            iframe = session.scalar(
                select(IFrameSet).where(IFrameSet.asset_version_id == version.id)
            )
            qc = session.scalar(
                select(QCReport).where(
                    QCReport.asset_version_id == version.id,
                    QCReport.passed.is_(True),
                )
            )
            qualification = session.scalar(
                select(PlaybackQualification).where(
                    PlaybackQualification.asset_version_id == version.id,
                    PlaybackQualification.passed.is_(True),
                )
            )

            published_dir = (
                Path(settings.library_root)
                / "assets"
                / asset.id
                / "versions"
                / "v001"
                / "published"
            )
            staging_dir = (
                Path(settings.library_root)
                / "assets"
                / asset.id
                / "versions"
                / "v001"
                / ".staging"
            )
            assert asset.state == "READY"
            assert version.status == "PUBLISHED"
            assert job is not None and job.status == "COMPLETED"
            assert len(stages) == 22
            assert all(stage.status == "COMPLETED" for stage in stages)
            by_stage = {stage.stage: stage for stage in stages}
            assert by_stage["CLEANUP"].status == "COMPLETED"
            assert videos and all(row.ready and Path(row.path).is_file() for row in videos)
            assert audios and all(row.ready and Path(row.path).is_file() for row in audios)
            assert subtitles and all(
                row.valid and Path(row.webvtt_path).is_file() for row in subtitles
            )
            assert iframe is not None and iframe.ready and Path(iframe.playlist_path).is_file()
            assert qc is not None and qualification is not None
            import json
            proofs = [json.loads(q.evidence_json) for q in session.scalars(
                select(PlaybackQualification).where(PlaybackQualification.asset_version_id == version.id)
            )]
            assert {q["capability_family"] for q in proofs} == {"hevc-sdr", "h264-sdr"}
            assert all(q["hardware"] and q["first_frame"] and q["audio_start"] and
                       q["subtitles_available"] and q["displayed_width"] > 0 for q in proofs)
            assert Path(version.source_path).is_file()
            report = json.loads(qc.report_json)
            print("Playback", [(q["capability_family"], q["decoder"], q["displayed_width"]) for q in proofs])
            print("Final checks", [(r["codec"], r["width"], round(r["score"], 2), r["status"],
                  r["longest_sync_run"]) for r in report["video_renditions"]])
            assert published_dir.is_dir()
            assert (published_dir / "master.m3u8").is_file()
            assert not staging_dir.exists()
            # CLEANUP reclaimed the encode intermediates; rows point at
            # the packaged playlists players actually read.
            assert not (published_dir / "video").exists()
            assert not (published_dir / ".package-receipts").exists()
            assert not (published_dir / ".packaging").exists()
            assert {i for i, _, _ in packaged} == {r.id for r in [*videos, *audios]}
            sizes = [n for _, n, _ in packaged[:len(videos) + len(audios)]]
            assert sizes == sorted(sizes, reverse=True)
            print("Packaging sizes (input, output)", [(a, b) for _, a, b in packaged])
            assert all("package" in row.path for row in videos)

        playback = playback_api.playback(result["asset_id"])
        assert playback.master_manifest_url == f"/media/{result['asset_id']}/v/1/master.m3u8"
        assert len(playback.subtitle_urls) == 1
        assert {"hevc-sdr", "h264-sdr"} <= set(playback.media_family_manifests)
        assert playback.quality is not None
        if clip and max(v.width for v in videos) == 3840:
            assert playback.family_widths["hevc-sdr"] == [1280, 1920, 2560, 3840]
            assert playback.family_widths["h264-sdr"] == [1280, 1920]
            assert all(q["displayed_width"] == (3840 if q["capability_family"] == "hevc-sdr" else 1920)
                       for q in proofs)
    finally:
        settings.library_root = original_settings["library_root"]
        settings.ffmpeg_binary = original_settings["ffmpeg_binary"]
        settings.ffprobe_binary = original_settings["ffprobe_binary"]
        settings.shaka_packager_binary = original_settings["shaka_packager_binary"]
