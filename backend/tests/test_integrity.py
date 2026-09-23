from __future__ import annotations

import json
from pathlib import Path

from app.ingest.integrity import validate_source
from app.storage.checksums import sha256_file


def _probe_payload(*, include_audio: bool = True, duration: float = 12.5) -> str:
    streams = [{"index": 0, "codec_type": "video"}]
    if include_audio:
        streams.append({"index": 1, "codec_type": "audio"})
    return json.dumps({"streams": streams, "format": {"duration": str(duration)}})


def test_missing_source_fails_without_probe(tmp_path: Path) -> None:
    report = validate_source(tmp_path / "missing.mp4")
    assert report.passed is False
    assert report.failures == ("source file is missing",)


def test_integrity_accepts_matching_checksum_and_required_streams(
    tmp_path: Path,
    monkeypatch,
) -> None:
    source = tmp_path / "source.mp4"
    source.write_bytes(b"source-data")
    expected = sha256_file(source)

    monkeypatch.setattr(
        "app.ingest.integrity.subprocess.run",
        lambda *args, **kwargs: type(
            "Result", (), {"returncode": 0, "stdout": _probe_payload(), "stderr": ""}
        )(),
    )

    report = validate_source(source, expected_sha256=expected)
    assert report.passed is True
    assert report.sha256 == expected
    assert report.size_bytes == len(b"source-data")
    assert report.stream_count == 2
    assert report.video_stream_count == 1
    assert report.audio_stream_count == 1
    assert report.duration_seconds == 12.5


def test_integrity_rejects_checksum_mismatch(tmp_path: Path, monkeypatch) -> None:
    source = tmp_path / "source.mp4"
    source.write_bytes(b"source-data")
    monkeypatch.setattr(
        "app.ingest.integrity.subprocess.run",
        lambda *args, **kwargs: type(
            "Result", (), {"returncode": 0, "stdout": _probe_payload(), "stderr": ""}
        )(),
    )

    report = validate_source(source, expected_sha256="0" * 64)
    assert report.passed is False
    assert "source checksum mismatch" in report.failures


def test_integrity_rejects_missing_audio(tmp_path: Path, monkeypatch) -> None:
    source = tmp_path / "video-only.mp4"
    source.write_bytes(b"source-data")
    monkeypatch.setattr(
        "app.ingest.integrity.subprocess.run",
        lambda *args, **kwargs: type(
            "Result",
            (),
            {
                "returncode": 0,
                "stdout": _probe_payload(include_audio=False),
                "stderr": "",
            },
        )(),
    )

    report = validate_source(source)
    assert report.passed is False
    assert report.failures == ("source contains no audio stream",)


def test_integrity_rejects_non_positive_duration(tmp_path: Path, monkeypatch) -> None:
    source = tmp_path / "empty-duration.mp4"
    source.write_bytes(b"source-data")
    monkeypatch.setattr(
        "app.ingest.integrity.subprocess.run",
        lambda *args, **kwargs: type(
            "Result", (), {"returncode": 0, "stdout": _probe_payload(duration=0.0), "stderr": ""}
        )(),
    )

    report = validate_source(source)
    assert report.passed is False
    assert report.failures == ("source duration is not positive",)


def test_integrity_surfaces_probe_failure(tmp_path: Path, monkeypatch) -> None:
    source = tmp_path / "broken.mp4"
    source.write_bytes(b"source-data")
    monkeypatch.setattr(
        "app.ingest.integrity.subprocess.run",
        lambda *args, **kwargs: type(
            "Result", (), {"returncode": 1, "stdout": "", "stderr": "invalid data"}
        )(),
    )

    report = validate_source(source)
    assert report.passed is False
    assert report.failures == ("invalid data",)
