"""RPU verification + DV fallback: the frame-0 x265 crash must be unreachable.

Provenance: a Profile 8 MKV whose container declares DV (DOVI configuration
record present) but whose decoded frames carry zero RPU side data made
`-dolbyvision 1` fail every DV encode on frame 0 with 'received frame
without AV_FRAME_DATA_DOVI_METADATA'. build_verified_plan is the single
choke point: no DV spec survives without positively verified RPU.
"""

from pathlib import Path

from app.encode import dolby_vision as dv_module
from app.encode import planner as planner_module
from app.encode.dolby_vision import (
    DolbyVisionRpuError,
    dolby_vision_fallback_kind,
    frame_lines_have_dovi_rpu,
    probe_dolby_vision_rpu,
)
from app.encode.planner import build_verified_plan
from app.media.probe import SourceAudioFacts, SourceProbe, SourceVideoFacts


def _dv_source(*, profile=8, level=6, compatibility=1) -> SourceProbe:
    return SourceProbe(
        format_name="matroska",
        duration_seconds=6427.0,
        video=SourceVideoFacts(
            width=3836,
            height=2072,
            fps=24.0,
            duration_seconds=6427.0,
            video_codec="hevc",
            color_primaries="bt709",
            transfer="bt709",
            matrix="bt709",
            hdr=True,
            dolby_vision=True,
            profile="Main 10",
            pixel_format="yuv420p10le",
            dolby_vision_profile=profile,
            dolby_vision_level=level,
            dolby_vision_compatibility_id=compatibility,
        ),
        audio=(
            SourceAudioFacts(
                codec="aac",
                channels=6,
                sample_rate=48000,
                language="en",
                bitrate_bps=384000,
                channel_layout="5.1",
            ),
        ),
    )


def test_frame_rpu_matcher_accepts_real_rpu_line() -> None:
    assert frame_lines_have_dovi_rpu(["side_data_type=Dolby Vision RPU"])


def test_frame_rpu_matcher_rejects_container_config_record() -> None:
    # The false signal behind the original crash: container declares DV
    # while decoded frames carry nothing.
    assert not frame_lines_have_dovi_rpu(
        [
            "side_data_type=DOVI configuration record",
            "dv_profile=8",
            "rpu_present_flag=1",
        ]
    )


def test_frame_rpu_matcher_rejects_plain_frames() -> None:
    assert not frame_lines_have_dovi_rpu(
        ["side_data_type=H.26[45] User Data Unregistered SEI message"]
    )
    assert not frame_lines_have_dovi_rpu([])


def test_probe_returns_false_on_any_failure(tmp_path) -> None:
    missing = tmp_path / "gone.mkv"
    assert probe_dolby_vision_rpu(missing) is False
    dv_module.clear_dolby_vision_rpu_cache()


def test_probe_caches_per_file(monkeypatch, tmp_path) -> None:
    src = tmp_path / "a.mkv"
    src.write_bytes(b"\x00" * 64)
    calls: list[str] = []

    def fake_run(*args, **kwargs):
        calls.append("run")

        class Done:
            returncode = 0
            stdout = "side_data_type=Dolby Vision RPU\n"

        return Done()

    monkeypatch.setattr(dv_module.subprocess, "run", fake_run)
    try:
        assert probe_dolby_vision_rpu(src) is True
        assert probe_dolby_vision_rpu(src) is True
        assert len(calls) == 1
    finally:
        dv_module.clear_dolby_vision_rpu_cache()


def test_fallback_kinds() -> None:
    assert dolby_vision_fallback_kind(8, 1) == "hdr10"
    assert dolby_vision_fallback_kind(8, 2) == "hdr10"
    assert dolby_vision_fallback_kind(8, None) == "hdr10"
    assert dolby_vision_fallback_kind(8, 4) == "hlg"
    assert dolby_vision_fallback_kind(5, None) == "sdr"
    assert dolby_vision_fallback_kind(None, None) is None
    assert dolby_vision_fallback_kind(7, 1) is None


def test_verified_plan_keeps_dv_when_rpu_present(monkeypatch) -> None:
    monkeypatch.setattr(
        planner_module, "probe_dolby_vision_rpu", lambda *args, **kwargs: True
    )
    notes: list[tuple[int, str]] = []
    plan = build_verified_plan(
        _dv_source(),
        source_path=Path("in.mkv"),
        on_dolby_vision_fallback=lambda profile, kind: notes.append((profile, kind)),
    )
    try:
        hevc = [s for s in plan.video_renditions if s.codec == "hevc"]
        assert hevc and all(s.dolby_vision_profile == 8 for s in hevc)
        assert plan.preserve_dolby_vision is True
        assert notes == []
    finally:
        dv_module.clear_dolby_vision_rpu_cache()


def test_verified_plan_downgrades_p8_to_hdr10_without_rpu(monkeypatch) -> None:
    monkeypatch.setattr(
        planner_module, "probe_dolby_vision_rpu", lambda *args, **kwargs: False
    )
    notes: list[tuple[int, str]] = []
    plan = build_verified_plan(
        _dv_source(),
        source_path=Path("in.mkv"),
        on_dolby_vision_fallback=lambda profile, kind: notes.append((profile, kind)),
    )
    try:
        assert notes == [(8, "hdr10")]
        assert plan.preserve_dolby_vision is False
        assert plan.preserve_hdr is True
        for spec in plan.video_renditions:
            assert spec.dolby_vision_profile is None
        hevc = [s for s in plan.video_renditions if s.codec == "hevc"]
        assert hevc
        # Genuine HDR10 tags on the HDR10-compatible base layer — never the
        # container's bt709 paint, never a dvh1 label.
        assert all(s.transfer == "smpte2084" for s in hevc)
        assert all(s.color_primaries == "bt2020" for s in hevc)
        assert all(s.matrix == "bt2020nc" for s in hevc)
        assert all(s.tonemap_sdr is False for s in hevc)
    finally:
        dv_module.clear_dolby_vision_rpu_cache()


def test_verified_plan_tonemaps_p5_without_rpu(monkeypatch) -> None:
    monkeypatch.setattr(
        planner_module, "probe_dolby_vision_rpu", lambda *args, **kwargs: False
    )
    plan = build_verified_plan(
        _dv_source(profile=5, compatibility=None), source_path=Path("in.mkv")
    )
    try:
        assert plan.preserve_dolby_vision is False
        assert plan.preserve_hdr is False
        for spec in plan.video_renditions:
            assert spec.dolby_vision_profile is None
            assert spec.tonemap_sdr is True
            assert (spec.color_primaries, spec.transfer, spec.matrix) == (
                "bt709",
                "bt709",
                "bt709",
            )
    finally:
        dv_module.clear_dolby_vision_rpu_cache()


def test_verified_plan_skips_probe_for_non_dv(monkeypatch) -> None:
    def _boom(*args, **kwargs):
        raise AssertionError("probe must not run without planned DV")

    monkeypatch.setattr(dv_module, "probe_dolby_vision_rpu", _boom)
    plan = build_verified_plan(
        _dv_source(profile=None, compatibility=None),
        source_path=Path("in.mkv"),
    )
    assert plan.preserve_dolby_vision is False


def test_dovi_rpu_error_is_a_runtime_error() -> None:
    assert issubclass(DolbyVisionRpuError, RuntimeError)


def test_hdr_specs_carry_setparams_with_spec_tags() -> None:
    from app.encode.ffmpeg import build_video_command
    from app.encode.planner import VideoRenditionSpec

    spec = VideoRenditionSpec(
        width=1920,
        height=1036,
        codec="hevc",
        quality_target=94.0,
        max_bitrate_bps=5_000_000,
        color_primaries="bt2020",
        transfer="smpte2084",
        matrix="bt2020nc",
    )
    command = build_video_command(Path("in.mkv"), Path("out.mp4"), spec)
    vf = command[command.index("-vf") + 1]
    assert (
        "setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc:range=tv"
        in vf
    )


def test_dv_specs_never_get_setparams() -> None:
    from app.encode.ffmpeg import build_video_command
    from app.encode.planner import VideoRenditionSpec

    spec = VideoRenditionSpec(
        width=1920,
        height=1036,
        codec="hevc",
        quality_target=94.0,
        max_bitrate_bps=5_000_000,
        color_primaries="bt709",
        transfer="bt709",
        matrix="bt709",
        dolby_vision_profile=8,
        dolby_vision_level=6,
        dolby_vision_compatibility_id=1,
    )
    command = build_video_command(Path("in.mkv"), Path("out.mp4"), spec)
    vf = command[command.index("-vf") + 1]
    assert "setparams" not in vf
    assert "-dolbyvision" in command
