from __future__ import annotations

from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.db import Asset, AssetVersion, Base, ProcessingJob
from app.domain.models import ProcessingStage
from app.storage.filesystem import LibraryStorage
from app.worker.handlers import ProductionHandlers
from app.worker.pipeline import StageContext


def _session(tmp_path: Path) -> tuple[sessionmaker[Session], LibraryStorage]:
    engine = create_engine(f"sqlite:///{tmp_path / 'handlers.db'}")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, expire_on_commit=False), LibraryStorage(tmp_path / "library")


def test_production_handlers_cover_every_processing_stage() -> None:
    handlers = ProductionHandlers().build()
    assert set(handlers) == set(ProcessingStage)
    assert all(callable(handler) for handler in handlers.values())


def test_probe_handler_persists_duration_and_receives_context(tmp_path: Path, monkeypatch) -> None:
    session_factory, storage = _session(tmp_path)
    source = tmp_path / "source.mov"
    source.write_bytes(b"source")

    from app.media.probe import SourceAudioFacts, SourceProbe, SourceVideoFacts

    fake_probe = SourceProbe(
        format_name="mov",
        duration_seconds=12.5,
        video=SourceVideoFacts(
            width=1920,
            height=1080,
            fps=24.0,
            duration_seconds=12.5,
            video_codec="h264",
            color_primaries="bt709",
            transfer="bt709",
            matrix="bt709",
            hdr=False,
            dolby_vision=False,
            profile="High",
            pixel_format="yuv420p",
        ),
        audio=(
            SourceAudioFacts(
                codec="aac",
                channels=2,
                sample_rate=48000,
                language="eng",
                bitrate_bps=160000,
                channel_layout="stereo",
            ),
        ),
    )
    monkeypatch.setattr("app.worker.handlers.probe_file", lambda _path: fake_probe)

    with session_factory() as session:
        session.add(Asset(id="a", title="A", state="PROCESSING"))
        session.add(
            AssetVersion(
                id="v",
                asset_id="a",
                version=1,
                source_path=str(source),
                staging_path=str(storage.staging_dir("a")),
                source_sha256="abc",
            )
        )
        session.add(
            ProcessingJob(
                id="j",
                asset_id="a",
                asset_version_id="v",
                status="RUNNING",
                current_stage="PROBE",
            )
        )
        session.commit()

        context = StageContext(
            asset_id="a",
            job_id="j",
            stage=ProcessingStage.PROBE,
            session=session,
            storage=storage,
            is_cancel_requested=lambda: False,
            heartbeat=lambda: None,
            previous_outputs={},
        )
        output = ProductionHandlers().probe(context)

        assert output == ("PROBE_COMPLETE",)
        assert session.get(Asset, "a").duration_seconds == 12.5


def test_missing_family_manifest_blocks_browser_qualification(tmp_path: Path) -> None:
    session_factory, storage = _session(tmp_path)
    master = storage.version_dir("a", 1) / "master.m3u8"
    master.write_text("#EXTM3U\n#EXT-X-VERSION:7\n", encoding="utf-8")

    with session_factory() as session:
        session.add(Asset(id="a", title="A", state="PROCESSING"))
        session.add(
            AssetVersion(
                id="v",
                asset_id="a",
                version=1,
                source_path=str(tmp_path / "source.mov"),
                staging_path=str(master.parent),
                source_sha256="abc",
            )
        )
        from app.db import AudioRendition

        session.add(
            AudioRendition(
                id="audio",
                asset_version_id="v",
                codec="aac",
                channels=2,
                sample_rate_hz=48000,
                bitrate_bps=160000,
                path=str(tmp_path / "audio.m4a"),
                ready=True,
            )
        )
        session.add(
            ProcessingJob(
                id="j",
                asset_id="a",
                asset_version_id="v",
                status="RUNNING",
                current_stage="BROWSER_QUALIFICATION",
            )
        )
        session.commit()
        context = StageContext(
            asset_id="a",
            job_id="j",
            stage=ProcessingStage.BROWSER_QUALIFICATION,
            session=session,
            storage=storage,
            is_cancel_requested=lambda: False,
            heartbeat=lambda: None,
            previous_outputs={},
        )

        import pytest
        with pytest.raises(RuntimeError, match="No family masters"):
            ProductionHandlers().browser_qualification(context)


def test_publish_handler_queries_cast_and_dispatches_convex(tmp_path: Path, monkeypatch) -> None:
    # This unit test covers catalog dispatch. Avoid loading a multi-GB
    # recommendation model for a mock movie with no dialogue or pictures.
    import sys
    from types import SimpleNamespace
    monkeypatch.setitem(sys.modules, "app.analysis.embedding", SimpleNamespace(
        embedding_engine=SimpleNamespace(embed_movie_multimodal=lambda **kw: ([], [])),
    ))
    session_factory, storage = _session(tmp_path)
    version_dir = storage.version_dir("a", 1)
    (version_dir / "package").mkdir(parents=True, exist_ok=True)
    master = version_dir / "master.m3u8"
    master.write_text("#EXTM3U\n#EXT-X-VERSION:7\n", encoding="utf-8")

    from app.db import (
        AudioRendition,
        CastMember,
        IFrameSet,
        PlaybackQualification,
        QCReport,
        VideoRendition,
    )

    with session_factory() as session:
        asset = Asset(id="a", title="A Movie", state="PROCESSING", genres_json='["Action"]')
        version = AssetVersion(
            id="v",
            asset_id="a",
            version=1,
            source_path=str(tmp_path / "source.mov"),
            staging_path=str(master.parent),
            source_sha256="abc",
        )
        job = ProcessingJob(
            id="j",
            asset_id="a",
            asset_version_id="v",
            status="RUNNING",
            current_stage="PUBLISH",
        )
        session.add_all([
            asset,
            version,
            job,
            QCReport(id="qc-1", asset_version_id="v", passed=True),
            PlaybackQualification(id="pq-1", asset_version_id="v", browser="chrome", platform="mac", capability_family="hevc-sdr", passed=True),
            VideoRendition(id="vr-1", asset_version_id="v", codec="hevc", width=1920, height=1080, fps=24.0, bitrate_bps=2000000, path="v.mp4", ready=True),
            AudioRendition(id="ar-1", asset_version_id="v", codec="aac", channels=2, sample_rate_hz=48000, bitrate_bps=160000, path="a.m4a", ready=True),
            IFrameSet(id="ifs-1", asset_version_id="v", playlist_path="iframe.m3u8", interval_seconds=1.0, ready=True),
            CastMember(id="cm-1", asset_id="a", name="Lead Actor", cast_order=0),
        ])
        session.commit()

        synced_payloads = []
        monkeypatch.setattr("app.storage.convex_sync.sync_movie_to_convex", lambda payload, **kwargs: synced_payloads.append(payload))
        monkeypatch.setattr("app.analysis.cluster_naming.generate_editorial_chips", lambda **kwargs: [{"text": "Lead Actor", "icon": "user"}])
        monkeypatch.setattr("app.worker.handlers.publish_asset", lambda *args, **kwargs: None)

        context = StageContext(
            asset_id="a",
            job_id="j",
            stage=ProcessingStage.PUBLISH,
            session=session,
            storage=storage,
            is_cancel_requested=lambda: False,
            heartbeat=lambda: None,
            previous_outputs={},
        )

        assert ProductionHandlers().publish(context) == ("PUBLISHED",)
        assert len(synced_payloads) == 1
        assert synced_payloads[0]["title"] == "A Movie"
        assert synced_payloads[0]["spotlightChips"] == [{"text": "Lead Actor", "icon": "user"}]

