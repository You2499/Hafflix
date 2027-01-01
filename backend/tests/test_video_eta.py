from types import SimpleNamespace

from app.worker.video_eta import EncodeClock, queue_eta


def test_estimate_tracks_shared_lanes_then_exclusive_work():
    a = EncodeClock("avc", 2, 2400, 80, solo_prior=55)
    b = EncodeClock("hevc", 2, 2400, 80, solo_prior=55)
    uhd = EncodeClock("4k", 1, 2400, 150)
    clocks = [a, b, uhd]
    a.observe(0, 0)
    b.observe(0, 0)
    assert queue_eta(clocks, 2, 0) == 230
    a.observe(40, 0.5)
    b.observe(40, 0.5)
    assert queue_eta(clocks, 2, 40) == 190
    a.finish(80)
    b.observe(80, 0.8)
    assert queue_eta(clocks, 2, 80) == 161
    b.finish(91)
    assert queue_eta(clocks, 2, 91) == 150


def test_replay_and_join_do_not_teach_an_impossible_speed():
    clock = EncodeClock("hevc", 1, 50000, 1000)
    clock.observe(0, 0, "warmup")
    clock.observe(1, 0.70, resumed=True)
    clock.observe(101, 0.8)
    assert round(clock.remaining(101)) == 200
    clock.observe(110, 0, "verify")
    clock.observe(115, 0.75)
    assert clock.fraction == 0.8
    clock.observe(301, 0, "concat")
    stats = clock.finish(305)
    assert stats["wall_fps"] is None
    assert stats["verification_and_join_seconds"] == 9


def test_learned_fps_only_used_for_matching_codec_raster_and_concurrency():
    row = SimpleNamespace(width=1920, height=1080, codec="hevc")
    learned = {"hevc:1920x1080:2": 40, "hevc:1920x1080:1": 70}
    clock = EncodeClock.plan(row, 600, 24, 2, learned)
    assert clock.prior == 360
    assert clock.solo_prior == 14400 / 70
    assert clock.prior != EncodeClock.plan(row, 600, 24, 1, learned).prior
