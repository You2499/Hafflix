from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.analysis.complexity import SceneComplexity
from app.encode.quality_search import QualitySearchPolicy, complexity_multiplier, search_bitrate
from app.encode.vmaf import VmafResult, VmafUnavailable, run_vmaf


def test_complexity_multiplier_rewards_complex_content() -> None:
    simple = (SceneComplexity(1, 0, 10, 0, 0, 0, 0),)
    complex_scene = (SceneComplexity(1, 0, 10, 0, 0, 0, 1),)
    assert complexity_multiplier(complex_scene) > complexity_multiplier(simple)


def test_search_bitrate_converges_on_quality_threshold() -> None:
    scenes = (SceneComplexity(1, 0, 10, 0.5, 0.5, 0.2, 0.7),)

    def metric(rate: int, multiplier: float) -> float:
        return 80.0 + rate / 100_000.0 * multiplier

    result = search_bitrate(
        scenes,
        metric,
        QualitySearchPolicy(
            target_vmaf=90.0,
            minimum_bitrate_bps=100_000,
            maximum_bitrate_bps=2_000_000,
            iterations=12,
        ),
    )
    assert result.vmaf >= 90.0
    assert result.bitrate_bps < 2_000_000


def test_search_returns_maximum_when_target_is_unreachable() -> None:
    calls: list[int] = []

    def metric(rate: int, multiplier: float) -> float:
        calls.append(rate)
        return 85.0

    policy = QualitySearchPolicy(
        target_vmaf=93.0,
        minimum_bitrate_bps=500_000,
        maximum_bitrate_bps=2_000_000,
        iterations=4,
    )
    result = search_bitrate((), metric, policy)
    assert result.bitrate_bps == policy.maximum_bitrate_bps
    assert result.vmaf == 85.0
    assert calls == [policy.maximum_bitrate_bps]


def test_quality_search_rejects_invalid_policy() -> None:
    with pytest.raises(ValueError, match="target VMAF"):
        QualitySearchPolicy(target_vmaf=101.0)
    with pytest.raises(ValueError, match="maximum bitrate"):
        QualitySearchPolicy(minimum_bitrate_bps=2_000_000, maximum_bitrate_bps=1_000_000)


def test_run_vmaf_reads_json_log(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    reference = tmp_path / "reference.mp4"
    distorted = tmp_path / "distorted.mp4"
    reference.write_bytes(b"reference")
    distorted.write_bytes(b"distorted")

    def fake_run(command: list[str], **_: object) -> object:
        filtergraph = command[command.index("-lavfi") + 1]
        match = re.search(r"log_path=([^:]+):", filtergraph)
        assert match
        log_path = Path(match.group(1))
        log_path.write_text(
            '{"frames": [{}, {}], "pooled_metrics": {"vmaf": {"mean": 96.25}}}',
            encoding="utf-8",
        )
        return type("Completed", (), {"returncode": 0, "stderr": ""})()

    monkeypatch.setattr("app.encode.vmaf.subprocess.run", fake_run)
    result = run_vmaf(reference, distorted, ffmpeg_binary="ffmpeg")
    assert result == VmafResult(score=96.25, frames=2)


def test_run_vmaf_rejects_missing_input(tmp_path: Path) -> None:
    with pytest.raises(VmafUnavailable, match="missing"):
        run_vmaf(tmp_path / "missing.mp4", tmp_path / "also-missing.mp4")


@pytest.mark.parametrize("passing", [True, False])
def test_multi_window_search_skips_only_unnecessary_cap_checks(passing: bool) -> None:
    policy = QualitySearchPolicy(
        target_vmaf=94, minimum_bitrate_bps=1_000_000, maximum_bitrate_bps=9_000_000,
        defer_maximum=True,
    )
    calls = []

    def score(rate: int, _: float) -> float:
        calls.append(rate)
        return 94.5 if passing else 89

    result = search_bitrate((), score, policy)
    assert result.target_reached is passing
    if passing:
        assert calls == [5_000_000]
        assert result.bitrate_bps == 5_000_000
    else:
        assert calls == [5_000_000, 9_000_000]
        assert result.bitrate_bps == 9_000_000
