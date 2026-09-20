from pathlib import Path
from unittest.mock import MagicMock, patch

from app.analysis.complexity import SceneComplexity
from app.encode.audio import plan_audio_delivery
from app.encode.encoder import Encoder
from app.encode.ffmpeg import build_audio_transcode_command
from app.encode.planner import VideoRenditionSpec
from app.encode.scene_rate import allocate_scene_bitrates
from app.media.probe import SourceAudioFacts


def test_aac_stays_source_faithful_for_browser_delivery() -> None:
    source = SourceAudioFacts("aac", 6, 48000, "en", 384000, "5.1")
    result = plan_audio_delivery(source, browser_compatible=True)
    assert result.transcode_required is False
    assert result.source_faithful is True
    assert (result.channels, result.sample_rate_hz) == (6, 48000)


def test_opus_stays_source_faithful_for_browser_delivery() -> None:
    source = SourceAudioFacts("opus", 2, 48000, "en", 192000, "stereo")
    result = plan_audio_delivery(source, browser_compatible=True)
    assert result.transcode_required is False
    assert result.source_faithful is True


def test_pcm_uses_format_only_aac_compatibility_transcode() -> None:
    source = SourceAudioFacts("pcm_s24le", 2, 48000, "en", None, "stereo")
    result = plan_audio_delivery(source, browser_compatible=True)
    assert result.codec == "aac"
    assert result.transcode_required is True
    assert result.source_faithful is False

    command = build_audio_transcode_command(
        Path("in.mov"),
        Path("out.mp4"),
        channels=result.channels,
        sample_rate_hz=result.sample_rate_hz,
        bitrate_bps=result.bitrate_bps,
    )
    assert command[command.index("-c:a") + 1] == "aac"
    assert command[command.index("-b:a") + 1] == str(result.bitrate_bps)
    assert command[command.index("-ac") + 1] == str(result.channels)
    assert command[command.index("-ar") + 1] == str(result.sample_rate_hz)


def test_encoder_cancellation_does_not_leave_partial_output(tmp_path: Path) -> None:
    encoder = Encoder(ffmpeg_binary="ffmpeg")
    source = tmp_path / "missing.mov"
    spec = VideoRenditionSpec(
        width=640,
        height=360,
        codec="h264",
        quality_target=94.0,
        max_bitrate_bps=800_000,
    )
    process = MagicMock()
    process.pid = 12345
    process.poll.return_value = None

    with (
        patch("app.encode.encoder.subprocess.Popen", return_value=process),
        patch.object(Encoder, "_terminate"),
    ):
        try:
            encoder.encode_video(source, spec, tmp_path, cancel=lambda: True)
        except RuntimeError as exc:
            assert str(exc) == "video encode cancelled"
        else:
            raise AssertionError("expected cancellation to abort encoding")

    assert not list(tmp_path.glob("*.partial"))
    assert not (tmp_path / "h264-640x360.mp4").exists()


def test_scene_aware_encoder_uses_continuous_pass_with_forced_key_frames(tmp_path: Path) -> None:
    source = tmp_path / "source.mov"
    source.write_bytes(b"source")
    spec = VideoRenditionSpec(
        width=1280,
        height=720,
        codec="h264",
        quality_target=94.0,
        max_bitrate_bps=1_000_000,
    )
    scenes = (
        SceneComplexity(0, 0.0, 5.0, 0.1, 0.1, 0.0, 0.1),
        SceneComplexity(1, 5.0, 10.0, 0.9, 0.9, 0.0, 0.9),
    )
    allocations = allocate_scene_bitrates(scenes, 1_000_000)
    encoder = Encoder(ffmpeg_binary="ffmpeg")
    commands: list[list[str]] = []

    def fake_run(command: list[str], partial: Path, _cancel, **_kwargs) -> None:
        commands.append(command)
        partial.parent.mkdir(parents=True, exist_ok=True)
        partial.write_bytes(b"encoded")

    with patch.object(encoder, "_run", side_effect=fake_run):
        encoded = encoder.encode_video_scene_aware(
            source,
            spec,
            tmp_path / "video",
            allocations,
        )

    assert encoded.path.exists()
    assert len(commands) == 1
    single_command = commands[0]
    assert "-force_key_frames" in single_command
    assert single_command[single_command.index("-force_key_frames") + 1] == "5.000000"
    assert "-flags" in single_command
    assert "+cgop" in single_command
