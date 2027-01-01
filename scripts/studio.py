"""Single-owner local supervisor. A client never signals a PID read from disk."""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import shutil
import signal
import socket
import subprocess as sp
import sys
import time
import urllib.request
from contextlib import suppress
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
BE, FE = ROOT / "backend", ROOT / "frontend"
LOG = Path(os.environ.get("HAFFLIX_LOG_DIR", BE / "cinema/logs")).expanduser().resolve()
RUN = BE / "cinema" / "run"
PY = os.environ.get("BACKEND_PYTHON", str(BE / ".venv/bin/python"))
NEXT = str(FE / "node_modules/.bin/next")
CF = os.environ.get("CLOUDFLARED_BIN", "cloudflared")
LIVE, NEW, OLD = (FE / suffix for suffix in (".next-prod", ".next-prod-next", ".next-prod-prev"))
HOSTS = dict(backend="127.0.0.1", frontend="::", public_frontend="::")
PORTS = dict(backend=8000, frontend=3000, public_frontend=3001)
for key in PORTS:
    HOSTS[key] = os.getenv(key.upper() + "_HOST", HOSTS[key])
    PORTS[key] = int(os.getenv(key.upper() + "_PORT", PORTS[key]))


def origin(name):
    host = HOSTS[name]
    if host in ("::", "0.0.0.0"):
        host = "127.0.0.1"
    if ":" in host:
        host = f"[{host}]"
    return f"http://{host}:{PORTS[name]}"


ORIGIN = os.getenv("BACKEND_ORIGIN", origin("backend"))
ENV = dict(os.environ, BACKEND_ORIGIN=ORIGIN, PYTHONUNBUFFERED="1", HAFFLIX_MANAGED="1")
STATE = RUN / "status.json"


def write(path, data):
    tmp = path.with_name(f".{path.name}-{os.getpid()}")
    tmp.write_text(json.dumps(data))
    tmp.replace(path)


def read(path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def lock(name):
    RUN.mkdir(mode=0o700, parents=True, exist_ok=True)
    handle = (RUN / name).open("a")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return handle
    except BlockingIOError:
        handle.close()
        return None


def active():
    handle = lock("owner")
    if handle is None:
        return True
    handle.close()
    return False


def log_file(name):
    LOG.mkdir(parents=True, exist_ok=True)
    path = LOG / (name.replace("_", "-") + ".log")
    if path.exists() and path.stat().st_size > 8_000_000:
        path.replace(path.with_suffix(".log.1"))
    return path.open("ab")


LOCAL = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def probe(name):
    try:
        url = origin(name) + ("/healthz" if name == "backend" else "/")
        with LOCAL.open(url, timeout=3) as response:
            return 200 <= response.status < 400
    except (OSError, ValueError) as exc:
        print(f"Readiness {name}: {exc}", flush=True)
        return False


def check_free(name):
    host = HOSTS[name]
    with socket.socket(socket.AF_INET6 if ":" in host else socket.AF_INET) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind((host, PORTS[name]))
        except OSError as exc:
            raise RuntimeError(f"{name} cannot bind {host} port {PORTS[name]}. Existing listeners left alone. {exc}") from exc


def prerequisites():
    if len(set(PORTS.values())) != len(PORTS) or not all(0 < i < 65536 for i in PORTS.values()):
        raise RuntimeError("Use distinct valid ports")
    for binary in (PY, NEXT, "node", "npm"):
        if not shutil.which(binary):
            raise RuntimeError(f"Missing executable {binary}")
    if int(sp.check_output(["node", "-p", "process.versions.node.split('.')[0]"], timeout=5)) < 22:
        raise RuntimeError("Node 22 or newer required")
    mode = os.getenv("CINEMA_START_WORKER", "auto").lower()
    if mode in ("0", "false", "no"):
        return False
    if mode not in ("auto", "1", "true", "yes"):
        raise RuntimeError("Invalid CINEMA_START_WORKER")
    tools = [os.getenv("CINEMA_" + key + "_BINARY", exe)
             for key, exe in [("FFMPEG", "ffmpeg"), ("FFPROBE", "ffprobe"), ("SHAKA_PACKAGER", "packager")]]
    errors = [name for name in [*tools, str(FE / "node_modules/.bin/esbuild")] if not shutil.which(name)]
    if os.getenv("CINEMA_DISABLE_VIDEOTOOLBOX", "").lower() in ("1", "true", "yes"):
        errors.append("VideoToolbox disabled")
    if not errors:
        for flag, features in [("-encoders", ["hevc_videotoolbox", "h264_videotoolbox"]),
                               ("-filters", ["libvmaf", "scale_vt", "hwdownload"])]:
            listing = sp.check_output([tools[0], "-hide_banner", flag], text=True, timeout=10)
            errors.extend(f for f in features if f not in listing)
        if sp.run([PY, "-c", "import playwright.sync_api, httpx"], cwd=BE, timeout=10).returncode:
            errors.append("Playwright/httpx")
        if sys.platform == "darwin" and not Path("/Applications/Google Chrome.app").is_dir():
            errors.append("Google Chrome")
    if errors:
        print("Worker unavailable. Check " + ", ".join(errors), file=sys.stderr)
        if mode != "auto":
            raise RuntimeError("Required worker dependencies unavailable")
    return not errors


def terminate(proc, grace=8):
    # Only groups created by this supervisor. Descendants can outlive the leader.
    if proc is None:
        return
    if proc.poll() is None:
        with suppress(ProcessLookupError):
            proc.terminate()
        with suppress(sp.TimeoutExpired):
            proc.wait(timeout=grace)
    try:
        os.killpg(proc.pid, signal.SIGTERM)
        for _ in range(20):
            proc.poll()
            time.sleep(.1)
            os.killpg(proc.pid, 0)
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    except PermissionError:
        # macOS can return EPERM as a build's process group disappears.
        # Only ignore it for a reaped leader with no live group members.
        if proc.poll() is None:
            raise
        groups = sp.check_output(["ps", "-axo", "pgid=,stat="], text=True, timeout=5)
        if any(line.split()[0] == str(proc.pid) and not line.split()[1].startswith("Z")
               for line in groups.splitlines() if len(line.split()) >= 2):
            raise
    proc.wait(timeout=5)


def clean_build_caches():
    """Drop compiler artifacts only in the inactive rollback bundle."""
    if OLD.is_symlink() or not (OLD / "BUILD_ID").is_file():
        return 0
    removed = 0
    cache = OLD / "cache"
    # Older launchers repeatedly copied an entire cache inside itself.
    while not cache.is_symlink() and cache.is_dir():
        for name in ("turbopack", "webpack"):
            target = cache / name
            if target.is_symlink() or not target.is_dir():
                continue
            try:
                shutil.rmtree(target)
                removed += 1
            except OSError as exc:
                print(f"Could not clear inactive compiler cache {target}: {exc}", file=sys.stderr)
        cache = cache / "cache"
    if removed:
        print(f"Cleared {removed} inactive compiler cache directories", flush=True)
    return removed


def build():
    clean_build_caches()
    sha = sp.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, stdout=sp.PIPE, text=True).stdout.strip()
    if NEW.exists():
        shutil.rmtree(NEW)
    print(f"Compiling staged frontend. Log in {LOG}/public-frontend-build.log", flush=True)
    with log_file("public-frontend-build") as out:
        proc = sp.Popen(["npm", "run", "build"], cwd=FE, env=dict(ENV, NEXT_DIST_DIR=NEW.name,
                        NEXT_PUBLIC_GIT_SHA=sha or "dev"), stdout=out, stderr=sp.STDOUT, start_new_session=True)
        try:
            if proc.wait(timeout=900) or not (NEW / "BUILD_ID").is_file():
                raise RuntimeError("Build failed. Live bundle untouched.")
        finally:
            terminate(proc, 0)


def rotate():
    if not (NEW / "BUILD_ID").is_file():
        raise RuntimeError("Staged bundle missing")
    if OLD.exists():
        shutil.rmtree(OLD)
    if LIVE.exists():
        LIVE.rename(OLD)
    try:
        NEW.rename(LIVE)
    except BaseException:
        if OLD.exists():
            OLD.rename(LIVE)
        raise
    clean_build_caches()


def sync_url(url):
    # No credentials in process arguments, logs or source.
    secret = os.getenv("CONVEX_SYNC_SECRET")
    if not secret:
        with suppress(ImportError):
            from dotenv import dotenv_values
            secret = (dotenv_values(BE / ".env").get("CONVEX_SYNC_SECRET")
                      or dotenv_values(FE / ".env.local").get("CONVEX_SYNC_SECRET"))
    if not secret:
        print("Gateway sync skipped. Configure CONVEX_SYNC_SECRET.")
        return False
    gateway = os.getenv("CONVEX_GATEWAY_URL", "https://sensible-lark-802.convex.site")
    if not gateway.startswith("https://"):
        raise RuntimeError("Gateway must use HTTPS")
    req = urllib.request.Request(gateway.rstrip("/") + "/api/tunnel/update",
                                 data=json.dumps({"url": url}).encode(),
                                 headers={"Authorization": f"Bearer {secret}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=5) as response:
        print(f"Gateway sync HTTP {response.status}")
        return 200 <= response.status < 300


def dashboard_database(state=None):
    """Use the running studio's SQLite file when attaching from another shell."""
    explicit = os.getenv("HAFFLIX_TUI_DB")
    if explicit:
        return Path(explicit).expanduser().resolve()
    database = os.getenv("CINEMA_DATABASE_URL", "")
    if database.startswith("sqlite:///"):
        return (BE / database[len("sqlite:///"):]).resolve()
    if state and state.get("dashboard_db"):
        return Path(state["dashboard_db"]).resolve()
    return BE / "cinema/cinema.db"


class Supervisor:
    def __init__(self, worker):
        self.services = {
            "backend": (BE, [PY, "-m", "uvicorn", "app.main:app", "--reload", "--timeout-graceful-shutdown", "5"]),
            "frontend": (FE, [NEXT, "dev"]),
            "public_frontend": (FE, [NEXT, "start"]),
        }
        for name, (_, args) in self.services.items():
            args.extend(["--host" if name == "backend" else "--hostname", HOSTS[name], "--port", str(PORTS[name])])
        if worker:
            self.services["worker"] = (BE, [PY, "-m", "app.worker.cli", "--poll-interval",
                                                 os.getenv("CINEMA_WORKER_POLL_INTERVAL", "2")])
        if shutil.which(CF) and os.getenv("HAFFLIX_NO_TUNNEL") != "1":
            self.services["cloudflare"] = (ROOT, [CF, "tunnel", "--no-autoupdate", "--protocol", "http2",
                "--edge-ip-version", "4", "--heartbeat-interval", "5s", "--heartbeat-count", "5",
                "--url", origin("public_frontend")])
        self.children = {}
        self.stopping = False
        self.health = {}
        self.misses = {}
        self.restarts = {}
        self.retry_after = {}
        self.born = {}
        self.url = None
        self.synced = False
        self.next_sync = 0.0
        self.instance = uuid4().hex

    def status(self, phase):
        write(STATE, dict(phase=phase, owner=os.getpid(), instance=self.instance, ports=PORTS, urls={k: origin(k) for k in PORTS},
                          dashboard_db=str(dashboard_database()),
                          tunnel=self.url, gateway_synced=self.synced, updated=time.time(), services={
                              name: {"pid": child.pid, "ready": child.poll() is None and self.health.get(name, False),
                                     "restarts": self.restarts.get(name, 0)}
                              for name, child in self.children.items()}))

    def launch(self, name):
        cwd, args = self.services[name]
        if name in PORTS:
            check_free(name)
        env = ENV.copy()
        if name == "public_frontend":
            env["NEXT_DIST_DIR"] = LIVE.name
        elif name == "frontend":
            env.pop("NEXT_DIST_DIR", None)
        with log_file(name) as log:
            if name == "cloudflare":
                self.url = None
                self.synced = False
                self.next_sync = 0.0
                self.log_offset = log.tell()
            self.children[name] = sp.Popen(args, cwd=cwd, env=env, stdin=sp.DEVNULL, stdout=log,
                                            stderr=sp.STDOUT, start_new_session=True)
        self.born[name] = time.monotonic()
        self.health[name] = False
        self.misses[name] = 0
        print(f"Started {name} pid {self.children[name].pid}", flush=True)

    def stop(self, name):
        terminate(self.children.get(name), 15 if name == "worker" else 5)
        self.children.pop(name, None)
        self.health[name] = False

    def wait_ready(self, name):
        deadline = time.monotonic() + float(os.getenv("HAFFLIX_READY_TIMEOUT", "75"))
        while time.monotonic() < deadline and not self.stopping:
            for request_path in RUN.glob("request-*"):
                req = read(request_path)
                if req.get("instance") == self.instance and req.get("action") == "stop":
                    self.stopping = True
                    raise RuntimeError("Startup cancelled by stop request")
            if self.children[name].poll() is not None:
                break
            if probe(name) and self.children[name].poll() is None:
                self.health[name] = True
                return
            time.sleep(.4)
        raise RuntimeError(f"{name} failed readiness. See {LOG}")

    def deploy(self):
        self.stop("public_frontend")
        try:
            rotate()
            try:
                self.launch("public_frontend")
                self.wait_ready("public_frontend")
            except BaseException:
                self.stop("public_frontend")
                LIVE.rename(NEW)
                if OLD.exists():
                    OLD.rename(LIVE)
                raise
        except BaseException:
            if LIVE.exists() and not self.stopping:
                self.launch("public_frontend")
                self.wait_ready("public_frontend")
            raise

    def inspect(self, name):
        child = self.children.get(name)
        now = time.monotonic()
        alive = child is not None and child.poll() is None
        if alive and name == "cloudflare" and self.url is None:
            with (LOG / "cloudflare.log").open("rb") as f:
                f.seek(self.log_offset)
                matches = re.findall(rb"https://[a-zA-Z0-9-]+\.trycloudflare\.com", f.read())
            if matches:
                self.url = matches[-1].decode()
        if alive and name == "cloudflare" and self.url and not self.synced and now >= self.next_sync:
            self.next_sync = now + 60
            with suppress(OSError, RuntimeError):
                self.synced = sync_url(self.url)
        healthy = alive and (probe(name) if name in PORTS else name != "cloudflare" or bool(self.url))
        self.health[name] = healthy
        if healthy:
            self.misses[name] = 0
            if now - self.born[name] > 120:
                self.restarts[name] = 0
            return
        self.misses[name] = self.misses.get(name, 0) + 1
        if alive and (self.misses[name] < 3 or now - self.born[name] < 45):
            return
        if now < self.retry_after.get(name, 0):
            return
        self.stop(name)
        count = self.restarts.get(name, 0) + 1
        self.restarts[name] = count
        self.retry_after[name] = now + min(300, 2 ** min(9, count))
        try:
            self.launch(name)
        except (RuntimeError, OSError) as exc:
            print(f"Retrying {name} later. {exc}", flush=True)

    def run(self):
        def shutdown(*_):
            self.stopping = True
        signal.signal(signal.SIGTERM, shutdown)
        signal.signal(signal.SIGINT, shutdown)
        try:
            self.status("starting")
            for name in self.services:
                if self.stopping:
                    return
                self.launch(name)
                if name in PORTS:
                    self.wait_ready(name)
            check_at = 0
            while not self.stopping:
                for path in RUN.glob("request-*"):
                    req = read(path)
                    path.unlink(missing_ok=True)
                    if req.get("instance") != self.instance:
                        continue
                    action = req.get("action")
                    result = {}
                    try:
                        if action == "stop":
                            self.stopping = True
                        elif action == "tunnel":
                            if "cloudflare" not in self.services:
                                raise RuntimeError("Tunnel disabled")
                            self.stop("cloudflare")
                            self.launch("cloudflare")
                        elif action == "deploy":
                            self.deploy()
                        elif action == "ensure":
                            self.retry_after.clear()
                        check_at = 0
                    except Exception as exc:
                        result["error"] = str(exc)
                    write(path.with_name(path.name.replace("request-", "reply-")), result)
                if self.stopping:
                    break
                if time.monotonic() >= check_at:
                    for name in self.services:
                        self.inspect(name)
                    self.status("ready" if all(self.health.get(s) for s in self.services if s != "cloudflare") else "degraded")
                    check_at = time.monotonic() + 5
                time.sleep(.25)
        finally:
            with suppress(OSError):
                self.status("stopping")
            for name in reversed(list(self.children)):
                with suppress(Exception):
                    self.stop(name)
            self.status("stopped")


def request(action, timeout=40):
    token = uuid4().hex
    req, reply = RUN / ("request-" + token), RUN / ("reply-" + token)
    state = read(STATE)
    if not active() or not state.get("instance"):
        raise RuntimeError("No active supervisor")
    write(req, {"instance": state["instance"], "action": action})
    try:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if reply.exists():
                result = read(reply)
                if result.get("error"):
                    raise RuntimeError(result["error"])
                return
            if not active():
                if action == "stop":
                    return
                break
            time.sleep(.2)
        raise RuntimeError(f"No response to {action}. Check supervisor.log")
    finally:
        req.unlink(missing_ok=True)
        reply.unlink(missing_ok=True)


def stop():
    if active():
        request("stop")
        for _ in range(270):
            if not active():
                break
            time.sleep(.2)
        if active():
            raise RuntimeError("Still stopping. Check supervisor.log")
    print("Studio stopped")


def start():
    if active():
        request("ensure", 95)
        for _ in range(180):
            state = read(STATE)
            if not active() or state.get("phase") in ("stopped", "stopping"):
                break
            if state.get("phase") == "ready":
                return False
            time.sleep(.5)
        raise RuntimeError("Existing studio did not recover. Check status and logs.")
    worker = prerequisites()
    for name in PORTS:
        check_free(name)
    # Compile before touching any running service. Always stage fresh application code.
    build()
    rotate()
    daemon = None
    try:
        with log_file("supervisor") as log:
            daemon = sp.Popen([sys.executable, "-u", __file__, "_serve", str(int(worker))], cwd=ROOT,
                          stdout=log, stderr=sp.STDOUT, stdin=sp.DEVNULL, start_new_session=True)
        for _ in range(1000):
            if daemon.poll() is not None:
                break
            state = read(STATE)
            if state.get("owner") == daemon.pid and state.get("phase") == "ready":
                return True
            time.sleep(.25)
        raise RuntimeError(f"Startup failed. See {LOG}/supervisor.log")
    except BaseException:
        if daemon and daemon.poll() is None:
            daemon.terminate()
            daemon.wait(timeout=55)
        if OLD.is_dir() and not active():
            LIVE.rename(NEW)
            OLD.rename(LIVE)
        raise


def dashboard():
    state = read(STATE) if active() else {}
    url = state.get("urls", {}).get("backend", origin("backend"))
    tui = ROOT / "tui"
    bundle = tui / "dist/index.js"
    files = [tui / "package.json", *list((tui / "src").rglob("*.ts*"))]
    if not bundle.exists() or any(p.stat().st_mtime > bundle.stat().st_mtime for p in files):
        sp.run(["npm", "run", "build"], cwd=tui, check=True, timeout=90)
    db = dashboard_database(state)
    env = dict(ENV, HAFFLIX_TUI_DB=str(db), BACKEND_URL=url, LOG_DIR=str(LOG),
               HAFFLIX_CONTROL=str(Path(__file__).resolve()), HAFFLIX_PYTHON=sys.executable,
               HAFFLIX_STATE=str(STATE))
    try:
        rc = sp.call(["node", str(bundle), "--db", str(db), "--backend-url", url, "--log-dir", str(LOG),
                      *(sys.argv[2:] if sys.argv[1] == "dashboard" else ())], env=env)
    except KeyboardInterrupt:
        return
    if rc == 42:
        stop()
    elif rc:
        raise RuntimeError("Dashboard closed unexpectedly. Services are independent.")


def main():
    if sys.argv[1:2] == ["_serve"]:
        owner = lock("owner")
        if owner is None:
            raise RuntimeError("Another supervisor owns this checkout")
        Supervisor(sys.argv[2] == "1").run()
        return
    if sys.argv[1:2] == ["dashboard"]:
        dashboard()
        return
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("start", "restart", "stop", "status", "doctor", "rebuild", "tunnel"))
    parser.add_argument("--no-dashboard", action="store_true")
    parser.add_argument("--detach", action="store_true")
    args = parser.parse_args()
    if args.action == "status":
        print(json.dumps(read(STATE) if active() else {"phase": "stopped"}, indent=2))
        return
    if args.action == "doctor":
        worker = prerequisites()
        print(f"Worker available: {worker}. Free space: {shutil.disk_usage(BE).free / 2**30:.1f} GiB")
        for name in PORTS:
            if not active():
                check_free(name)
            print(name, origin(name), "healthy" if active() and probe(name) else "offline")
        print("Logs:", LOG)
        return
    if args.action == "tunnel":
        request("tunnel", 15)
        return
    if args.action == "stop":
        stop()
        return
    handle = lock("operations")
    if handle is None:
        raise RuntimeError("Another startup or rebuild is in progress")
    with handle:
        if args.action == "rebuild":
            if not active():
                raise RuntimeError("Start the studio before deploying")
            build()
            request("deploy", 190)
            print("New public bundle verified")
            return
        if args.action == "restart":
            stop()
        created = start()
    print("Studio running", read(STATE).get("urls"), flush=True)
    if args.detach:
        return
    if not args.no_dashboard and os.getenv("HAFFLIX_NO_DASHBOARD") != "1" and sys.stdin.isatty() and sys.stdout.isatty():
        dashboard()
    elif created:
        instance = read(STATE).get("instance")
        def stop_foreground(*_):
            raise KeyboardInterrupt
        signal.signal(signal.SIGTERM, stop_foreground)
        try:
            while active() and read(STATE).get("instance") == instance:
                time.sleep(1)
        except KeyboardInterrupt:
            if active() and read(STATE).get("instance") == instance:
                stop()


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, sp.SubprocessError, ValueError) as e:
        sys.exit(f"Studio error: {e}")
