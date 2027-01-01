from pathlib import Path
from struct import pack

import pytest

from app.encode.encoder import Encoder
from app.encode.scene_rate import SceneRateAllocation
from app.encode.vmaf import VmafResult
from app.package.hls import measured_codecs
from app.qc.identity import matches_receipt, record_receipt
from app.qc.packaged_video import check_frame_count, inspect_grid, sample_sync, source_frame_count


def test_packaged_cfr_checks_the_source_even_if_every_rung_agrees(monkeypatch):
    from types import SimpleNamespace
    from app.media.probe import SourceProbe, SourceVideoFacts

    def count(cmd, **kwargs):
        assert "-count_packets" in cmd and "-count_frames" not in cmd
        return SimpleNamespace(stdout="161989\n")

    monkeypatch.setattr("app.qc.packaged_video.subprocess.run", count)
    for vfr in (True, False):
        video = SourceVideoFacts(3840, 2160, 24000/1001, 6756.427, vfr=vfr, video_codec="hevc")
        probe = SourceProbe("matroska,webm", 6756.427, video, ())
        expected = source_frame_count(Path("film.mkv"), probe)
        if vfr:
            assert expected is None
            continue
        assert expected == 161989
        check_frame_count(expected, 161989, "hevc 2160p")
        with pytest.raises(ValueError, match="161991 packaged frames"):
            check_frame_count(expected, 161991, "hevc 2160p")


def _box(kind, data):
    return pack(">I4s", len(data) + 8, kind) + data


def test_reads_full_profile_tier_compatibility_and_constraints(tmp_path: Path):
    path = tmp_path / "init.mp4"
    path.write_bytes(_box(b"hvcC", bytes.fromhex("01 22 20000000 b0 01 00000000 99") + bytes(10)))
    assert measured_codecs(path) == "hvc1.2.4.H153.B0.01"
    path.write_bytes(_box(b"avcC", bytes.fromhex("01 64 00 33")))
    assert measured_codecs(path) == "avc1.640033"
    path.write_bytes(b"truncated")
    with pytest.raises(ValueError):
        measured_codecs(path)


def test_sync_burst_is_rejected_across_fragments(tmp_path: Path):
    def write(name, count, flags):
        # Default sample flags in tfhd, compact trun as used by Shaka.
        box = _box(b"tfhd", pack(">III", 32, 1, flags)) + _box(b"trun", pack(">II", 0, count))
        (tmp_path / name).write_bytes(_box(b"moof", _box(b"traf", box)))
    write("a.m4s", 12, 0)
    write("b.m4s", 10, 0)
    (tmp_path / "playlist.m3u8").write_text("#EXTM3U\na.m4s\nb.m4s\n")
    assert sample_sync(tmp_path / "a.m4s") == [True] * 12
    with pytest.raises(ValueError, match="sync-frame run"):
        inspect_grid(tmp_path)
    write("b.m4s", 10, 65536)
    with pytest.raises(ValueError, match="independent"):
        sample_sync(tmp_path / "b.m4s")


def test_completed_video_needs_matching_recipe_and_file(tmp_path: Path):
    p = tmp_path / "video.mp4"
    p.write_bytes(b"old")
    assert not matches_receipt(p, "new")
    record_receipt(p, "new")
    assert matches_receipt(p, "new")
    assert not matches_receipt(p, "changed")
    p.write_bytes(b"newer")
    assert not matches_receipt(p, "new")


def test_motion_budgets_change_without_shifting_variant_grid():
    scenes = [(0, 40, .1), (40, 70, .9), (70, 140, .15), (140, 220, .2)]
    def chunks(base):
        return Encoder._chunk_allocations([
            SceneRateAllocation(i, a, b, int(base * (1 + c)), c)
            for i, (a, b, c) in enumerate(scenes)
        ])
    slow = chunks(1_000_000)
    fast = chunks(35_000_000)
    assert [(a, b) for a, b, _ in slow] == [(a, b) for a, b, _ in fast]
    assert slow[1] == (40, 30, 1_900_000)
    assert sum(d for _, d, _ in slow) == 220


def test_weak_second_or_uhd_failures_cannot_hide_in_an_average():
    assert VmafResult(96, 96, 90, 98, 96).guarded_score == 92
    assert VmafResult(97, 96, 97, 91, 90).guarded_score == 91


def test_missing_family_cannot_pass_browser_qc(tmp_path: Path):
    from app.qc.browser_runner import run_headless_browser_qualification
    (tmp_path / "master.m3u8").write_text("#EXTM3U\nmissing.m3u8\n")
    result = run_headless_browser_qualification(tmp_path, "h264-sdr")
    assert not result.passed and not result.first_frame and not result.audio_start


def test_legacy_master_corrected_in_memory_only_for_known_package_layout(tmp_path):
    from app.package.legacy import corrected_master

    for name, size in [("video", 24000), ("stereo", 1000), ("surround", 2000)]:
        track = tmp_path / "package" / name
        track.mkdir(parents=True)
        (track / "seg.m4s").write_bytes(bytes(size))
        (track / "playlist.m3u8").write_text("#EXTM3U\n#EXTINF:4,\nseg.m4s\n")
        (track / "init.mp4").write_bytes(_box(b"avcC", bytes.fromhex("01 64 00 33")))
    path = tmp_path / "master.m3u8"
    original = (
        '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",URI="package/stereo/playlist.m3u8"\n'
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",URI="package/surround/playlist.m3u8"\n'
        '#EXT-X-STREAM-INF:BANDWIDTH=10,AVERAGE-BANDWIDTH=9,CODECS="avc1.640028,mp4a.40.2",AUDIO="main"\n'
        'package/video/playlist.m3u8\n'
    )
    path.write_text(original)
    body = corrected_master(path)
    assert b'BANDWIDTH=52000,AVERAGE-BANDWIDTH=52000,CODECS="avc1.640033,mp4a.40.2"' in body
    assert path.read_text() == original
    (tmp_path / "package" / ".inputs").touch()
    assert corrected_master(path) is None


@pytest.mark.parametrize(("before", "after", "expected"), [(95, None, 95), (90, 96, 96), (91, 89, 91)])
def test_local_uhd_retry_only_keeps_a_better_chunk(tmp_path, monkeypatch, before, after, expected):
    from app.encode.planner import VideoRenditionSpec

    spec = VideoRenditionSpec(3840, 2160, "hevc", 94, 12_000_000, uhd_limit_bps=59_682_355)
    chunk = tmp_path / "original.mp4"
    chunk.write_bytes(b"original")
    measured = []

    def score(source, path, **args):
        measured.append(path)
        assert args["reference_start"] - args["distorted_start"] == pytest.approx(6000)
        return VmafResult(before if chunk == path else after, 48)

    def retry(path, budget):
        assert after is not None
        assert budget.max_bitrate_bps == spec.uhd_limit_bps
        assert budget.peak_bitrate_bps == 2 * spec.uhd_limit_bps
        path.write_bytes(b"improved")

    monkeypatch.setattr("app.encode.encoder.run_vmaf", score)
    result = Encoder()._check_chunk(
        tmp_path / "source.mkv", chunk, spec, 6000., 120., 6060., 24., retry, None,
    )
    assert len(measured) == (1 if after is None else 2)
    assert result["score"] == expected
    assert chunk.read_bytes() == (b"improved" if expected > before else b"original")
    assert list(tmp_path.glob("*.mp4")) == [chunk]


def test_staged_fragment_inventory_detects_loss(tmp_path):
    from app.qc.identity import fragment_inventory, package_intact
    (tmp_path / ".inputs").write_text("v1")
    (tmp_path / "master.m3u8").write_text("#EXTM3U")
    track = tmp_path / "video"
    track.mkdir()
    fragment = track / "1.m4s"
    fragment.write_bytes(b"frame")
    (tmp_path / ".fragments").write_text(fragment_inventory(tmp_path))
    assert package_intact(tmp_path)
    fragment.write_bytes(b"x")
    assert not package_intact(tmp_path)
    fragment.unlink()
    assert not package_intact(tmp_path)


@pytest.mark.parametrize("cap", [True, False])
@pytest.mark.parametrize("chunk_miss", [True, False])
def test_holdout_cannot_be_waived_by_an_earlier_miss(cap, chunk_miss):
    from types import SimpleNamespace

    from app.qc.decisions import decide, verified_samples

    search = {"timestamp": 15, "score": 92 if cap else 96, "at_limit_below_target": cap}
    chunks = [{"timestamp": 40, "score": 93 if chunk_miss else 96}]
    windows = [{"timestamp": 65, "score": 96}, {"timestamp": 95, "score": 95}]
    recheck = {"score": search["score"], "timestamp": 15}
    verdict = decide(94, search, chunks, windows, recheck)
    assert verdict["status"] == ("cap_miss" if cap or chunk_miss else "met")
    video = SimpleNamespace(codec="hevc", width=3840, height=2160)
    row = dict(vars(video), **verdict, target=94, search_window=search,
               chunk_checks=chunks, windows=windows, search_recheck=recheck)
    report = {"video_renditions": [row]}
    assert verified_samples(report, [video])
    # Simulate a stale passed flag even after the second final sample failed.
    windows[-1]["score"] = 91
    assert decide(94, search, chunks, windows, recheck)["status"] == "holdout_miss"
    assert not verified_samples(report, [video])
    for invalid in [float("nan"), None, -1]:
        windows[-1]["score"] = invalid
        assert not verified_samples(report, [video])


def test_timestamp_qc_rebases_display_order_and_ignores_edit_list_preroll(monkeypatch):
    from types import SimpleNamespace

    from app.media.probe import SourceProbe, SourceVideoFacts
    from app.qc.packaged_video import presentation_frames

    def packets(cmd, **_):
        assert "-show_packets" in cmd and "-show_frames" not in cmd
        return SimpleNamespace(stdout="0,0.04,KD\n5.04,0.16,__\n5.00,0.04,K_\n5.2,0.04,__\n")

    monkeypatch.setattr("app.qc.packaged_video.subprocess.run", packets)
    video = SourceVideoFacts(1920, 1080, 25, 0.24, vfr=True, start_time_seconds=5)
    expected, slack = presentation_frames(Path("edited.mp4"), SourceProbe("mov", 6, video, ()))
    assert (expected, slack) == (6, 1)
    check_frame_count(expected, 7, "edited", slack)
    with pytest.raises(ValueError):
        check_frame_count(expected, 8, "edited", slack)


def test_replaced_fragment_with_restored_mtime_invalidates_checkpoints(tmp_path):
    import os
    import time

    from app.qc.identity import fragment_inventory, package_identity

    folder = tmp_path / "package" / "video"
    folder.mkdir(parents=True)
    segment = folder / "seg-1.m4s"
    segment.write_bytes(b"first")
    stamp = segment.stat().st_mtime_ns
    package = package_identity(tmp_path, "source")
    inventory = fragment_inventory(folder.parent)
    time.sleep(0.01)
    segment.write_bytes(b"other")
    os.utime(segment, ns=(stamp, stamp))
    assert package_identity(tmp_path, "source") != package
    assert fragment_inventory(folder.parent) != inventory


def test_recheck_only_allows_the_same_capped_shot_and_no_new_regression():
    from app.qc.decisions import decide

    search = {"timestamp": 42.5, "score": 93, "at_limit_below_target": True}
    windows = [{"score": 95, "timestamp": 24.0, "independent": True}]
    repeat = {"timestamp": 42.49, "score": 93.1}
    assert decide(94, search, [], windows, repeat)["status"] == "cap_miss"
    repeat["score"] = 91.2
    assert decide(94, search, [], windows, repeat)["status"] == "recheck_miss"
    repeat["timestamp"] = 23
    with pytest.raises(ValueError):
        decide(94, search, [], windows, repeat)


def test_all_handler_factories_use_verified_quality_and_the_same_release_gate():
    from app.domain.models import ProcessingStage
    from app.worker import dv_handlers, handlers, vmaf_handlers

    for factory in (handlers, vmaf_handlers, dv_handlers):
        stages = factory.build_production_handlers()
        assert stages[ProcessingStage.QC].__func__ is dv_handlers.DolbyVisionProductionHandlers.qc
        assert stages[ProcessingStage.QUALITY_SEARCH].__func__ is (
            vmaf_handlers.VmafProductionHandlers.quality_search
        )


def test_sample_priorities_include_motion_detail_darkness_and_joins():
    from app.qc.packaged_video import sample_centers

    analysis = ["PREVIEW:5:55:0.6:0.13:0.4", "PREVIEW:6:70:0.001:0.01:0"]
    assert [sample_centers([15], [30], [80], analysis, n)[0] for n in range(4)] == [
        15, 30, 55, 80
    ]
