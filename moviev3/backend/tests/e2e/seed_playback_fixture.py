from __future__ import annotations

import hashlib
import json
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.config import settings
from app.db import Asset, AssetVersion, AudioRendition, Base, SubtitleTrack, VideoRendition

ASSET_ID = "e2e-browser-qualification"
DB_DIR = Path(__file__).resolve().parents[2] / "cinema-e2e"
DB_PATH = DB_DIR / "cinema.db"


def main() -> None:
    DB_DIR.mkdir(parents=True, exist_ok=True)
    if DB_PATH.exists():
        DB_PATH.unlink()
    settings.database_url = f"sqlite:///{DB_PATH}"
    engine = create_engine(settings.resolved_database_url())
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)

    media_root = (
        Path(__file__).resolve().parents[3]
        / "frontend"
        / "public"
        / "e2e-media"
        / ASSET_ID
    )
    subtitle = media_root / "subtitles" / "en.vtt"
    if not subtitle.is_file():
        raise SystemExit(f"missing generated E2E subtitle fixture: {subtitle}")

    source_path = media_root / "source-placeholder.mp4"
    source_path.write_bytes(b"browser-qualification-fixture")
    source_sha = hashlib.sha256(source_path.read_bytes()).hexdigest()
    staging_path = Path(f"/e2e-media/{ASSET_ID}")

    with factory() as session:
        asset = Asset(
            id=ASSET_ID,
            title="Browser qualification fixture",
            state="READY",
            duration_seconds=8.0,
            master_manifest_url=f"/media/{ASSET_ID}/master.m3u8",
            quality_badges_json=json.dumps(
                {
                    "resolution": "480p",
                    "hdr": None,
                    "dolbyVision": False,
                    "audioChannels": 2,
                    "audioLabel": "Stereo",
                    "fps": 24,
                    "languages": ["en"],
                },
                separators=(",", ":"),
                sort_keys=True,
            ),
        )
        version = AssetVersion(
            id=f"{ASSET_ID}-v1",
            asset_id=ASSET_ID,
            version=1,
            source_path=str(source_path),
            staging_path=str(staging_path),
            published_path=str(media_root),
            source_sha256=source_sha,
            status="PUBLISHED",
        )
        video = VideoRendition(
            id="e2e-browser-video",
            asset_version_id=version.id,
            codec="h264",
            width=854,
            height=480,
            fps=24.0,
            bitrate_bps=900_000,
            path=str(media_root / "480p" / "index.m3u8"),
            ready=True,
        )
        audio = AudioRendition(
            id="e2e-browser-audio",
            asset_version_id=version.id,
            codec="aac",
            channels=2,
            sample_rate_hz=48_000,
            bitrate_bps=128_000,
            role="main",
            source_faithful=True,
            path=str(media_root / "480p" / "index.m3u8"),
            ready=True,
        )
        track = SubtitleTrack(
            id="e2e-browser-subtitle",
            asset_version_id=version.id,
            language="en",
            label="English",
            default_track=True,
            source_path=str(subtitle),
            webvtt_path=str(staging_path / "subtitles" / "en.vtt"),
            cue_count=2,
            valid=True,
        )
        session.add_all([asset, version, video, audio, track])
        session.commit()


if __name__ == "__main__":
    main()
