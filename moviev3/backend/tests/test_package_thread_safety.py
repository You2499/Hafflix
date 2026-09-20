"""Regression tests for PACKAGE stage thread safety.

Background: the CMAF fragment monitor thread used to call
``context.update_progress()`` (a SQLAlchemy session commit) directly from a
non-main thread. Under parallel load the shared session wedged with
``This session is in 'prepared' state``, failing the entire PACKAGE stage.

Contract under test:
1. ``ProcessExecutor.run`` invokes an optional ``pump`` callback repeatedly
   on the calling thread while the subprocess runs.
2. The package monitor path never touches ``context`` (session) off-thread —
   enforced by AST: ``_monitor_fragments`` in ``handlers.py`` must not
   reference the ``context`` name at all.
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


def _monitor_function_source() -> ast.FunctionDef:
    path = Path(__file__).resolve().parents[1] / "app" / "worker" / "handlers.py"
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and node.name == "_monitor_fragments":
            return node
    raise AssertionError("_monitor_fragments not found in handlers.py")


def test_package_monitor_never_touches_session() -> None:
    func = _monitor_function_source()
    contexts = [
        node.id
        for node in ast.walk(func)
        if isinstance(node, ast.Name) and node.id == "context"
    ]
    assert contexts == [], (
        "package monitor thread references 'context' "
        "(session use off the main thread wedges transactions)"
    )
