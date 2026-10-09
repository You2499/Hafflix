from pathlib import Path

from app.worker.handlers import sweep_published_tree


def _published_tree(root: Path) -> Path:
    published = root / "v001" / "published"
    (published / "package" / "a1").mkdir(parents=True)
    (published / "package" / "a1" / "playlist.m3u8").write_text("#EXTM3U\n")
    (published / "package" / "a1" / "seg-1.m4s").write_bytes(b"0" * 100)
    (published / "package" / "master.m3u8").write_text("# shaka raw\n")
    (published / "audio" / "a1").mkdir(parents=True)
    (published / "audio" / "a1" / "audio.m4a").write_bytes(b"1" * 200)
    (published / "audio" / "a1" / "playlist.m3u8").write_text("#EXTM3U\n")
    (published / "subtitles").mkdir(parents=True)
    (published / "subtitles" / "embedded-1.vtt").write_text("WEBVTT\n")
    (published / "subtitles" / "subtitle-1.vtt").write_text("WEBVTT\n")
    (published / "trickplay").mkdir(parents=True)
    (published / "trickplay" / "iframe.m3u8").write_text("#EXTM3U\n")
    (published / ".DS_Store").write_bytes(b"junk")
    (published / "master.m3u8").write_text("#EXTM3U\n")
    return published


def test_sweep_removes_only_dead_weight(tmp_path: Path) -> None:
    published = _published_tree(tmp_path)
    result = sweep_published_tree(published)

    assert result["audio_inputs"] == 1
    assert result["subtitle_drafts"] == 1
    assert result["raw_masters"] == 1
    assert result["junk"] == 1
    assert result["bytes"] == 200 + len("WEBVTT\n") + len("# shaka raw\n") + len("junk")

    # Dead weight gone...
    assert not (published / "audio" / "a1" / "audio.m4a").exists()
    assert not (published / "subtitles" / "embedded-1.vtt").exists()
    assert not (published / "package" / "master.m3u8").exists()
    assert not (published / ".DS_Store").exists()
    # ...served files untouched.
    assert (published / "package" / "a1" / "playlist.m3u8").is_file()
    assert (published / "package" / "a1" / "seg-1.m4s").is_file()
    assert (published / "audio" / "a1" / "playlist.m3u8").is_file()
    assert (published / "subtitles" / "subtitle-1.vtt").is_file()
    assert (published / "trickplay" / "iframe.m3u8").is_file()
    assert (published / "master.m3u8").is_file()


def test_sweep_keeps_audio_without_packaged_copy(tmp_path: Path) -> None:
    published = _published_tree(tmp_path)
    # Packaged copy missing (interrupted packaging): the input is evidence,
    # not dead weight — keep it.
    (published / "package" / "a1" / "playlist.m3u8").unlink()
    result = sweep_published_tree(published)

    assert result["audio_inputs"] == 0
    assert (published / "audio" / "a1" / "audio.m4a").is_file()


def test_sweep_is_idempotent_and_missing_safe(tmp_path: Path) -> None:
    published = _published_tree(tmp_path)
    first = sweep_published_tree(published)
    assert first["bytes"] > 0
    second = sweep_published_tree(published)
    assert second == {
        "audio_inputs": 0,
        "subtitle_drafts": 0,
        "raw_masters": 0,
        "scratch": 0,
        "junk": 0,
        "bytes": 0,
    }
    assert sweep_published_tree(tmp_path / "nope")["bytes"] == 0
