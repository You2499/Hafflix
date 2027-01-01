import struct
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.encode.encoder import Encoder
from app.encode.planner import VideoRenditionSpec
from app.encode.scene_rate import SceneRateAllocation, quiet_chunks
from app.package import incremental as inc
from app.qc.identity import record_receipt


def box(name, data):
    return struct.pack(">I4s", 8 + len(data), name) + data


def test_payload_validation_handles_big_mdat_headers_and_split_samples(tmp_path):
    p, a, b = (tmp_path / k for k in ("full", "a", "b"))
    p.write_bytes(box(b"ftyp", b"test") + struct.pack(">I4sQ", 1, b"mdat", 22) + b"abcdef")
    a.write_bytes(box(b"moof", b"control") + box(b"mdat", b"ab"))
    b.write_bytes(box(b"mdat", b"cdef"))
    pulse = Mock()
    assert inc._payload_hash([p], pulse) == inc._payload_hash([a, b], pulse)
    assert inc._payload_hash([p], pulse) != inc._payload_hash([b, a], pulse)
    p.write_bytes(p.read_bytes()[:-1])
    with pytest.raises(ValueError, match="Truncated CMAF"):
        inc._payload_hash([p], pulse)


@pytest.fixture()
def track(tmp_path, monkeypatch):
    root = tmp_path / ".staging"
    row = SimpleNamespace(
        id="one",
        codec="hevc",
        width=1280,
        height=720,
        ready=True,
        bitrate_bps=1_000_000,
        asset_version_id="abc",
    )
    source = inc.raw_path(root, row, True)
    source.parent.mkdir(parents=True)
    row.path = str(source)
    source.write_bytes(box(b"mdat", b"payload"))
    record_receipt(source, "my-plan", ({"score": 97},))
    ctx = SimpleNamespace(session=Mock(), is_cancel_requested=lambda: False, heartbeat=Mock())
    executor = Mock()

    def run(command, **kwargs):
        assert sum("stream=video" in part for part in command) == 1
        assert all("stream=audio" not in part for part in command)
        folder = root / ".packaging" / "one"
        folder.mkdir()
        (folder / "init.mp4").write_bytes(b"init")
        (folder / inc.PLAYLIST).write_text(
            '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6,\nseg-1.m4s\n#EXT-X-ENDLIST\n'
        )
        (folder / "seg-1.m4s").write_bytes(box(b"mdat", b"payload"))
        kwargs["pump"]()

    executor.run.side_effect = run
    monkeypatch.setattr(inc, "_track_info", lambda p: ("video", 24000))
    monkeypatch.setattr(inc, "inspect_grid", lambda folder: None)

    def package():
        return inc.package_track(root, row, True, "source", 6.0, ctx, executor, "packager", Mock())

    return root, row, source, ctx, executor, package


def test_track_commit_before_reclaim_and_verified_resume(track):
    root, row, source, ctx, executor, package = track

    def commit():
        assert source.exists() and Path(row.path).name == inc.PLAYLIST
        assert inc.packaged_track(root, row, "source", "my-plan")

    ctx.session.commit.side_effect = commit
    assert package() == 1
    assert not source.exists()
    assert inc.video_checks(root, row) == [{"score": 97}]
    assert package() == 1 and executor.run.call_count == 1
    assert not inc.packaged_track(root, row, "other")
    assert not inc.packaged_track(root, row, "source", "other-plan")
    (Path(row.path).parent / "seg-1.m4s").write_bytes(b"bad")
    assert not inc.packaged_track(root, row, "source")


@pytest.mark.parametrize("failure", ["commit", "bad-media", "cancel", "disk", "outside"])
def test_input_survives_failure(track, failure, monkeypatch):
    root, row, source, ctx, executor, package = track
    sibling = root / "package" / "sibling" / "seg-1.m4s"
    sibling.parent.mkdir(parents=True)
    sibling.write_bytes(b"completed earlier")
    if failure == "commit":
        ctx.session.commit.side_effect = RuntimeError("commit failed")
    elif failure == "cancel":
        ctx.is_cancel_requested = lambda: True
    elif failure == "disk":
        monkeypatch.setattr(inc.shutil, "disk_usage", lambda _: SimpleNamespace(free=0))
    elif failure == "outside":
        raw = root.parent / "input.mp4"
        raw.write_bytes(source.read_bytes())
        row.path = str(raw)
    else:
        successful = executor.run.side_effect

        def damage(*args, **kwargs):
            successful(*args, **kwargs)
            (root / ".packaging/one/seg-1.m4s").write_bytes(box(b"mdat", b"changed"))

        executor.run.side_effect = damage
    with pytest.raises((RuntimeError, ValueError)):
        package()
    assert source.exists() and not (root / ".packaging").exists()
    if failure == "commit":
        assert Path(row.path) == source
        ctx.session.rollback.assert_called_once()
        ctx.session.commit.side_effect = None
        assert package() == 1 and not source.exists()
    if failure == "outside":
        assert Path(row.path).is_file()
    assert sibling.read_bytes() == b"completed earlier"


def test_quiet_selection_avoids_short_motion_spikes_and_search_windows():
    chunks = [(i * 10.0, 10.0, 1_000_000) for i in range(50)]
    shots = [SceneRateAllocation(i, t, t + d, r, 0.02) for i, (t, d, r) in enumerate(chunks)]
    shots.append(SceneRateAllocation(51, 493.0, 493.1, 1_400_000, 0.9))
    chosen = quiet_chunks(chunks, shots, [485.0])
    assert len(chosen) == 2 and not set(chosen).intersection({48, 49})
    assert all(0 < f <= 0.2 for f in chosen.values())


@pytest.mark.parametrize(
    "change", ["none", "late", "pts", "prefix", "larger", "truncated", "hardware"]
)
def test_exact_trial_only_uses_smaller_identical_output(tmp_path, monkeypatch, change):
    encoder = Encoder()
    original = tmp_path / "orig.mp4"
    original.write_bytes(b"A" * 500_000)
    spec = VideoRenditionSpec(1280, 720, "hevc", 92.0, 1_800_000, is_10bit=True)

    def encode(path, budget, *, trial, limit=None):
        assert trial and spec.min_bitrate_bps <= budget.max_bitrate_bps < spec.max_bitrate_bps
        path.write_bytes(b"B" * (600_000 if change == "larger" else 300_000))

    def verify(cmd, out, *args, **kwargs):
        assert "videotoolbox_vld" in cmd and "hwdownload,format=p010le" in cmd
        if change == "hardware":
            raise RuntimeError("hardware unavailable")
        assert "-copyts" in cmd and cmd[cmd.index("-enc_time_base:v") + 1] == "demux"
        prefix = "-frames:v" in cmd
        candidate = cmd[cmd.index("-i") + 1].endswith("trial.mp4")
        body = [f"0, {i}, {i}, 1, 10, test\n" for i in range(12 if prefix else 48)]
        if change == "truncated" and not prefix:
            body.pop()
        if candidate:
            if change == "prefix" or (change == "late" and not prefix):
                body[-1] = body[-1].replace("test", "different")
            elif change == "pts":
                body[0] = "0, 0, 2, 1, 10, test\n"
        out.write_text("".join(body))

    monkeypatch.setattr(encoder, "_run", verify)
    args = (original, spec, 0.15, 2.0, 24.0, encode, None, None, None, 0)
    if change == "hardware":
        with pytest.raises(RuntimeError, match="hardware unavailable"):
            encoder._try_smaller_chunk(*args)
    else:
        encoder._try_smaller_chunk(*args)
    assert original.read_bytes() == (b"B" * 300_000 if change == "none" else b"A" * 500_000)
    assert list(tmp_path.iterdir()) == [original]


def test_resuming_after_commit_retires_only_original_inode(track, monkeypatch):
    root, row, source, _, executor, package = track
    original_unlink = Path.unlink

    def crash(path, *args, **kwargs):
        if path == source:
            raise OSError("interrupted after commit")
        return original_unlink(path, *args, **kwargs)

    with monkeypatch.context() as m:
        m.setattr(Path, "unlink", crash)
        with pytest.raises(OSError, match="after commit"):
            package()
    assert source.exists() and inc.packaged_track(root, row, "source")
    (root / ".packaging").mkdir()
    assert package() == 1
    assert not source.exists() and not (root / ".packaging").exists()
    source.write_bytes(b"replacement")
    assert package() == 1 and executor.run.call_count == 1
    assert source.read_bytes() == b"replacement"


def test_final_alignment_cannot_reseal_a_damaged_video(track):
    root, row, _, _, _, package = track
    package()
    inc.seal_aligned_tracks(root, [row])
    (Path(row.path).parent / "seg-1.m4s").write_bytes(b"corruption")
    with pytest.raises(RuntimeError, match="Video changed"):
        inc.seal_aligned_tracks(root, [row])
    assert not inc.packaged_track(root, row, "source")


def test_alignment_does_not_destroy_video_to_cover_short_audio(tmp_path, monkeypatch):
    from app.package import alignment

    tracks = {"v1": ("video", 12.0), "a1": ("audio", 6.0)}
    for name in tracks:
        folder = tmp_path / name
        folder.mkdir()
        (folder / inc.PLAYLIST).write_text(
            "#EXTM3U\n#EXTINF:6,\nseg-1.m4s\n#EXTINF:6,\nseg-2.m4s\n#EXT-X-ENDLIST\n"
        )
        (folder / "seg-2.m4s").write_bytes(b"last samples")
    monkeypatch.setattr(alignment, "measure_track_duration", lambda p: tracks[p.parent.name])
    monkeypatch.setattr(alignment, "_track_info", lambda p: ("video", 24000))
    monkeypatch.setattr(alignment, "_segment_sample_duration_sum", lambda *a: 6.0)
    report = alignment.align_package_tree(tmp_path)
    assert report.max_spread_after == 6 and report.segments_dropped == 0
    assert (tmp_path / "v1/seg-2.m4s").read_bytes() == b"last samples"
    assert "seg-2.m4s" in (tmp_path / "v1" / inc.PLAYLIST).read_text()


def test_trial_requires_full_scene_coverage_and_avoids_unknowns():
    chunks = [(0.0, 10.0, 800_000), (10.0, 600.0, 1_000_000)]
    first = SceneRateAllocation(0, 0.0, 5.0, 800_000, 0.03)
    second = SceneRateAllocation(1, 6.0, 10.0, 800_000, 0.08)
    assert quiet_chunks(chunks, [first, second], []) == {}
    assert (
        quiet_chunks(chunks, [first, SceneRateAllocation(1, 5.0, 10.0, 800_000, float("nan"))], [])
        == {}
    )
    assert quiet_chunks(
        chunks, [first, SceneRateAllocation(1, 5.0, 10.0, 800_000, 0.08)], []
    ).keys() == {0}


def test_corrupt_remux_is_retryable_with_a_bound():
    from app.worker.recovery import classify_failure

    message = "CMAF payload differs from encoded input"
    first = classify_failure(message, 1, 3, "PACKAGE")
    assert first.retryable and first.repair_from == "PACKAGE"
    assert not classify_failure(message, 3, 3, "PACKAGE").retryable
    assert not classify_failure("VideoToolbox unavailable", 1, 3, "PACKAGE").retryable


def test_short_audio_repair_rebuilds_from_source_without_writing_playlist(tmp_path, monkeypatch):
    from app.package import alignment
    from app.worker import handlers
    from app.worker.handlers import ProductionHandlers

    root = tmp_path / ".staging"
    ctx = Mock()
    service = ProductionHandlers(handlers.ProductionServices())
    video = SimpleNamespace(id="v")
    audio = SimpleNamespace(
        id=service._id("version", "audio:0"),
        asset_version_id="version",
        channels=2,
        bitrate_bps=256000,
    )
    totals = {"v": ("video", 12.0), audio.id: ("audio", 11.0)}
    for row in (video, audio):
        playlist = root / "package" / row.id / inc.PLAYLIST
        playlist.parent.mkdir(parents=True)
        playlist.write_text("keep until verified")
        row.path = str(playlist)
    monkeypatch.setattr(alignment, "measure_track_duration", lambda p: totals[p.parent.name])
    monkeypatch.setattr(
        service, "_probe", lambda context: SimpleNamespace(audio=[SimpleNamespace(index=0)])
    )
    monkeypatch.setattr(service, "_source", lambda context: tmp_path / "movie.mkv")
    monkeypatch.setattr(
        handlers,
        "probe_audio",
        lambda path: SimpleNamespace(audio=[SimpleNamespace(channels=2)], duration_seconds=12.0),
    )

    def run(cmd, **kw):
        assert cmd[cmd.index("-i") + 1] == str(tmp_path / "movie.mkv")
        assert cmd[cmd.index("-af") + 1].endswith(",apad=whole_dur=12.000000")
        Path(cmd[-1]).write_bytes(b"a" * 2000)

    monkeypatch.setattr(service.executor, "run", run)
    assert service._targeted_audio_fix(ctx, [video], [audio], root / "package")
    assert Path(audio.path) == inc.raw_path(root, audio, False)
    assert Path(audio.path).stat().st_size == 2000
    for playlist in (root / "package").glob("*/playlist.m3u8"):
        assert playlist.read_text() == "keep until verified"
