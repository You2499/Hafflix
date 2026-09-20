from __future__ import annotations

import re
from pathlib import Path

from app.encode.vmaf import VmafResult, run_vmaf


def test_run_vmaf_scales_reference_and_limits_duration(tmp_path: Path, monkeypatch) -> None:
    reference = tmp_path / "reference.mp4"
    distorted = tmp_path / "distorted.mp4"
    reference.write_bytes(b"reference")
    distorted.write_bytes(b"distorted")

    def fake_run(command: list[str], **_: object) -> object:
        filtergraph = command[command.index("-lavfi") + 1]
        assert "[1:v]scale=1280:720:flags=lanczos" in filtergraph
        assert "[reference]" in filtergraph
        assert "[0:v]" in filtergraph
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
