"""Regression tests for PACKAGE stage thread safety.

Background: the CMAF fragment monitor thread used to call
``context.update_progress()`` (a SQLAlchemy session commit) directly from a
non-main thread. Under parallel load the shared session wedged with
``This session is in 'prepared' state``, failing the entire PACKAGE stage.

Contract under test:
1. ``ProcessExecutor.run`` invokes an optional ``pump`` callback repeatedly
   on the calling thread while the subprocess runs.
2. Fragment monitoring is performed directly by the executor pump, without
   spawning another monitor that might call a session from a different thread.
"""

import ast
import queue
import sys
import threading
from pathlib import Path

from app.worker.executor import ProcessExecutor


def test_executor_pump_runs_on_calling_thread() -> None:
    executor = ProcessExecutor()
    caller = threading.get_ident()
    calls: queue.Queue[int] = queue.Queue()
    result = executor.run(
        [sys.executable, "-c", "import time; time.sleep(0.4)"],
        pump=lambda: calls.put(threading.get_ident()),
    )
    assert result.returncode == 0
    seen = []
    while not calls.empty():
        seen.append(calls.get_nowait())
    assert seen, "pump was never invoked during execution"
    assert all(ident == caller for ident in seen), "pump left the calling thread"


def test_executor_pump_exception_does_not_fail_run() -> None:
    executor = ProcessExecutor()

    def bad_pump() -> None:
        raise RuntimeError("pump blew up")

    result = executor.run(
        [sys.executable, "-c", "print('ok')"],
        pump=bad_pump,
    )
    assert result.returncode == 0


def test_package_pumps_progress_without_a_monitor_thread() -> None:
    path = Path(__file__).resolve().parents[1] / "app"
    for file, function in (("worker/handlers.py", "package"), ("package/incremental.py", "package_track")):
        tree = ast.parse((path / file).read_text(encoding="utf-8"))
        func = next(n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == function)
        assert not any(isinstance(n, ast.Attribute) and n.attr == "Thread" for n in ast.walk(func))
    assert any(isinstance(n, ast.keyword) and n.arg == "pump" for n in ast.walk(func))
