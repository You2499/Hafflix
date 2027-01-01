from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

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
    process.stderr.readline.return_value = ""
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
    assert single_command[single_command.index("-force_key_frames") + 1] == "5.000000,6.000000"
    assert "-flags" in single_command
    assert "+cgop" in single_command


def _spec(**overrides):
    args = dict(
        width=640,
        height=360,
        codec="h264",
        quality_target=94.0,
        max_bitrate_bps=800_000,
    )
    args.update(overrides)
    if args.get("dolby_vision_profile") is not None and args.get("codec") == "h264":
        args["codec"] = "hevc"
    return VideoRenditionSpec(**args)


def test_chunk_allocations_group_scenes_with_weighted_rates() -> None:
    scenes = (
        SceneComplexity(0, 0.0, 8.0, 0.1, 0.1, 0.0, 0.1),
        SceneComplexity(1, 8.0, 20.0, 0.9, 0.9, 0.0, 0.9),
        SceneComplexity(2, 20.0, 26.0, 0.1, 0.1, 0.0, 0.1),
        SceneComplexity(3, 26.0, 40.0, 0.9, 0.9, 0.0, 0.9),
    )
    allocations = allocate_scene_bitrates(scenes, 1_000_000)
    chunks = Encoder._chunk_allocations(allocations)
    # 60s floor: 40s of scenes stay one chunk (old 12s floor made two).
    assert len(chunks) == 1
    assert chunks[0][:2] == (0.0, 40.0)
    # File-wide weighted mean still equals the converged target.
    total = sum(dur * rate for _, dur, rate in chunks)
    assert abs(total / 40.0 - 1_000_000) < 5_000


def test_chunk_cap_merges_smallest_neighbours() -> None:
    chunks = [(float(i * 70), 70.0, 1_000_000) for i in range(100)]
    capped = Encoder._cap_chunks(chunks)
    assert len(capped) == Encoder._MAX_CHUNKS
    assert abs(sum(d for _, d, _ in capped) - 7000.0) < 1e-6
    assert capped[0][0] == 0.0


def test_chunk_allocations_merge_tiny_trailing_remainder() -> None:
    scenes = (
        SceneComplexity(0, 0.0, 13.0, 0.5, 0.5, 0.0, 0.5),
        SceneComplexity(1, 13.0, 16.0, 0.5, 0.5, 0.0, 0.5),
    )
    chunks = Encoder._chunk_allocations(allocate_scene_bitrates(scenes, 1_000_000))
    assert len(chunks) == 1
    assert chunks[0][:2] == (0.0, 16.0)


def test_scene_aware_encoder_single_pass_for_calm_titles(tmp_path: Path) -> None:
    # Adaptive gate: <150 scenes take single-pass (forced cuts + capped VBR).
    source = tmp_path / "source.mov"
    source.write_bytes(b"source")
    spec = _spec()
    scenes = (
        SceneComplexity(0, 0.0, 15.0, 0.1, 0.1, 0.0, 0.1),
        SceneComplexity(1, 15.0, 30.0, 0.9, 0.9, 0.0, 0.9),
    )
    allocations = allocate_scene_bitrates(scenes, 800_000)
    encoder = Encoder(ffmpeg_binary="ffmpeg")
    commands: list[list[str]] = []

    def fake_run(command: list[str], partial: Path, _cancel, **_kwargs) -> None:
        commands.append(command)
        partial.parent.mkdir(parents=True, exist_ok=True)
        partial.write_bytes(b"encoded")

    with patch.object(encoder, "_run", side_effect=fake_run):
        encoded = encoder.encode_video_scene_aware(
            source, spec, tmp_path / "video", allocations
        )

    assert encoded.path.exists()
    assert encoded.bitrate_bps == 800_000
    # Single pass: one encode, forced scene cuts, no concat.
    assert len(commands) == 1
    assert "-force_key_frames" in commands[0]
    assert "concat" not in commands[0]


def test_scene_aware_encoder_splits_budgets_per_chunk(tmp_path: Path) -> None:
    # Busy title (>=150 scenes): chunked with per-chunk ceilings + concat.
    source = tmp_path / "source.mov"
    source.write_bytes(b"source")
    spec = _spec()
    scenes = tuple(
        SceneComplexity(i, float(i * 30), float(i * 30 + 30), 0.1 if i < 80 else 0.9, 0.1 if i < 80 else 0.9, 0.0, 0.1 if i < 80 else 0.9)
        for i in range(160)
    )
    allocations = allocate_scene_bitrates(scenes, 800_000)
    encoder = Encoder(ffmpeg_binary="ffmpeg")
    commands: list[list[str]] = []

    def fake_run(command: list[str], partial: Path, _cancel, **_kwargs) -> None:
        commands.append(command)
        partial.parent.mkdir(parents=True, exist_ok=True)
        partial.write_bytes(b"encoded")

    with patch.object(encoder, "_run", side_effect=fake_run):
        encoded = encoder.encode_video_scene_aware(
            source, spec, tmp_path / "video", allocations
        )

    assert encoded.path.exists()
    assert encoded.bitrate_bps == 800_000
    # N per-scene segments plus one stream-copy concat, capped at 80.
    assert len(commands) <= 81
    assert len(commands) > 2
    seg_a, seg_mid, concat = commands[0], commands[len(commands) // 2], commands[-1]
    assert "-ss" in seg_a and "-ss" in seg_mid
    rate_a = int(seg_a[seg_a.index("-b:v") + 1])
    rate_mid = int(seg_mid[seg_mid.index("-b:v") + 1])
    # Calm opening budgets below the complex half at the same mean.
    assert rate_a < 800_000 < rate_mid
    assert "concat" in concat
    assert "-c" in concat


def test_scene_aware_encoder_skips_segmentation_for_dolby_vision(tmp_path: Path) -> None:
    source = tmp_path / "source.mov"
    source.write_bytes(b"source")
    spec = _spec(dolby_vision_profile=5)
    scenes = (
        SceneComplexity(0, 0.0, 15.0, 0.5, 0.5, 0.0, 0.5),
        SceneComplexity(1, 15.0, 30.0, 0.5, 0.5, 0.0, 0.5),
    )
    allocations = allocate_scene_bitrates(scenes, 800_000)
    encoder = Encoder(ffmpeg_binary="ffmpeg")
    commands: list[list[str]] = []

    def fake_run(command: list[str], partial: Path, _cancel, **_kwargs) -> None:
        commands.append(command)
        partial.parent.mkdir(parents=True, exist_ok=True)
        partial.write_bytes(b"encoded")

    with patch.object(encoder, "_run", side_effect=fake_run), pytest.raises(ValueError, match="Dolby Vision"):
        encoder.encode_video_scene_aware(source, spec, tmp_path / "video", allocations)
    assert commands == []


def test_segment_progress_offsets_onto_file_timeline() -> None:
    seen: list[dict] = []
    report = Encoder._offset_progress(seen.append, 15.0, "2/40")
    assert report is not None
    report({"time": "00:00:05.000", "frame": 120})
    assert seen[0]["time"] == "00:00:20.000"
    assert seen[0]["frame"] == 120
    assert seen[0]["chunk"] == "2/40"


def _rung_spec(codec: str, *, tonemap: bool = False, dv: int | None = None) -> VideoRenditionSpec:
    from app.encode.planner import VideoRenditionSpec as Spec

    return Spec(
        width=1920,
        height=1080,
        codec=codec,  # type: ignore[arg-type]
        quality_target=94.0,
        max_bitrate_bps=5_000_000,
        color_primaries="bt709",
        transfer="bt709",
        matrix="bt709",
        dolby_vision_profile=dv,
        tonemap_sdr=tonemap,
    )


def test_videotoolbox_resolution_matrix() -> None:
    resolve = Encoder._resolve_use_videotoolbox
    # Tone-mapped SDR may use hardware: tonemap+setparams stamps correct
    # frame tags first (probed bt709 VUI on VT output).
    assert resolve(_rung_spec("h264", tonemap=True), True) is True
    assert resolve(_rung_spec("hevc", tonemap=True), True) is True
    # AV1 has no Apple Silicon hardware encoder, ever.
    assert resolve(_rung_spec("h264"), True) is True
    assert resolve(_rung_spec("hevc"), True) is True
    for codec, vt in (("av1", True), ("hevc", False)):
        with pytest.raises(ValueError, match="VideoToolbox"):
            resolve(_rung_spec(codec), vt)


def _sample_command(tmp_path: Path, codec: str) -> list[str]:
    encoder = Encoder(ffmpeg_binary="ffmpeg")
    source = tmp_path / "source.mov"
    source.write_bytes(b"source")
    spec = VideoRenditionSpec(
        width=1920,
        height=1080,
        codec=codec,  # type: ignore[arg-type]
        quality_target=90.0,
        max_bitrate_bps=5_000_000,
    )
    commands: list[list[str]] = []

    def fake_run(command: list[str], partial: Path, _cancel, **_kwargs) -> None:
        commands.append(command)
        partial.parent.mkdir(parents=True, exist_ok=True)
        partial.write_bytes(b"encoded")

    with patch.object(encoder, "_run", side_effect=fake_run):
        encoder.encode_video_sample(
            source, spec, tmp_path / "out.mp4", duration_seconds=8.0
        )
    assert len(commands) == 1
    return commands[0]


def test_samples_require_the_production_hardware_codec(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="VideoToolbox"):
        _sample_command(tmp_path, "av1")
    for codec in ("h264", "hevc"):
        command = _sample_command(tmp_path, codec)
        assert command[command.index("-c:v") + 1] == f"{codec}_videotoolbox"
        assert command[command.index("-allow_sw") + 1] == "0"
        assert "-hwaccel" in command


def test_resume_skips_only_verified_chunks(tmp_path: Path) -> None:
    source = tmp_path / "raw.mov"
    source.write_bytes(b"raw")
    out = tmp_path / "video"
    scenes = tuple(SceneComplexity(i, i*30, (i+1)*30, .3, .3, 0, .1 if i < 80 else .9)
                   for i in range(160))
    allocations = allocate_scene_bitrates(scenes, 800_000)
    encoder = Encoder(ffmpeg_binary="ffmpeg")
    calls = []

    def run(command, partial, cancel, **kwargs):
        calls.append(partial.name)
        partial.write_bytes(b"data")
        if len(calls) == 2:
            raise RuntimeError("timeout")

    with patch.object(encoder, "_run", side_effect=run):
        with pytest.raises(RuntimeError, match="timeout"):
            encoder.encode_video_scene_aware(source, _spec(), out, allocations)
        assert list(out.rglob("*.receipt"))
        encoder.encode_video_scene_aware(source, _spec(), out, allocations)
    assert calls[2] == calls[1] and calls.count(calls[0]) == 1
    assert not list(out.glob(".segments-*"))


def test_rate_trials_are_opt_in_and_part_of_the_checkpoint_recipe(tmp_path, monkeypatch):
    from app.qc.identity import encode_identity

    source = tmp_path / "raw.mov"
    source.write_bytes(b"raw")
    scenes = tuple(SceneComplexity(i, i*30, (i+1)*30, .3, .3, 0, .1 if i < 80 else .9)
                   for i in range(160))
    allocations = allocate_scene_bitrates(scenes, 800_000)
    encoder = Encoder()
    monkeypatch.delenv("CINEMA_EXACT_RATE_TRIALS", raising=False)
    default = encode_identity()
    with patch("app.encode.encoder.quiet_chunks", return_value={}) as plan, patch.object(
        encoder, "_run", side_effect=RuntimeError("stop before encoding")
    ):
        for enabled in (False, True):
            if enabled:
                monkeypatch.setenv("CINEMA_EXACT_RATE_TRIALS", "1")
                assert encode_identity() != default
            with pytest.raises(RuntimeError, match="stop before encoding"):
                encoder.encode_video_scene_aware(source, _spec(), tmp_path / "out", allocations, fps=24)
            assert plan.call_count == int(enabled)


def test_same_layout_audio_tracks_stay_distinct():
    from app.worker.handlers import ProductionHandlers as handlers
    streams = (SourceAudioFacts("aac", 6, 48000, "en", index=0),
               SourceAudioFacts("aac", 6, 48000, "fr", index=1))
    assert [handlers._audio_source("v", handlers._id("v", f"audio:{i}"), streams).language
            for i in range(3)] == ["en", "fr", "en"]
