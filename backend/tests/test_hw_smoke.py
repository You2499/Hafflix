from __future__ import annotations

import sys
import time
from pathlib import Path
from types import SimpleNamespace

from app.analysis import scenes as scenes_module
from app.analysis import complexity as complexity_module
from app.analysis.scenes import (
    SceneBoundary,
    probe_hw_decode,
    run_bounded,
)


def test_run_bounded_returns_output_on_success() -> None:
    rc, timed_out, tail = run_bounded(
        [sys.executable, "-c", "import sys; print('hello'); print('world')"],
        timeout_seconds=10.0,
    )
    assert timed_out is False
    assert rc == 0
    assert any("hello" in line for line in tail)


def test_run_bounded_kills_and_reports_on_timeout() -> None:
    started = time.monotonic()
    rc, timed_out, tail = run_bounded(
        [sys.executable, "-c", "import time; time.sleep(60)"],
        timeout_seconds=2.0,
    )
    elapsed = time.monotonic() - started
    assert timed_out is True
    assert elapsed < 20.0  # TERM + KILL backstop, never the full sleep
    assert isinstance(tail, list)  # kill still yields (possibly empty) logs


def test_run_bounded_spawn_failure_never_raises() -> None:
    rc, timed_out, tail = run_bounded(["/nonexistent-binary-xyz", "--x"], timeout_seconds=10.0)
    assert timed_out is False
    assert rc == 127
    assert any("spawn failed" in line for line in tail)


def test_probe_passes_on_clean_exit(monkeypatch) -> None:
    monkeypatch.setattr(scenes_module, "run_bounded", lambda *a, **k: (0, False, ["frame= 60"]))
    assert probe_hw_decode(Path("movie.mkv"), "ffmpeg") is True


def test_probe_fails_closed_on_timeout_error_or_exception(monkeypatch) -> None:
    monkeypatch.setattr(scenes_module, "run_bounded", lambda *a, **k: (0, True, []))
    assert probe_hw_decode(Path("movie.mkv"), "ffmpeg") is False
    monkeypatch.setattr(scenes_module, "run_bounded", lambda *a, **k: (1, False, ["error -78"]))
    assert probe_hw_decode(Path("movie.mkv"), "ffmpeg") is False

    def _boom(*a, **k):
        raise RuntimeError("nope")

    monkeypatch.setattr(scenes_module, "run_bounded", _boom)
    assert probe_hw_decode(Path("movie.mkv"), "ffmpeg") is False


def test_probe_logs_verdict_and_tail(monkeypatch) -> None:
    monkeypatch.setattr(scenes_module, "run_bounded", lambda *a, **k: (1, False, ["boom"]))
    messages: list[str] = []
    assert probe_hw_decode(Path("m.mkv"), "ffmpeg", on_log=lambda m, l="INFO": messages.append(m)) is False
    assert any("straight to software" in m for m in messages)


class _FakeProc:
    def __init__(self, lines: list[str], returncode: int = 0) -> None:
        self.stderr = iter(lines)
        self.returncode: int | None = None
        self._rc = returncode
        self.killed = False

    def poll(self):
        return self._rc

    def wait(self, timeout=None):
        self.returncode = self._rc
        return self._rc

    def kill(self):
        self.killed = True

    def terminate(self):
        self.killed = True


def _showinfo_lines() -> list[str]:
    return [
        "frame=  100 fps= 50 time=00:00:10.00 bitrate=N/A speed=5x    \n",
        "[Parsed_showinfo_3 @ 0x1] n: 5 pts: 100 pts_time:8.333333 duration: 1 duration_time:0.08 fmt:yuv420p\n",
        "frame=  200 fps= 50 time=00:00:20.00 bitrate=N/A speed=5x    \n",
        "[Parsed_showinfo_3 @ 0x1] n: 9 pts: 200 pts_time:16.666667 duration: 1 duration_time:0.08 fmt:yuv420p\n",
    ]


def test_detect_skips_hw_attempt_when_smoke_failed(monkeypatch) -> None:
    commands: list[list[str]] = []

    def _popen(cmd, **kwargs):
        commands.append(cmd)
        return _FakeProc(_showinfo_lines())

    monkeypatch.setattr(scenes_module.subprocess, "Popen", _popen)
    result = scenes_module._ffmpeg_detect_scenes(
        source=Path("movie.mkv"),
        duration=30.0,
        threshold=27.0,
        min_scene_len_seconds=1.0,
        ffmpeg_binary="ffmpeg",
        trust_hw=False,
    )
    assert result is not None and len(result) == 3  # 2 cuts -> 3 scenes
    assert len(commands) == 1  # software only, no HW attempt
    assert "-hwaccel" not in commands[0]


def test_detect_tries_hw_first_by_default(monkeypatch) -> None:
    commands: list[list[str]] = []

    def _popen(cmd, **kwargs):
        commands.append(cmd)
        return _FakeProc(_showinfo_lines())

    monkeypatch.setattr(scenes_module.subprocess, "Popen", _popen)
    result = scenes_module._ffmpeg_detect_scenes(
        source=Path("movie.mkv"),
        duration=30.0,
        threshold=27.0,
        min_scene_len_seconds=1.0,
        ffmpeg_binary="ffmpeg",
    )
    assert result is not None
    assert "-hwaccel" in commands[0]  # HW first, legacy order kept


def test_detect_scenes_auto_probes_only_when_undecided(monkeypatch, tmp_path: Path) -> None:
    src = tmp_path / "movie.mkv"
    src.write_bytes(b"x")
    calls: list[bool | None] = []

    def _probe(source, binary, on_log=None):
        calls.append(True)
        return False

    seen: list[bool | None] = []

    def _detect(**kwargs):
        seen.append(kwargs.get("trust_hw"))
        return (SceneBoundary(1, 0.0, 10.0),)

    monkeypatch.setattr(scenes_module, "probe_hw_decode", _probe)
    monkeypatch.setattr(scenes_module, "_ffmpeg_detect_scenes", _detect)
    out = scenes_module.detect_scenes(src, duration_seconds=10.0)
    assert out[0].end_seconds == 10.0
    assert calls == [True] and seen == [False]  # probed, verdict honored

    calls.clear()
    out = scenes_module.detect_scenes(src, duration_seconds=10.0, trust_hw=True)
    assert calls == []  # explicit verdict skips the smoke entirely


def test_complexity_fast_skips_hw_when_smoke_failed(monkeypatch, tmp_path: Path) -> None:
    src = tmp_path / "movie.mkv"
    src.write_bytes(b"x")
    flags: list[bool] = []

    def _single(source, scenes, samples, binary, use_hw, *a, **k):
        flags.append(use_hw)
        return ()

    monkeypatch.setattr(complexity_module, "_score_scenes_fast_single_pass", _single)
    scenes = (SceneBoundary(1, 0.0, 4.0),)
    complexity_module._score_scenes_fast(src, scenes, 2, "ffmpeg", None, None, None, None, trust_hw=False)
    assert flags == [False]  # software only


def test_smoke_env_parsing_falls_back_to_defaults(monkeypatch) -> None:
    monkeypatch.setenv("CINEMA_HW_SMOKE_SECONDS", "garbage")
    monkeypatch.setenv("CINEMA_HW_SMOKE_TIMEOUT", "garbage")
    assert scenes_module._smoke_test_seconds() == 5.0
    assert scenes_module._smoke_timeout_seconds() == 300.0
    monkeypatch.setenv("CINEMA_HW_SMOKE_TIMEOUT", "-5")
    assert scenes_module._smoke_timeout_seconds() == 30.0  # clamped to floor
    _ = SimpleNamespace()  # keep linters quiet about unused import surface
