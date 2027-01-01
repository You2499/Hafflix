from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from app.domain.models import ProcessingStage
from app.encode.encoder import EncodedRendition
from app.encode.planner import EncodingPlan, VideoRenditionSpec
from app.encode.quality_search import QualitySearchResult
from app.encode.scene_rate import SceneRateAllocation, serialize_scene_rates
from app.encode.vmaf import VmafResult
from app.worker.vmaf_handlers import VmafProductionHandlers


def test_quality_search_uses_real_sample_encode_and_vmaf(monkeypatch, tmp_path: Path) -> None:
    handler = VmafProductionHandlers()
    row = SimpleNamespace(
        id="rendition-1",
        codec="h264",
        width=1280,
        height=720,
        bitrate_bps=1_200_000,
    )
    version = SimpleNamespace(id="version-1")
    context = SimpleNamespace(
        session=SimpleNamespace(commit=lambda: None),
        is_cancel_requested=lambda: False,
        storage=SimpleNamespace(),
    )
    handler._records = lambda _context: (SimpleNamespace(id="asset-1"), version, SimpleNamespace())  # type: ignore[method-assign]
    handler._probe = lambda _context: SimpleNamespace()  # type: ignore[method-assign]
    handler._version_dir = lambda _context: tmp_path  # type: ignore[method-assign]
    source = tmp_path / "source.mov"
    source.write_bytes(b"source")
    handler._source = lambda _context: source  # type: ignore[method-assign]

    scalar_calls = 0

    def fake_scalars(_query):
        nonlocal scalar_calls
        scalar_calls += 1
        return iter([row] if scalar_calls == 1 else [])

    context.session.scalars = fake_scalars

    spec = VideoRenditionSpec(
        width=1280,
        height=720,
        codec="h264",
        quality_target=94.0,
        max_bitrate_bps=1_200_000,
    )
    monkeypatch.setattr(
        "app.worker.vmaf_handlers.build_verified_plan",
        lambda _probe, **_: EncodingPlan((spec,), (), False, False),
    )
    monkeypatch.setattr(
        "app.worker.vmaf_handlers.QualitySearchPolicy",
        lambda **_kwargs: SimpleNamespace(
            target_vmaf=92.0,
            minimum_bitrate_bps=300_000,
            maximum_bitrate_bps=1_200_000,
        ),
    )

    sample_calls: list[tuple[Path, int, float]] = []

    def fake_encode_sample(
        _source_path: Path,
        sample_spec: VideoRenditionSpec,
        output_path: Path,
        duration_seconds: float,
        **_: object,
    ) -> Path:
        sample_calls.append(
            (output_path, sample_spec.max_bitrate_bps, duration_seconds)
        )
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_bytes(b"sample")
        return output_path

    handler.encoder.encode_video_sample = fake_encode_sample  # type: ignore[method-assign]

    vmaf_calls: list[tuple[Path, Path, int, int, float]] = []

    def fake_vmaf(reference: Path, distorted: Path, **kwargs: object) -> VmafResult:
        vmaf_calls.append(
            (
                reference,
                distorted,
                int(kwargs["width"]),
                int(kwargs["height"]),
                float(kwargs["duration_seconds"]),
            )
        )
        return VmafResult(95.5, 120)

    monkeypatch.setattr("app.worker.vmaf_handlers.run_vmaf", fake_vmaf)

    def fake_search(scenes, metric, policy):
        assert scenes == ()
        score = metric(900_000, 1.0)
        assert score == 95.5
        return QualitySearchResult(900_000, score, 1.0)

    monkeypatch.setattr("app.worker.vmaf_handlers.search_bitrate", fake_search)

    outputs = handler.quality_search(context)

    assert row.bitrate_bps == 900_000
    # Seven 4s reference slices (fractional-fallback offsets when no scenes
    # exist, incl. short hard cuts + max): one sample encode + VMAF per slice.
    # New pipeline judges worst slice, not mean — fake VMAF returns uniform
    # 95.5 so worst == mean here (600 -> 840 frames).
    assert len(sample_calls) == 7
    assert all(call[1:] == (900_000, 4.0) for call in sample_calls)
    assert len(vmaf_calls) == 7
    assert all(call[2:] == (1280, 720, 4.0) for call in vmaf_calls)
    assert sum(o.startswith("WINDOW:") for o in outputs) == 7
    assert outputs[7].startswith("SEARCH_WINDOW:rendition-1:")
    assert outputs[8:] == (
        "QUALITY_SEARCH:h264:1280x720:900000:95.500:840",
        "SCENE_RATES:rendition-1:[]",
    )
    assert not (tmp_path / "quality-search").exists()


def test_scene_rates_from_quality_search_are_applied_to_final_video(
    monkeypatch,
    tmp_path: Path,
) -> None:
    handler = VmafProductionHandlers()
    version = SimpleNamespace(id="version-1")
    row = SimpleNamespace(
        id="rendition-1",
        codec="h264",
        width=1280,
        height=720,
        bitrate_bps=900_000,
        path=str(tmp_path / "video" / "rendition-1" / "video.mp4"),
        ready=False,
    )
    source = tmp_path / "source.mov"
    source.write_bytes(b"source")
    scene_allocations = (
        SceneRateAllocation(0, 0.0, 4.0, 700_000, 0.1),
        SceneRateAllocation(1, 4.0, 8.0, 1_100_000, 0.9),
    )
    quality_outputs = (
        f"SCENE_RATES:{row.id}:{serialize_scene_rates(scene_allocations)}",
    )
    context = SimpleNamespace(
        session=SimpleNamespace(
            commit=lambda: None,
            scalars=lambda _query: iter([row]),
        ),
        is_cancel_requested=lambda: False,
        previous_outputs={ProcessingStage.QUALITY_SEARCH: quality_outputs},
    )
    handler._records = lambda _context: (SimpleNamespace(id="asset-1"), version, SimpleNamespace())  # type: ignore[method-assign]
    handler._probe = lambda _context: SimpleNamespace()  # type: ignore[method-assign]
    handler._source = lambda _context: source  # type: ignore[method-assign]
    plan_spec = VideoRenditionSpec(
        width=1280,
        height=720,
        codec="h264",
        quality_target=94.0,
        max_bitrate_bps=1_200_000,
    )
    monkeypatch.setattr(
        "app.worker.vmaf_handlers.build_verified_plan",
        lambda _probe, **_: EncodingPlan((plan_spec,), (), False, False),
    )

    captured: list[tuple[VideoRenditionSpec, tuple[SceneRateAllocation, ...]]] = []

    def fake_scene_aware(
        _source_path: Path,
        spec: VideoRenditionSpec,
        output_dir: Path,
        allocations: tuple[SceneRateAllocation, ...],
        **_: object,
    ) -> EncodedRendition:
        captured.append((spec, allocations))
        target = output_dir / "h264-1280x720.mp4"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"encoded")
        return EncodedRendition(target, spec.width, spec.height, spec.codec, spec.max_bitrate_bps)

    handler.encoder.encode_video_scene_aware = fake_scene_aware  # type: ignore[method-assign]
    outputs = handler.video(context)

    assert row.ready is True
    assert outputs == ("VIDEO_RENDITIONS_READY", "SCENE_AWARE_RATES_APPLIED")
    assert len(captured) == 1
    assert captured[0][0].max_bitrate_bps == 900_000
    assert captured[0][1] == scene_allocations


def test_pipeline_uses_vmaf_production_handler_factory() -> None:
    from app.worker.pipeline import OfflinePipeline

    handlers = OfflinePipeline().handlers
    quality_handler = handlers[ProcessingStage.QUALITY_SEARCH]
    assert isinstance(getattr(quality_handler, "__self__", None), VmafProductionHandlers)


def test_video_reencodes_rendition_with_wrong_transfer_tag(
    monkeypatch,
    tmp_path: Path,
) -> None:
    """Checkpoint resume must not reuse a file with wrong color tags.

    Regression for Mutiny: tonemapped H.264 intermediates carried PQ VUI
    at the right size/duration/dims. The old skip path logged "Skipping
    verified rendition" unconditionally (continue outside the if), so any
    resume reused them and MANIFESTS failed the color-truth gate.
    """
    from app.media.probe import SourceProbe  # noqa: F401 (import shape guard)

    handler = VmafProductionHandlers()
    version = SimpleNamespace(id="version-1")
    asset = SimpleNamespace(id="asset-1", duration_seconds=100.0)
    good_path = tmp_path / "video" / "good" / "h264-1280x720.mp4"
    bad_path = tmp_path / "video" / "bad" / "h264-1920x1080.mp4"
    for path in (good_path, bad_path):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x" * 11_000)
    good_row = SimpleNamespace(
        id="good", codec="h264", width=1280, height=720,
        bitrate_bps=900_000, path=str(good_path), ready=False,
    )
    bad_row = SimpleNamespace(
        id="bad", codec="h264", width=1920, height=1080,
        bitrate_bps=1_800_000, path=str(bad_path), ready=False,
    )
    logs: list[str] = []
    context = SimpleNamespace(
        session=SimpleNamespace(
            commit=lambda: None,
            scalars=lambda _query: iter([good_row, bad_row]),
        ),
        is_cancel_requested=lambda: False,
        previous_outputs={ProcessingStage.QUALITY_SEARCH: ()},
        log=lambda msg, _lvl="INFO", _payload=None: logs.append(msg),
    )
    handler._records = lambda _context: (asset, version, SimpleNamespace())  # type: ignore[method-assign]
    handler._probe = lambda _context: SimpleNamespace(  # type: ignore[method-assign]
        video=SimpleNamespace(fps=24.0), duration_seconds=100.0
    )
    handler._source = lambda _context: tmp_path / "source.mov"  # type: ignore[method-assign]
    good_spec = VideoRenditionSpec(
        width=1280, height=720, codec="h264", quality_target=94.0,
        max_bitrate_bps=900_000, color_primaries="bt709",
        transfer="bt709", matrix="bt709", tonemap_sdr=True,
    )
    bad_spec = VideoRenditionSpec(
        width=1920, height=1080, codec="h264", quality_target=94.0,
        max_bitrate_bps=1_800_000, color_primaries="bt709",
        transfer="bt709", matrix="bt709", tonemap_sdr=True,
    )
    monkeypatch.setattr(
        "app.worker.vmaf_handlers.build_verified_plan",
        lambda _probe, **_: EncodingPlan((good_spec, bad_spec), (), False, False),
    )

    from app.qc.identity import digest, encode_identity, record_receipt

    for row, spec in ((good_row, good_spec), (bad_row, bad_spec)):
        row.pixel_format = "yuv420p"
        key = digest(encode_identity(), "", 24., False, spec, row.bitrate_bps, (), ())
        record_receipt(Path(row.path), key)

    def fake_probe(path: Path):
        transfer = "bt709" if "good" in str(path) else "smpte2084"
        width, height = (1280, 720) if "good" in str(path) else (1920, 1080)
        return SimpleNamespace(
            duration_seconds=100.0,
            video=SimpleNamespace(width=width, height=height, transfer=transfer, video_codec="h264", pixel_format="yuv420p"),
        )

    monkeypatch.setattr("app.worker.vmaf_handlers.probe_file", fake_probe)

    encoded: list[str] = []

    def fake_encode(_source_path: Path, spec: VideoRenditionSpec, output_dir: Path, **_: object) -> EncodedRendition:
        encoded.append(f"{spec.codec}-{spec.width}x{spec.height}")
        (output_dir / "out.mp4").write_bytes(b"new media")
        return EncodedRendition(output_dir / "out.mp4", spec.width, spec.height, spec.codec, spec.max_bitrate_bps)

    handler.encoder.encode_video = fake_encode  # type: ignore[method-assign]
    handler.encoder.encode_video_scene_aware = fake_encode  # type: ignore[method-assign]

    outputs = handler.video(context)

    assert outputs == ("VIDEO_RENDITIONS_READY", "SCENE_AWARE_RATES_APPLIED")
    # Good file reused, bad file re-encoded — never silently skipped.
    assert encoded == ["h264-1920x1080"]
    assert good_row.ready is True
    assert bad_row.ready is True
    assert sum("Skipping verified rendition" in msg for msg in logs) == 1
    assert sum("Re-encoding" in msg for msg in logs) == 1


def test_motion_windows_include_short_cuts_and_exclude_overlap() -> None:
    from app.worker.vmaf_handlers import _sample_offsets

    scenes = [SimpleNamespace(start_seconds=21, end_seconds=22, complexity=0.95)]
    offsets = _sample_offsets(scenes, [315.0, 315.5, 512.0], 600)
    assert offsets[:3] == [313, 510, 19.5]
    assert len(offsets) == 7
    assert _sample_offsets([], [], 3) == [0]


@pytest.mark.parametrize("threshold", [25_000_000, 47_000_000, 80_000_000])
def test_uhd_extends_only_a_failed_search_and_measures_the_new_limit(
    tmp_path: Path, monkeypatch, threshold: int
) -> None:
    row = SimpleNamespace(id="4k", codec="hevc", width=3840, height=2160, bitrate_bps=40_000_000)
    spec = VideoRenditionSpec(3840, 2160, "hevc", 94.0, 40_000_000, uhd_limit_bps=60_000_000)
    handler = VmafProductionHandlers()
    results = iter(([row], []))
    ctx = SimpleNamespace(session=SimpleNamespace(
        commit=lambda: None, scalars=lambda _query: iter(next(results)),
    ))
    monkeypatch.setattr(handler, "_records", lambda _: (None, SimpleNamespace(id="version"), None))
    monkeypatch.setattr(handler, "_version_dir", lambda _: tmp_path)
    monkeypatch.setattr(handler, "_source", lambda _: tmp_path / "original.mp4")
    monkeypatch.setattr(handler, "_probe", lambda _: SimpleNamespace(duration_seconds=120))
    monkeypatch.setattr(
        "app.worker.vmaf_handlers.build_verified_plan",
        lambda *_args, **_kwargs: EncodingPlan((spec,), (), False, False),
    )
    trials = []

    def sample(_source, candidate, _path, **_kwargs):
        trials.append(candidate.max_bitrate_bps)

    monkeypatch.setattr(handler.encoder, "encode_video_sample", sample)
    monkeypatch.setattr(
        "app.worker.vmaf_handlers.run_vmaf",
        lambda *_args, **_kwargs: VmafResult(95 if trials[-1] >= threshold else 90, 96),
    )
    outputs = handler.quality_search(ctx)
    import json
    worst = json.loads(next(s for s in outputs if s.startswith("SEARCH_WINDOW:4k:")).split(":", 2)[2])
    assert worst["timestamp"] in [float(s.split(":")[1]) for s in outputs if s.startswith("WINDOW:")]
    assert worst["at_limit_below_target"] is (threshold > 60_000_000)
    assert worst["score"] == (90 if threshold > 60_000_000 else 95)
    assert trials.count(row.bitrate_bps) == 7
    if threshold < 40_000_000:
        assert threshold <= row.bitrate_bps <= 40_000_000
        assert max(trials) <= 40_000_000
    else:
        assert max(trials) == 60_000_000
        assert trials.count(60_000_000) == 7
        if threshold > 60_000_000:
            assert row.bitrate_bps == 60_000_000
        else:
            assert threshold <= row.bitrate_bps < 60_000_000
