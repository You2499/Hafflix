"""Each process we launch here is local, disposable and owned by this test."""
import importlib.util
import socket
import sys
from pathlib import Path

import pytest


@pytest.fixture
def studio(tmp_path, monkeypatch):
    monkeypatch.setenv("HAFFLIX_NO_TUNNEL", "1")
    spec = importlib.util.spec_from_file_location(
        "studio", Path(__file__).resolve().parents[2] / "scripts/studio.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.RUN, module.LOG = tmp_path / "run", tmp_path / "logs"
    module.STATE = module.RUN / "status.json"
    module.LIVE, module.NEW, module.OLD = (tmp_path / name for name in ("live", "new", "old"))
    module.HOSTS = dict.fromkeys(module.PORTS, "127.0.0.1")
    return module


def test_reattach_uses_supervisor_database_and_honors_overrides(studio, monkeypatch, tmp_path):
    studio.RUN.mkdir()
    monkeypatch.delenv("HAFFLIX_TUI_DB", raising=False)
    db = tmp_path / "active.db"
    monkeypatch.setenv("CINEMA_DATABASE_URL", f"sqlite:///{db}")
    studio.Supervisor(False).status("ready")
    state = studio.read(studio.STATE)
    monkeypatch.delenv("CINEMA_DATABASE_URL")
    assert studio.dashboard_database(state) == db.resolve()
    assert studio.dashboard_database({}) == studio.BE / "cinema/cinema.db"
    monkeypatch.setenv("CINEMA_DATABASE_URL", "sqlite:///relative.db")
    assert studio.dashboard_database(state) == studio.BE / "relative.db"
    monkeypatch.setenv("HAFFLIX_TUI_DB", str(tmp_path / "explicit.db"))
    assert studio.dashboard_database(state) == (tmp_path / "explicit.db").resolve()


def test_group_permission_error_requires_exited_leader_and_no_live_members(studio, monkeypatch):
    from unittest.mock import Mock
    proc = Mock(pid=12345)
    proc.poll.return_value = 0
    monkeypatch.setattr(studio.os, "killpg", Mock(side_effect=PermissionError()))
    ps = Mock(return_value="  12345 Z\n  987 S\n")
    monkeypatch.setattr(studio.sp, "check_output", ps)
    studio.terminate(proc)
    proc.wait.assert_called_once()
    ps.return_value = "  12345 S\n"
    with pytest.raises(PermissionError):
        studio.terminate(proc)


def test_owner_lock_stale_pids_and_foreign_listener(studio):
    with studio.lock("owner"):
        assert studio.active() and studio.lock("owner") is None
    studio.write(studio.STATE, {"owner": 1, "phase": "ready", "instance": "old"})
    assert not studio.active()
    studio.stop()
    with socket.socket() as foreign:
        foreign.bind(("127.0.0.1", 0))
        foreign.listen(1)
        studio.PORTS["backend"] = foreign.getsockname()[1]
        with pytest.raises(RuntimeError, match="left alone"):
            studio.check_free("backend")
        with socket.create_connection(foreign.getsockname(), timeout=1):
            pass


def test_supervisor_recovers_dead_child_and_stops_own_group(studio, tmp_path):
    service = studio.Supervisor(False)
    service.services = {"dummy": (tmp_path, [sys.executable, "-c", "import time; time.sleep(15)"])}
    try:
        service.launch("dummy")
        previous = service.children["dummy"]
        previous.terminate()
        previous.wait(timeout=3)
        service.inspect("dummy")
        replacement = service.children["dummy"]
        assert previous.pid != replacement.pid
        service.inspect("dummy")
        assert service.health["dummy"] and service.restarts["dummy"] == 1
    finally:
        service.stop("dummy")
    assert replacement.poll() is not None and not service.children


def test_compiler_cleanup_preserves_live_build_rollback_and_links(studio, tmp_path):
    for root in (studio.OLD, studio.LIVE):
        root.mkdir()
        (root / "BUILD_ID").write_text("ok")
        for part in ("turbopack", "cache/webpack", "images"):
            cache = root / "cache" / part
            cache.mkdir(parents=True)
            (cache / "entry").write_text("content")
    nested = studio.OLD / "cache/cache"
    (nested / "turbopack").symlink_to(studio.LIVE / "cache/turbopack")
    (nested / "cache").symlink_to(studio.LIVE / "cache")
    assert studio.clean_build_caches() == 2
    assert studio.clean_build_caches() == 0
    assert (studio.LIVE / "cache/turbopack/entry").is_file()
    assert (studio.LIVE / "cache/cache/webpack/entry").is_file()
    assert (studio.OLD / "cache/images/entry").is_file()
    assert (studio.OLD / "BUILD_ID").read_text() == "ok"


def test_bad_public_build_restores_previous_bundle(studio, monkeypatch):
    service = studio.Supervisor(False)
    for folder, value in ((studio.LIVE, "good"), (studio.NEW, "bad")):
        folder.mkdir()
        (folder / "BUILD_ID").write_text(value)
    boots = []
    monkeypatch.setattr(service, "launch", lambda name: boots.append((studio.LIVE / "BUILD_ID").read_text()))

    def ready(name):
        if boots[-1] == "bad":
            raise RuntimeError("readiness failed")

    monkeypatch.setattr(service, "wait_ready", ready)
    with pytest.raises(RuntimeError, match="readiness"):
        service.deploy()
    assert boots == ["bad", "good"]
    assert (studio.LIVE / "BUILD_ID").read_text() == "good"
    assert (studio.NEW / "BUILD_ID").read_text() == "bad"


def test_wrapper_lifecycle_with_local_services(tmp_path):
    """The actual wrapper/control protocol, with no catalog, worker or tunnel."""
    import json
    import os
    import shutil
    import subprocess

    root = Path(__file__).resolve().parents[2]
    be = tmp_path / "backend"
    fe = tmp_path / "frontend"
    be.mkdir()
    (fe / "node_modules/.bin").mkdir(parents=True)
    (tmp_path / "scripts").mkdir()
    shutil.copyfile(root / "scripts/studio.py", tmp_path / "scripts/studio.py")
    for cmd in ("start.sh", "stop.sh", "restart.sh", "status.sh", "doctor.sh", "rebuild"):
        shutil.copy2(root / cmd, tmp_path / cmd)
    # HTTP stubs bind only to loopback, including for the public-frontend role.
    stub = """import sys, http.server, signal
signal.alarm(60)
handler = http.server.SimpleHTTPRequestHandler
handler.do_GET = lambda self: (self.send_response(200), self.end_headers())
http.server.HTTPServer(('127.0.0.1', int(sys.argv[sys.argv.index('--port') + 1])), handler).serve_forever()
"""
    (be / "uvicorn.py").write_text(stub)
    next_bin = fe / "node_modules/.bin/next"
    next_bin.write_text("#!/usr/bin/env python3\n" + stub)
    next_bin.chmod(0o755)
    (fe / "package.json").write_text(json.dumps({"scripts": {"build": "node build.cjs"}}))
    (fe / "build.cjs").write_text(
        'const fs = require("fs"), dir = process.env.NEXT_DIST_DIR;\n'
        'fs.mkdirSync(dir); fs.writeFileSync(dir + "/BUILD_ID", String(Date.now()));'
    )
    env = dict(os.environ, HAFFLIX_NO_TUNNEL="1", BACKEND_PYTHON=sys.executable,
               CINEMA_START_WORKER="0", HAFFLIX_READY_TIMEOUT="7", HAFFLIX_LOG_DIR=str(tmp_path / "logs"))
    sockets = []
    try:
        for key in ("BACKEND", "FRONTEND", "PUBLIC_FRONTEND"):
            s = socket.socket()
            sockets.append(s)
            s.bind(("127.0.0.1", 0))
            env[key + "_HOST"] = "127.0.0.1"
            env[key + "_PORT"] = str(s.getsockname()[1])
    finally:
        for s in sockets:
            s.close()

    def run(cmd, *args):
        try:
            return subprocess.check_output([str(tmp_path / cmd), *args], cwd=tmp_path,
                                           env=env, text=True, timeout=30, stderr=subprocess.STDOUT)
        except subprocess.SubprocessError:
            for log in (tmp_path / "logs").glob("*.log"):
                print(log.name, log.read_text()[-600:])
            raise

    def status():
        return json.loads(run("status.sh"))

    run("doctor.sh")
    try:
        run("start.sh", "--detach")
        first = status()
        assert first["phase"] == "ready" and len(first["services"]) == 3
        run("start.sh", "--detach")
        assert status()["instance"] == first["instance"]
        run("rebuild")
        assert (fe / ".next-prod-prev/BUILD_ID").exists()
        run("restart.sh", "--detach")
        second = status()
        assert second["instance"] != first["instance"] and second["phase"] == "ready"
    finally:
        run("stop.sh")
    assert status()["phase"] == "stopped"
    run("stop.sh")
    run("doctor.sh")
