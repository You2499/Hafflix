from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db import (
    Asset,
    AssetVersion,
    AudioRendition,
    Base,
    IFrameSet,
    PlaybackQualification,
    ProcessingJob,
    QCReport,
    SubtitleTrack,
    VideoRendition,
)
from app.qc import publication as publication_api
from app.storage.filesystem import LibraryStorage


@pytest.fixture
def session_factory(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'db.sqlite'}")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, expire_on_commit=False)


def _ready_state(session_factory, tmp_path: Path):
    asset = Asset(id="asset-1", title="Test", state="PROCESSING")
    source = tmp_path / "source.mp4"
    source.write_text("source", encoding="utf-8")
    version = AssetVersion(
        id="version-1",
        asset_id=asset.id,
        version=1,
        source_path=str(source),
        staging_path=str(tmp_path / "staging"),
        source_sha256="source-hash",
    )
    job = ProcessingJob(
        id="job-1",
        asset_id=asset.id,
        asset_version_id=version.id,
        status="RUNNING",
    )
    video_path = tmp_path / "video.mp4"
    audio_path = tmp_path / "audio.m4a"
    subtitle_path = tmp_path / "subtitle.vtt"
    iframe_path = tmp_path / "iframe.m3u8"
    for path in (video_path, audio_path, subtitle_path, iframe_path):
        path.write_text("x", encoding="utf-8")
    videos = [
        VideoRendition(
            id="video-1",
            asset_version_id=version.id,
            codec="h264",
            width=1920,
            height=1080,
            fps=30.0,
            bitrate_bps=1,
            path=str(video_path),
            ready=True,
        )
    ]
    audios = [
        AudioRendition(
            id="audio-1",
            asset_version_id=version.id,
            codec="aac",
            channels=2,
            sample_rate_hz=48000,
            bitrate_bps=128000,
            role="main",
            source_faithful=True,
            path=str(audio_path),
            ready=True,
        )
    ]
    subtitles = [
        SubtitleTrack(
            id="subtitle-1",
            asset_version_id=version.id,
            language="und",
            label="English",
            default_track=True,
            source_path=str(subtitle_path),
            webvtt_path=str(subtitle_path),
            cue_count=1,
            valid=True,
        )
    ]
    iframe = IFrameSet(
        id="iframe-1",
        asset_version_id=version.id,
        playlist_path=str(iframe_path),
        interval_seconds=2.0,
        ready=True,
    )
    storage = LibraryStorage(tmp_path / "library")
    version_dir = storage.version_dir(asset.id, version.version)
    package_dir = version_dir / "package"
    (package_dir / "video-1").mkdir(parents=True)
    (package_dir / "audio-1").mkdir(parents=True)
    (package_dir / "video-1" / "playlist.m3u8").write_text(
        "#EXTM3U\n", encoding="utf-8"
    )
    (package_dir / "audio-1" / "playlist.m3u8").write_text(
        "#EXTM3U\n", encoding="utf-8"
    )
    master = version_dir / "master.m3u8"
    master.write_text("#EXTM3U\n", encoding="utf-8")

    import json
    from app.qc.identity import package_identity, player_identity
    (version_dir / "master-h264-sdr.m3u8").write_bytes(master.read_bytes())
    identity = package_identity(version_dir, version.source_sha256)
    with session_factory() as session:
        session.add_all(
            [
                asset,
                version,
                job,
                *videos,
                *audios,
                *subtitles,
                iframe,
                QCReport(
                    id="qc-1",
                    asset_version_id=version.id,
                    passed=True,
                    report_json=json.dumps({
                        "package_identity": identity, "families": ["h264-sdr"],
                        "video_renditions": [{
                            "codec": "h264", "width": 1920, "height": 1080,
                            "target": 94, "score": 96, "windows": [{"score": 96}],
                            "search_window": {"score": 95, "timestamp": 15}, "chunk_checks": [],
                            "search_recheck": {"score": 95, "timestamp": 15}, "recheck_status": "met",
                            "status": "met", "packaged_status": "met",
                            "search_status": "met", "chunk_status": "unmeasured",
                        }],
                    }),
                ),
                PlaybackQualification(
                    id="browser-1",
                    asset_version_id=version.id,
                    browser="chromium",
                    platform="linux",
                    capability_family="h264-sdr",
                    passed=True,
                    evidence_json=json.dumps({
                        "package_identity": identity, "player_identity": player_identity(),
                        "capability_family": "h264-sdr", "first_frame": True,
                        "audio_start": True, "manifest_retrievable": True,
                        "subtitles_available": True, "hardware": True,
                        "top_resolution": True, "sustained": True,
                    }),
                ),
            ]
        )
        session.commit()

    return asset, version, job, storage, master


def _patch_validation(monkeypatch) -> None:
    monkeypatch.setattr(
        publication_api,
        "validate_source",
        lambda *_args: type("Report", (), {"passed": True})(),
    )
    monkeypatch.setattr(
        publication_api,
        "validate_hls_master",
        lambda *_args: (True, ()),
    )


def test_durable_evidence_uses_records_and_files_not_checkpoint_tokens(
    session_factory, tmp_path: Path, monkeypatch
) -> None:
    asset, version, job, storage, _ = _ready_state(session_factory, tmp_path)
    _patch_validation(monkeypatch)

    with session_factory() as session:
        result = publication_api.build_publication_evidence(
            session, storage, asset, version, job
        )

    assert result.evidence.can_publish()
    assert result.failures == ()


def test_durable_evidence_rejects_missing_real_artifacts_even_when_records_exist(
    session_factory, tmp_path: Path, monkeypatch
) -> None:
    asset, version, job, storage, master = _ready_state(session_factory, tmp_path)
    master.unlink()
    _patch_validation(monkeypatch)

    with session_factory() as session:
        result = publication_api.build_publication_evidence(
            session, storage, asset, version, job
        )

    assert not result.evidence.can_publish()
    assert "MANIFESTS_PRESENT" in result.failures


def test_modified_package_invalidates_both_proofs(session_factory, tmp_path, monkeypatch):
    asset, version, job, storage, master = _ready_state(session_factory, tmp_path)
    _patch_validation(monkeypatch)
    master.write_text("#EXTM3U\n#changed\n")
    with session_factory() as session:
        result = publication_api.build_publication_evidence(session, storage, asset, version, job)
    assert {"QC_PASS", "BROWSER_PASS"} <= set(result.failures)
