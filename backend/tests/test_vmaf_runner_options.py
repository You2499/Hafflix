from __future__ import annotations

import re
from pathlib import Path
from types import SimpleNamespace

from app.encode.vmaf import VmafResult, metric_threads, run_vmaf


def test_uhd_metric_threads_follow_mac_memory_pressure(monkeypatch):
    monkeypatch.setattr("app.encode.vmaf.sys.platform", "darwin")
    monkeypatch.setattr("app.encode.vmaf.os.cpu_count", lambda: 8)
    marker = SimpleNamespace(stdout="1\n")
    monkeypatch.setattr("app.encode.vmaf.subprocess.run", lambda *args, **kw: marker)
    assert metric_threads(3840) == 6
    marker.stdout = "2\n"
    assert metric_threads(3840) == 1
    assert metric_threads(1920) == 6


def test_run_vmaf_scales_reference_and_limits_duration(tmp_path: Path, monkeypatch) -> None:
    reference = tmp_path / "reference.mp4"
    distorted = tmp_path / "distorted.mp4"
    reference.write_bytes(b"reference")
    distorted.write_bytes(b"distorted")

    def fake_run(command: list[str], **_: object) -> object:
        filtergraph = command[command.index("-lavfi") + 1]
        assert "[1:V:0]hwdownload,format=nv12,scale=1280:720:flags=lanczos" in filtergraph
        assert "[reference]" in filtergraph
        assert "[0:V:0]" in filtergraph
        assert command.count("-hwaccel") == 2
        assert filtergraph.count("settb=AVTB,setpts=N/(") == 2
        assert filtergraph.count("PTS-STARTPTS") == 0  # common frame index on MKV and MP4
        assert "libvmaf=" in filtergraph
        assert command.count("-t") == 2
        assert "-an" in command
        assert command[command.index("-t") + 1] == "8.000"
        match = re.search(r"log_path=([^:]+):", filtergraph)
        assert match
        Path(match.group(1)).write_text(
            '{"frames": [{}], "pooled_metrics": {"vmaf": {"mean": 94.0}}}',
            encoding="utf-8",
        )
        return type("Completed", (), {"returncode": 0, "stderr": ""})()

    monkeypatch.setattr("app.encode.vmaf.subprocess.run", fake_run)
    assert run_vmaf(
        reference,
        distorted,
        duration_seconds=8.0,
        width=1280,
        height=720,
    ) == VmafResult(94.0, 1)
