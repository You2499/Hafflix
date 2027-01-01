from __future__ import annotations

import sys

import pytest
from app.media.videotoolbox import VT_INPUT

from app.worker.executor import ExecutionCancelled, ExecutionError, ProcessExecutor
from app.worker.resources import ResourceProfile, detect_profile


def test_process_executor_captures_stderr_without_pipe_deadlock() -> None:
    script = "import sys; sys.stderr.write('x' * 200000); sys.stderr.flush()"
    result = ProcessExecutor().run([sys.executable, "-c", script])
    assert result.returncode == 0
    assert len(result.stderr) == 200000


def test_process_executor_surfaces_failure() -> None:
    script = "import sys; sys.stderr.write('boom'); sys.exit(7)"
    try:
        ProcessExecutor().run([sys.executable, "-c", script])
    except ExecutionError as exc:
        assert str(exc) == "boom"
    else:
        raise AssertionError("expected ExecutionError")


def test_process_executor_cancels_running_process() -> None:
    script = "import time; time.sleep(10)"
    calls = 0

    def cancel() -> bool:
        nonlocal calls
        calls += 1
        return calls >= 2

    try:
        ProcessExecutor().run(
            [sys.executable, "-c", script],
            cancel=cancel,
            poll_interval_seconds=0.01,
        )
    except ExecutionCancelled:
        assert calls >= 2
    else:
        raise AssertionError("expected ExecutionCancelled")


def test_process_executor_heartbeats_long_running_process() -> None:
    heartbeats = 0

    def heartbeat() -> None:
        nonlocal heartbeats
        heartbeats += 1

    result = ProcessExecutor().run(
        [sys.executable, "-c", "import time; time.sleep(0.05)"],
        heartbeat=heartbeat,
        poll_interval_seconds=0.005,
        heartbeat_interval_seconds=0.01,
    )
    assert result.returncode == 0
    assert heartbeats >= 1


def test_resource_profile_is_conservative_and_platform_aware() -> None:
    profile = detect_profile()
    assert profile.cpu_count >= 1
    assert 1 <= profile.process_slots <= 2
    if profile.platform == "darwin":
        assert profile.prefers_videotoolbox is True
        assert profile.ffmpeg_input_options == VT_INPUT
    else:
        assert profile.prefers_videotoolbox is False
        with pytest.raises(RuntimeError, match="VideoToolbox"):
            _ = profile.ffmpeg_input_options


def test_resource_profile_contract() -> None:
    profile = ResourceProfile("darwin", 10, 1, True)
    assert profile.ffmpeg_input_options == VT_INPUT


def test_disabled_hardware_cannot_supply_software_options():
    with pytest.raises(RuntimeError, match="VideoToolbox"):
        _ = ResourceProfile("darwin", 8, 1, False).ffmpeg_input_options
