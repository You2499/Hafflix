from pathlib import Path

from app.package.cmaf import CmafAudioInput, CmafVideoInput, build_shaka_command


def test_shaka_command_omits_unknown_audio_language() -> None:
    plan = build_shaka_command(
        videos=(
            CmafVideoInput(
                Path("/tmp/video.mp4"),
                Path("/tmp/package"),
                "video-1",
            ),
        ),
        audios=(
            CmafAudioInput(
                Path("/tmp/audio.m4a"),
                Path("/tmp/package"),
                "audio-1",
                "und",
            ),
        ),
        output_dir=Path("/tmp/package"),
    )

    audio_input = next(item for item in plan.command if "stream=audio" in item)
    assert "language=und" not in audio_input
    assert "playlist_name=/tmp/package/audio-1/playlist.m3u8" in audio_input
    assert ",stream=audio," in audio_input


def test_shaka_command_preserves_known_audio_language() -> None:
    plan = build_shaka_command(
        videos=(
            CmafVideoInput(
                Path("/tmp/video.mp4"),
                Path("/tmp/package"),
                "video-1",
            ),
        ),
        audios=(
            CmafAudioInput(
                Path("/tmp/audio.m4a"),
                Path("/tmp/package"),
                "audio-1",
                "en",
            ),
        ),
        output_dir=Path("/tmp/package"),
    )

    audio_input = next(item for item in plan.command if "stream=audio" in item)
    assert ",language=en," in audio_input
    assert "playlist_name=/tmp/package/audio-1/playlist.m3u8" in audio_input


def test_shaka_command_names_video_playlist() -> None:
    plan = build_shaka_command(
        videos=(
            CmafVideoInput(
                Path("/tmp/video.mp4"),
                Path("/tmp/package"),
                "video-1",
            ),
        ),
        audios=(),
        output_dir=Path("/tmp/package"),
    )

    video_input = next(item for item in plan.command if "stream=video" in item)
    assert "playlist_name=/tmp/package/video-1/playlist.m3u8" in video_input
