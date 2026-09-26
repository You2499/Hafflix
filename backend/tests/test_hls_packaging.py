from pathlib import Path

import pytest

from app.package.cmaf import CmafAudioInput, CmafVideoInput, build_shaka_command
from app.package.hls import HlsAudioGroup, HlsAuthor, HlsVideoVariant, write_master


def test_hls_master_orders_variants_by_bandwidth_and_preserves_range() -> None:
    author = HlsAuthor(
        variants=(
            HlsVideoVariant(
                "2160.m3u8",
                12_000_000,
                11_000_000,
                3840,
                2160,
                "hvc1.2.4.L153.B0",
                29.97,
                "HLG",
            ),
            HlsVideoVariant(
                "1080.m3u8",
                5_000_000,
                4_700_000,
                1920,
                1080,
                "hvc1.1.6.L120.B0",
                29.97,
                "HLG",
            ),
        ),
        audio_groups=(
            HlsAudioGroup(
                "audio", "Stereo", "audio/stereo.m3u8", "en", "mp4a.40.2", "2", True
            ),
            HlsAudioGroup(
                "audio", "5.1 Surround", "audio/51.m3u8", "en", "mp4a.40.2", "6", False
            ),
        ),
    )
    master = author.render_master()
    assert master.index("1080.m3u8") < master.index("2160.m3u8")
    assert 'AUDIO="audio"' in master
    assert "VIDEO-RANGE=HLG" in master
    assert "#EXT-X-MEDIA:TYPE=AUDIO" in master
    assert "DEFAULT=YES,AUTOSELECT=YES" in master
    assert "DEFAULT=NO,AUTOSELECT=NO" in master
    assert master.startswith("#EXTM3U")


def test_shaka_plan_uses_six_second_cmaf_segments_and_static_hls() -> None:
    plan = build_shaka_command(
        (CmafVideoInput(Path("in.mp4"), Path("out"), "video-1080"),),
        (CmafAudioInput(Path("audio.mp4"), Path("out"), "audio-en", "en"),),
        Path("out"),
        segment_duration=6.0,
    )
    assert plan.command[0] == "packager"
    assert "--segment_duration=6" in plan.command
    assert "--fragment_duration=6" in plan.command
    assert "--generate_static_live_mpd=false" in plan.command
    assert any("stream=video" in item for item in plan.command)
    assert any("stream=audio" in item and "language=en" in item for item in plan.command)
    assert any(item.startswith("--hls_master_playlist_output=") for item in plan.command)


def test_shaka_plan_rejects_invalid_inputs() -> None:
    video = CmafVideoInput(Path("in.mp4"), Path("out"), "video")
    with pytest.raises(ValueError, match="at least one video"):
        build_shaka_command((), (), Path("out"))
    with pytest.raises(ValueError, match="segment duration"):
        build_shaka_command((video,), (), Path("out"), 0)


def test_hls_author_rejects_missing_variant_fields() -> None:
    author = HlsAuthor((HlsVideoVariant("", 1000, 1000, 1920, 1080, "hvc1", 30.0),))
    with pytest.raises(ValueError, match="URI"):
        author.render_master()


def test_write_master_creates_parent_and_static_manifest(tmp_path: Path) -> None:
    variant = HlsVideoVariant(
        "video.m3u8", 1_000_000, 900_000, 1280, 720, "avc1.64001f", 30.0
    )
    author = HlsAuthor((variant,))
    target = tmp_path / "publish" / "master.m3u8"
    write_master(author, target)
    assert target.read_text(encoding="utf-8").count("#EXT-X-STREAM-INF:") == 1
