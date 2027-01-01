from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

from app.media.probe import SourceAudioFacts
from app.qc.audio import validate_audio_delivery
from app.qc.manifests import validate_hls_master
from app.qc.media import inspect_output, validate_asset_media, validate_iframe_playlist
from app.qc.playback import qualify_playback
from app.qc.subtitles import validate_webvtt
from app.qc.timestamps import validate_timestamps


def test_timestamp_qc_rejects_duration_and_negative_drift() -> None:
    result = validate_timestamps(100.0, 101.0, -0.2)
    assert result.passed is False
    assert result.duration_delta_seconds == 1.0
    assert result.audio_video_drift_seconds == 0.2
    assert len(result.failures) == 2


def test_timestamp_qc_accepts_policy_boundary() -> None:
    # Zero tolerance: one-frame epsilon 0.05s. 0.10 no longer passes.
    result = validate_timestamps(100.0, 100.05, 0.05)
    assert result.passed is True
    assert result.failures == ()
    assert validate_timestamps(100.0, 100.10, 0.0).passed is False
    assert validate_timestamps(100.0, 100.0, 0.10).passed is False


def test_audio_qc_rejects_track_mismatch_and_parameter_loss() -> None:
    source = (SourceAudioFacts("aac", 6, 48000, "en", 384000, "5.1"),)
    output = (
        SourceAudioFacts("aac", 0, 0, "en", None, None),
        SourceAudioFacts("aac", 2, 48000, "en", 192000, "stereo"),
    )
    result = validate_audio_delivery(source, output)
    assert result.passed is False
    assert "audio track count changed" in result.failures
    assert "audio parameters invalid at track 0" in result.failures


def test_audio_qc_rejects_missing_source_audio() -> None:
    output = (SourceAudioFacts("aac", 2, 48000, "en", 128000, "stereo"),)
    result = validate_audio_delivery((), output)
    assert result.passed is False
    assert result.failures == ("unexpected output audio rendition",)


def test_webvtt_qc_preserves_cue_count_and_order(tmp_path: Path) -> None:
    path = tmp_path / "captions.vtt"
    path.write_text(
        "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n\n00:00:03.000 --> 00:00:04.000\nWorld\n",
        encoding="utf-8",
    )
    assert validate_webvtt(path, 2) == (True, ())


def test_manifest_qc_rejects_variant_without_uri(tmp_path: Path) -> None:
    path = tmp_path / "master.m3u8"
    path.write_text(
        "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n",
        encoding="utf-8",
    )
    passed, failures = validate_hls_master(path)
    assert passed is False
    assert "manifest has a variant without a URI" in failures


def _write_media_playlist(
    root: Path,
    name: str = "video.m3u8",
    segment: str = "seg-1.m4s",
    duration: float = 6.0,
) -> None:
    (root / "init.mp4").write_bytes(b"init")
    (root / segment).write_bytes(b"segment")
    (root / name).write_text(
        "#EXTM3U\n"
        "#EXT-X-VERSION:7\n"
        "#EXT-X-TARGETDURATION:6\n"
        '#EXT-X-MAP:URI="init.mp4"\n'
        f"#EXTINF:{duration:.3f},\n"
        f"{segment}\n"
        "#EXT-X-ENDLIST\n",
        encoding="utf-8",
    )


def _write_master(
    root: Path,
    variant: str = "video.m3u8",
    codecs: str = "hvc1.1.6.L123.B0",
) -> Path:
    master = root / "master.m3u8"
    master.write_text(
        "#EXTM3U\n"
        "#EXT-X-VERSION:7\n"
        f'#EXT-X-STREAM-INF:BANDWIDTH=1000000,AVERAGE-BANDWIDTH=900000,RESOLUTION=1280x720,FRAME-RATE=24.000,CODECS="{codecs}",VIDEO-RANGE=PQ\n'
        f"{variant}\n",
        encoding="utf-8",
    )
    return master


def test_manifest_qc_validates_playlist_segments_and_init_segment(tmp_path: Path) -> None:
    _write_media_playlist(tmp_path)
    master = _write_master(tmp_path)
    passed, failures = validate_hls_master(master)
    assert passed is True
    assert failures == ()


def test_manifest_qc_rejects_missing_segment(tmp_path: Path) -> None:
    (tmp_path / "init.mp4").write_bytes(b"init")
    (tmp_path / "video.m3u8").write_text(
        "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:6\n"
        '#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6.000,\nmissing.m4s\n#EXT-X-ENDLIST\n',
        encoding="utf-8",
    )
    master = _write_master(tmp_path)
    passed, failures = validate_hls_master(master)
    assert passed is False
    assert any("missing segment" in failure for failure in failures)


def test_manifest_qc_accepts_distinct_hdr_variant_families(tmp_path: Path) -> None:
    _write_media_playlist(tmp_path, "pq.m3u8")
    (tmp_path / "hlg").mkdir()
    _write_media_playlist(tmp_path / "hlg", "hlg.m3u8")
    master = tmp_path / "master.m3u8"
    master.write_text(
        "#EXTM3U\n#EXT-X-VERSION:7\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=1000000,AVERAGE-BANDWIDTH=900000,RESOLUTION=1280x720,FRAME-RATE=24.000,CODECS="hvc1.1.6.L123.B0",VIDEO-RANGE=PQ\n'
        "pq.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=1100000,AVERAGE-BANDWIDTH=950000,RESOLUTION=1280x720,FRAME-RATE=24.000,CODECS="hvc1.2.4.L153.B0",VIDEO-RANGE=HLG\n'
        "hlg/hlg.m3u8\n",
        encoding="utf-8",
    )
    passed, failures = validate_hls_master(master)
    assert passed is True
    assert failures == ()


def test_manifest_qc_rejects_dolby_vision_without_hevc_base(tmp_path: Path) -> None:
    _write_media_playlist(tmp_path)
    master = tmp_path / "master.m3u8"
    master.write_text(
        "#EXTM3U\n#EXT-X-VERSION:7\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=1000000,AVERAGE-BANDWIDTH=900000,RESOLUTION=1280x720,FRAME-RATE=24.000,CODECS="avc1.640028",VIDEO-RANGE=PQ,SUPPLEMENTAL-CODECS="dvh1.08.06/db1p"\n'
        "video.m3u8\n",
        encoding="utf-8",
    )
    passed, failures = validate_hls_master(master)
    assert passed is False
    assert any("HEVC" in failure for failure in failures)


def test_media_qc_counts_packetized_audio_and_video(tmp_path: Path) -> None:
    path = tmp_path / "rendition.mp4"
    path.write_bytes(b"not-empty")
    payload = {
        "format": {"duration": "10.5"},
        "streams": [
            {"codec_type": "video", "nb_read_packets": "100"},
            {"codec_type": "audio", "nb_read_packets": "200"},
        ],
    }
    completed = type(
        "Completed",
        (),
        {"returncode": 0, "stdout": json.dumps(payload), "stderr": ""},
    )()
    with patch("app.qc.media.subprocess.run", return_value=completed):
        result = inspect_output(path, ffprobe_binary="ffprobe")
    assert result.passed is True
    assert result.video_packets == 100
    assert result.audio_packets == 200
    assert result.packet_count == 300


def test_media_qc_accepts_video_only_output(tmp_path: Path) -> None:
    path = tmp_path / "video.mp4"
    path.write_bytes(b"video")
    payload = {
        "format": {"duration": "10.0"},
        "streams": [{"codec_type": "video", "nb_read_packets": "120"}],
    }
    completed = type(
        "Completed",
        (),
        {"returncode": 0, "stdout": json.dumps(payload), "stderr": ""},
    )()
    with patch("app.qc.media.subprocess.run", return_value=completed):
        result = inspect_output(
            path,
            require_video=True,
            require_audio=False,
        )
    assert result.passed is True
    assert result.video_streams == 1
    assert result.audio_streams == 0


def test_asset_media_qc_validates_all_output_families(tmp_path: Path) -> None:
    video_path = tmp_path / "video" / "v1" / "video.mp4"
    audio_path = tmp_path / "audio" / "a1" / "audio.m4a"
    video_path.parent.mkdir(parents=True)
    audio_path.parent.mkdir(parents=True)
    video_path.write_bytes(b"video")
    audio_path.write_bytes(b"audio")

    package_dir = tmp_path / "package" / "v1"
    package_dir.mkdir(parents=True)
    (package_dir / "init.mp4").write_bytes(b"init")
    (package_dir / "seg-1.m4s").write_bytes(b"fragment")

    subtitles_dir = tmp_path / "subtitles"
    subtitles_dir.mkdir()
    (subtitles_dir / "subtitle-1.vtt").write_text(
        "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n",
        encoding="utf-8",
    )

    trickplay_dir = tmp_path / "trickplay"
    trickplay_dir.mkdir()
    (trickplay_dir / "iframe-00000.ts").write_bytes(b"iframe")
    (trickplay_dir / "iframe.m3u8").write_text(
        "#EXTM3U\n"
        "#EXT-X-VERSION:3\n"
        "#EXT-X-TARGETDURATION:2\n"
        "#EXT-X-I-FRAMES-ONLY\n"
        "#EXTINF:2.000,\n"
        "iframe-00000.ts\n"
        "#EXT-X-ENDLIST\n",
        encoding="utf-8",
    )

    payloads = [
        {
            "format": {"duration": "10.0"},
            "streams": [{"codec_type": "video", "nb_read_packets": "120"}],
        },
        {
            "format": {"duration": "10.0"},
            "streams": [{"codec_type": "audio", "nb_read_packets": "200"}],
        },
    ]
    completed = [
        type(
            "Completed",
            (),
            {"returncode": 0, "stdout": json.dumps(payload), "stderr": ""},
        )()
        for payload in payloads
    ]
    with patch("app.qc.media.subprocess.run", side_effect=completed):
        result = validate_asset_media(tmp_path, ffprobe_binary="ffprobe")

    assert result.passed is True
    assert len(result.video_results) == 1
    assert len(result.audio_results) == 1
    assert result.package_fragment_count == 1
    assert result.iframe_playlist is not None
    assert len(result.subtitle_paths) == 1
    assert result.failures == ()


def test_iframe_qc_rejects_missing_segment(tmp_path: Path) -> None:
    playlist = tmp_path / "iframe.m3u8"
    playlist.write_text(
        "#EXTM3U\n"
        "#EXT-X-VERSION:3\n"
        "#EXT-X-TARGETDURATION:2\n"
        "#EXT-X-I-FRAMES-ONLY\n"
        "#EXTINF:2.000,\n"
        "missing.ts\n"
        "#EXT-X-ENDLIST\n",
        encoding="utf-8",
    )
    passed, failures = validate_iframe_playlist(playlist)
    assert passed is False
    assert "I-frame playlist references missing segment: missing.ts" in failures


def test_playback_qualification_requires_all_runtime_signals() -> None:
    evidence = qualify_playback("chrome", "linux", "h264-sdr", True, True, True, False)
    assert evidence.passed is False


def _real_init(path: Path, transfer: str) -> None:
    """One-frame hardware H.264 file carrying an explicit transfer tag."""
    import subprocess

    primaries = "bt2020" if transfer == "smpte2084" else "bt709"
    matrix = "bt2020nc" if transfer == "smpte2084" else "bt709"
    path.parent.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-nostdin", "-y",
            "-f", "lavfi", "-i", "testsrc2=duration=0.2:size=640x360:rate=10",
            "-frames:v", "1",
            "-c:v", "h264_videotoolbox", "-allow_sw", "0",
            "-color_trc", transfer, "-color_primaries", primaries,
            "-colorspace", matrix, "-pix_fmt", "nv12",
            # Specify the fixture's SPS directly. VideoToolbox may replace
            # the input transfer tag with BT.709 on 8-bit AVC output.
            "-bsf:v", "h264_metadata=transfer_characteristics=" + ("16" if transfer == "smpte2084" else "1"),
            "-f", "mp4", str(path),
        ],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr[-500:]


def _variant_dir(root: Path, name: str, transfer: str, video_range: str, bandwidth: int) -> str:
    variant = root / name
    _real_init(variant / "init.mp4", transfer)
    (variant / "seg-1.m4s").write_bytes(b"segment")
    (variant / "playlist.m3u8").write_text(
        "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:6\n"
        '#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6.000,\nseg-1.m4s\n#EXT-X-ENDLIST\n',
        encoding="utf-8",
    )
    return (
        f'#EXT-X-STREAM-INF:BANDWIDTH={bandwidth},AVERAGE-BANDWIDTH={bandwidth // 2},'
        f'RESOLUTION=640x360,FRAME-RATE=30.000,CODECS="avc1.640028",VIDEO-RANGE={video_range}\n'
        f"{name}/playlist.m3u8\n"
    )


def test_manifest_qc_rejects_pq_tagged_sdr_variant() -> None:
    """Regression: PQ VUI stamped on a tone-mapped SDR file (Mutiny HDR10
    incident) must fail the publish, even when manifest syntax is perfect."""
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        entries = _variant_dir(root, "good", "bt709", "SDR", 1000000)
        entries += _variant_dir(root, "bad", "smpte2084", "SDR", 1100000)
        master = root / "master.m3u8"
        master.write_text("#EXTM3U\n#EXT-X-VERSION:7\n" + entries, encoding="utf-8")
        passed, failures = validate_hls_master(master)
        assert passed is False
        assert any("transfer=smpte2084" in failure for failure in failures)


def test_manifest_qc_accepts_matching_color_signaling(tmp_path: Path) -> None:
    good = tmp_path / "good"
    _real_init(good / "init.mp4", "bt709")
    (good / "seg-1.m4s").write_bytes(b"segment")
    (good / "playlist.m3u8").write_text(
        "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:6\n"
        '#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6.000,\nseg-1.m4s\n#EXT-X-ENDLIST\n',
        encoding="utf-8",
    )
    master = tmp_path / "master.m3u8"
    master.write_text(
        "#EXTM3U\n#EXT-X-VERSION:7\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=1000000,AVERAGE-BANDWIDTH=900000,RESOLUTION=640x360,FRAME-RATE=30.000,CODECS="avc1.640028",VIDEO-RANGE=SDR\n'
        "good/playlist.m3u8\n",
        encoding="utf-8",
    )
    passed, failures = validate_hls_master(master)
    assert passed is True, failures


def _scaffold_staged_tree(root: Path) -> None:
    """Staging layout with intermediates + package + subtitles + trickplay."""
    video_path = root / "video" / "v1" / "video.mp4"
    audio_path = root / "audio" / "a1" / "audio.m4a"
    video_path.parent.mkdir(parents=True)
    audio_path.parent.mkdir(parents=True)
    video_path.write_bytes(b"video")
    audio_path.write_bytes(b"audio")
    for rendition in ("v1", "a1"):
        package_dir = root / "package" / rendition
        package_dir.mkdir(parents=True)
        (package_dir / "init.mp4").write_bytes(b"init")
        (package_dir / "seg-1.m4s").write_bytes(b"fragment")
        (package_dir / "playlist.m3u8").write_text(
            "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:6\n"
            '#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6.000,\nseg-1.m4s\n#EXT-X-ENDLIST\n',
            encoding="utf-8",
        )
    subtitles_dir = root / "subtitles"
    subtitles_dir.mkdir()
    (subtitles_dir / "subtitle-1.vtt").write_text(
        "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n",
        encoding="utf-8",
    )
    trickplay_dir = root / "trickplay"
    trickplay_dir.mkdir()
    (trickplay_dir / "iframe-00000.ts").write_bytes(b"iframe")
    (trickplay_dir / "iframe.m3u8").write_text(
        "#EXTM3U\n"
        "#EXT-X-VERSION:3\n"
        "#EXT-X-TARGETDURATION:2\n"
        "#EXT-X-I-FRAMES-ONLY\n"
        "#EXTINF:2.000,\n"
        "iframe-00000.ts\n"
        "#EXT-X-ENDLIST\n",
        encoding="utf-8",
    )


def _ffprobe_payload(duration: str, codec: str, packets: str) -> object:
    return type(
        "Completed",
        (),
        {
            "returncode": 0,
            "stdout": json.dumps(
                {
                    "format": {"duration": duration},
                    "streams": [{"codec_type": codec, "nb_read_packets": packets}],
                }
            ),
            "stderr": "",
        },
    )()


def test_asset_media_qc_prefers_packaged_truth_over_divergent_intermediates(
    tmp_path: Path,
) -> None:
    """Regression: Insidious source ships video 6352s vs audio 6362s (~10s).

    Intermediates faithfully mirror that source divergence; the packaged
    CMAF tree is already aligned (spread 0.02s). QC must judge the served
    packaged timelines, not the pre-package inputs — otherwise MANIFESTS
    heals (align reports success) then re-fails on the same intermediates
    forever.
    """
    from app.qc.media import MediaQcResult

    _scaffold_staged_tree(tmp_path)

    def _fake_inspect_output(path: Path, *args: object, **kwargs: object) -> MediaQcResult:
        if path.suffix == ".mp4":
            return MediaQcResult(str(path), 6352.68, 1, 0, 100, 0, 100, True, ())
        return MediaQcResult(str(path), 6362.36, 0, 1, 0, 200, 200, True, ())

    def _fake_measure(playlist: Path) -> tuple[str, float] | None:
        name = playlist.parent.name
        if name == "v1":
            return ("video", 6352.68)
        if name == "a1":
            return ("audio", 6352.66)
        return None

    with (
        patch("app.qc.media.inspect_output", side_effect=_fake_inspect_output),
        patch("app.qc.media.inspect_init_segment", side_effect=lambda path, *a, **k: MediaQcResult(
            str(path),
            0.0,
            1 if "v1" in str(path) else 0,
            0 if "v1" in str(path) else 1,
            0, 0, 0, True, (),
        )),
        patch("app.package.alignment.measure_track_duration", side_effect=_fake_measure),
    ):
        result = validate_asset_media(tmp_path, ffprobe_binary="ffprobe")

    assert result.passed is True, result.failures
    assert result.failures == ()


def test_asset_media_qc_still_blocks_genuinely_misaligned_package(
    tmp_path: Path,
) -> None:
    """A packaged spread above one frame must still fail the publish."""
    from app.qc.media import MediaQcResult

    _scaffold_staged_tree(tmp_path)

    def _fake_inspect_output(path: Path, *args: object, **kwargs: object) -> MediaQcResult:
        if path.suffix == ".mp4":
            return MediaQcResult(str(path), 100.0, 1, 0, 100, 0, 100, True, ())
        return MediaQcResult(str(path), 100.0, 0, 1, 0, 200, 200, True, ())

    def _fake_measure(playlist: Path) -> tuple[str, float] | None:
        name = playlist.parent.name
        if name == "v1":
            return ("video", 100.0)
        if name == "a1":
            return ("audio", 100.5)
        return None

    with (
        patch("app.qc.media.inspect_output", side_effect=_fake_inspect_output),
        patch("app.qc.media.inspect_init_segment", side_effect=lambda path, *a, **k: MediaQcResult(
            str(path),
            0.0,
            1 if "v1" in str(path) else 0,
            0 if "v1" in str(path) else 1,
            0, 0, 0, True, (),
        )),
        patch("app.package.alignment.measure_track_duration", side_effect=_fake_measure),
    ):
        result = validate_asset_media(tmp_path, ffprobe_binary="ffprobe")

    assert result.passed is False
    assert "audio and video rendition durations are inconsistent" in result.failures


def test_asset_media_qc_falls_back_to_intermediates_without_package(
    tmp_path: Path,
) -> None:
    """Pre-package trees (no measurable package) keep the old AV gate."""
    from app.qc.media import MediaQcResult

    _scaffold_staged_tree(tmp_path)
    for playlist in (tmp_path / "package").rglob("playlist.m3u8"):
        playlist.unlink()

    def _fake_inspect_output(path: Path, *args: object, **kwargs: object) -> MediaQcResult:
        if path.suffix == ".mp4":
            return MediaQcResult(str(path), 100.0, 1, 0, 100, 0, 100, True, ())
        return MediaQcResult(str(path), 110.0, 0, 1, 0, 200, 200, True, ())

    with (
        patch("app.qc.media.inspect_output", side_effect=_fake_inspect_output),
        patch("app.package.alignment.measure_track_duration", return_value=None),
    ):
        result = validate_asset_media(tmp_path, ffprobe_binary="ffprobe")

    assert result.passed is False
    assert "audio and video rendition durations are inconsistent" in result.failures
