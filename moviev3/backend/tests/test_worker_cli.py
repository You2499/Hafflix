from __future__ import annotations

import sys

from app.worker import cli


def test_worker_id_prefers_explicit_environment(monkeypatch) -> None:
    monkeypatch.setenv("CINEMA_WORKER_ID", "worker-explicit")
    assert cli.worker_id() == "worker-explicit"


def test_worker_id_falls_back_to_host_and_pid(monkeypatch) -> None:
    monkeypatch.delenv("CINEMA_WORKER_ID", raising=False)
    monkeypatch.setattr(cli.socket, "gethostname", lambda: "host-a")
    monkeypatch.setattr(cli.os, "getpid", lambda: 1234)
    assert cli.worker_id() == "host-a:1234"


def test_build_runtime_configures_durable_worker(monkeypatch) -> None:
    sentinel_session = object()
    monkeypatch.setattr(cli, "worker_id", lambda: "worker-test")
    monkeypatch.setattr(cli, "OfflinePipeline", lambda: "pipeline")

    class FakeRuntime:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

    monkeypatch.setattr(cli, "WorkerRuntime", FakeRuntime)
    monkeypatch.setattr("app.db.SessionLocal", sentinel_session)

    runtime = cli.build_runtime(4.0)

    assert runtime.kwargs["session_factory"] is sentinel_session
    assert runtime.kwargs["pipeline_factory"]() == "pipeline"
    assert runtime.kwargs["worker_id"] == "worker-test"
    assert runtime.kwargs["poll_interval_seconds"] == 4.0


def test_main_runs_until_idle(monkeypatch) -> None:
    events: list[tuple[str, object]] = []

    class FakeRuntime:
        def run_once(self) -> None:
            events.append(("once", None))

        def run_until_idle(self) -> None:
            events.append(("idle", None))

        def run_forever(self) -> None:
            events.append(("forever", None))

    monkeypatch.setattr(cli, "build_runtime", lambda poll: FakeRuntime())
    monkeypatch.setattr(sys, "argv", ["cinema-worker", "--until-idle"])
    cli.main()

    assert events == [("idle", None)]
