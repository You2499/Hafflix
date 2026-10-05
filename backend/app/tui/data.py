"""Read-only polling layer for the terminal dashboard.

Everything here is side-effect free and never touches the pipeline: the
dashboard opens the SQLite database read-only (WAL-safe) and hits the
backend health endpoint only. Pure functions so the smoke test can run
against a throwaway fixture database.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import time
import urllib.parse
import urllib.request
from datetime import UTC, datetime, timezone
from pathlib import Path


def connect_ro(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5.0)
    conn.row_factory = sqlite3.Row
    return conn


_sync_health_cache: dict[str, tuple[float, float, dict]] = {}
_SYNC_HEALTH_TTL_SECONDS = 60.0


def fetch_sync_health(library_root: Path, asset_id: str | None) -> dict | None:
    """A/V timeline sync summary for one asset (admin TUI detail card).

    Sample-exact spread across the published package tree. Results cached
    per asset for 60s keyed by playlist mtimes — refresh ticks must never
    re-walk thousands of segments. Returns None when nothing published yet.
    """
    if not asset_id:
        return None
    try:
        version_dirs = sorted(
            (library_root / "assets" / asset_id / "versions").glob("*/published/package")
        )
        if not version_dirs:
            return None
        package_dir = version_dirs[-1]
        try:
            # Key on playlist mtimes: in-place tail trims don't bump dir
            # mtime, but always rewrite their playlist.
            stamp = max(
                (p.stat().st_mtime for p in package_dir.glob("*/playlist.m3u8")),
                default=0.0,
            )
        except OSError:
            return None
        now = time.monotonic()
        cached = _sync_health_cache.get(asset_id)
        if (
            cached is not None
            and cached[0] == stamp
            and now - cached[1] < _SYNC_HEALTH_TTL_SECONDS
        ):
            return cached[2]
        from app.package.alignment import summarize_package

        summary = summarize_package(package_dir)
        if not summary.get("tracks"):
            return None
        _sync_health_cache[asset_id] = (stamp, now, summary)
        return summary
    except Exception:
        return None


def fetch_jobs(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        """
        SELECT j.id, j.asset_id, j.asset_version_id, j.status, j.current_stage,
               j.progress_percent, j.eta_seconds, j.error_message, j.claimed_by,
               j.created_at, j.updated_at, a.title AS title
        FROM processing_jobs j
        LEFT JOIN assets a ON a.id = j.asset_id
        ORDER BY j.updated_at DESC
        """
    ).fetchall()
    return [dict(row) for row in rows]


def fetch_job_stages(conn: sqlite3.Connection, job_id: str) -> list[dict]:
    rows = conn.execute(
        """
        SELECT stage, status, progress_percent, error_message
        FROM job_stages
        WHERE job_id = ?
        ORDER BY rowid
        """,
        (job_id,),
    ).fetchall()
    return [dict(row) for row in rows]


def fetch_renditions(conn: sqlite3.Connection, asset_version_id: str | None) -> list[dict]:
    if not asset_version_id:
        return []
    rows = conn.execute(
        """
        SELECT codec, width, height, bitrate_bps, average_bitrate_bps,
               hdr_format, dolby_vision_profile, ready
        FROM video_renditions
        WHERE asset_version_id = ?
        ORDER BY codec, height, width
        """,
        (asset_version_id,),
    ).fetchall()
    return [dict(row) for row in rows]


def fetch_recent_logs(conn: sqlite3.Connection, job_id: str, limit: int = 300) -> list[dict]:
    rows = conn.execute(
        """
        SELECT id, stage, level, message, payload_json, created_at
        FROM job_logs
        WHERE job_id = ?
        ORDER BY id DESC
        LIMIT ?
        """,
        (job_id, limit),
    ).fetchall()
    return [dict(row) for row in reversed(rows)]


def fetch_counts(conn: sqlite3.Connection) -> dict:
    counts: dict = {"jobs": {}, "titles": 0, "orphans": 0}
    try:
        for row in conn.execute(
            "SELECT status, COUNT(*) AS n FROM processing_jobs GROUP BY status"
        ).fetchall():
            counts["jobs"][row["status"]] = row["n"]
    except sqlite3.Error:
        pass
    try:
        row = conn.execute("SELECT COUNT(*) AS n FROM assets").fetchone()
        counts["titles"] = row["n"] if row else 0
    except sqlite3.Error:
        pass
    return counts


def latest_metrics(logs: list[dict]) -> dict:
    """Newest telemetry gauges, payload first, progress-line text second.

    Per-iteration progress records never reach job_logs as payloads — only
    the human-readable line does — so the message text is the primary
    source on a live job, not the fallback.
    """
    wanted = ("speed", "speed_float", "fps", "bitrate_kbps", "vmaf", "frame", "cleanup_files", "cleanup_mb")
    for entry in reversed(logs):
        raw = entry.get("payload_json")
        if raw:
            try:
                payload = json.loads(raw)
            except (TypeError, ValueError):
                payload = None
            if isinstance(payload, dict) and any(k in payload for k in wanted):
                return {k: payload[k] for k in wanted if k in payload}
    for entry in reversed(logs):
        parsed = parse_progress_metrics(str(entry.get("message") or ""))
        if parsed:
            return parsed
    return {}


progress_re = re.compile(
    r"\[(?P<idx>\d+)/(?P<total>\d+)\]\s+(?P<codec>[A-Za-z0-9]+)\s+"
    r"(?P<width>\d+)x(?P<height>\d+):\s*(?P<pct>[\d.]+)%"
)
speed_re = re.compile(r"Speed:\s*([\d.]+x)")
fps_re = re.compile(r"\|\s*([\d.]+)\s*fps")
bitrate_re = re.compile(r"([\d,]+)\s*kbps")
frame_re = re.compile(r"Frame\s*#(\d+)")


def parse_progress_metrics(message: str) -> dict:
    """Parse a `[VIDEO] [3/4] HEVC 1920x1036: 0.9% | … Speed: 0.94x |
    23.0 fps | 6,208 kbps Frame #228 …` progress line into gauges."""
    match = progress_re.search(message)
    if not match:
        return {}
    out: dict = {
        "rung_index": int(match.group("idx")),
        "rung_total": int(match.group("total")),
        "codec": match.group("codec").lower(),
        "width": int(match.group("width")),
        "height": int(match.group("height")),
        "progress_percent": float(match.group("pct")),
    }
    speed = speed_re.search(message)
    if speed:
        out["speed"] = speed.group(1)
    fps = fps_re.search(message)
    if fps:
        out["fps"] = float(fps.group(1))
    bitrate = bitrate_re.search(message)
    if bitrate:
        out["bitrate_kbps"] = float(bitrate.group(1).replace(",", ""))
    frame = frame_re.search(message)
    if frame:
        out["frame"] = int(frame.group(1))
    return out


def resolve_engine(
    codec: str | None,
    *,
    dv_profile: object = None,
    tonemap: bool = False,
    use_videotoolbox: bool = False,
) -> str:
    """Mirror app/encode Encoder policy so the box names the real encoder:
    DV is always software libx265, tonemap/AV1 force software, otherwise
    the platform VideoToolbox preference decides."""
    name = (codec or "").lower()
    if dv_profile is not None:
        return "x265 CPU"
    if tonemap:
        return {"h264": "x264 CPU", "hevc": "x265 CPU"}.get(name, f"{name} CPU")
    if name == "h264":
        return "VT HW" if use_videotoolbox else "x264 CPU"
    if name == "hevc":
        return "VT HW" if use_videotoolbox else "x265 CPU"
    if name == "av1":
        return "SVT CPU"
    return "—"


def format_eta(eta_seconds: object) -> str:
    try:
        total = int(float(str(eta_seconds)))
    except (TypeError, ValueError):
        return "--"
    if total <= 0:
        return "--"
    hours, rest = divmod(total, 3600)
    minutes, seconds = divmod(rest, 60)
    if hours:
        return f"{hours}h {minutes:02d}m"
    if minutes:
        return f"{minutes}m {seconds:02d}s"
    return f"{seconds}s"


def _parse_stamp(value: object) -> datetime | None:
    """Parse every timestamp shape this codebase stores, normalized to
    aware UTC: ISO strings (space or T separator, optional Z/offset/micros),
    epoch seconds or milliseconds, and datetime objects. Two screens
    disagreeing on elapsed has always traced back to shape handling here,
    so every reader must come through this one function."""
    if value is None:
        return None
    if isinstance(value, datetime):
        moment = value
    elif isinstance(value, bool):
        return None
    elif isinstance(value, (int, float)):
        number = float(value)
        if number <= 0:
            return None
        if number > 1e12:
            number /= 1000.0
        try:
            moment = datetime.fromtimestamp(number, tz=UTC)
        except (OverflowError, OSError, ValueError):
            return None
    else:
        text = str(value).strip()
        if not text:
            return None
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        try:
            moment = datetime.fromisoformat(text)
        except ValueError:
            try:
                number = float(text)
            except ValueError:
                return None
            return _parse_stamp(number)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment


def format_job_elapsed(job: object, now: datetime | None = None) -> str:
    """Job elapsed with the API's job_elapsed_seconds semantics, verbatim:
    wall clock from creation; terminal states (COMPLETED/FAILED/CANCELLED)
    freeze at the end stamp; never negative, never blank when creation
    parses. The processing modal reads the API value — this is what keeps
    the TUI line identical to it."""
    get = (
        job.get
        if isinstance(job, dict)
        else getattr(job, "get", None) or (lambda key, default=None: getattr(job, key, default))
    )
    elapsed_val = get("elapsed_seconds")
    if elapsed_val is not None:
        total = max(0, int(elapsed_val))
    else:
        start = _parse_stamp(get("created_at"))
        if start is None:
            return "--"
        moment = now or datetime.now(UTC)
        status = get("status")
        if status in ("COMPLETED", "FAILED", "CANCELLED"):
            end = _parse_stamp(get("updated_at"))
            if end is not None:
                moment = end
        total = max(0, int((moment - start).total_seconds()))
    hours, rest = divmod(total, 3600)
    minutes, seconds = divmod(rest, 60)
    if hours:
        return f"{hours}h {minutes:02d}m"
    if minutes:
        return f"{minutes}m {seconds:02d}s"
    return f"{seconds}s"


def format_elapsed(created_at: object) -> str:
    if not created_at:
        return "--"
    try:
        start = datetime.fromisoformat(str(created_at))
        total = int((datetime.now(start.tzinfo) - start).total_seconds())
    except ValueError:
        return "--"
    if total < 0:
        return "--"
    hours, rest = divmod(total, 3600)
    minutes, seconds = divmod(rest, 60)
    if hours:
        return f"{hours}h {minutes:02d}m"
    if minutes:
        return f"{minutes}m {seconds:02d}s"
    return f"{seconds}s"


def format_span(started_at: object, ended_at: object) -> str:
    """Job duration: end defaults to now so running jobs show live elapsed
    and finished jobs show their total. Never blank when either stamp parses."""
    if not started_at and not ended_at:
        return "--"
    try:
        start = datetime.fromisoformat(str(started_at)) if started_at else None
        end = (
            datetime.fromisoformat(str(ended_at))
            if ended_at
            else datetime.now(start.tzinfo if start else None)
        )
    except ValueError:
        return "--"
    if start is None:
        return "--"
    total = int((end - start).total_seconds())
    if total < 0:
        return "--"
    hours, rest = divmod(total, 3600)
    minutes, seconds = divmod(rest, 60)
    if hours:
        return f"{hours}h {minutes:02d}m"
    if minutes:
        return f"{minutes}m {seconds:02d}s"
    return f"{seconds}s"


def check_backend(backend_url: str, timeout_seconds: float = 2.0) -> tuple[bool, int | None]:
    """Backend liveness without dependencies: stdlib HTTP only."""
    url = backend_url.rstrip("/") + "/healthz"
    started = time.monotonic()
    try:
        request = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            ok = 200 <= response.status < 300
    except Exception:
        return False, None
    latency_ms = int((time.monotonic() - started) * 1000)
    return ok, latency_ms


def post_retry(backend_url: str, job_id: str, timeout_seconds: float = 10.0) -> tuple[bool, str]:
    """Queue a failed job for retry from checkpoint. Returns (ok, detail)."""
    url = backend_url.rstrip("/") + f"/api/v3/processing/{urllib.parse.quote(job_id)}/retry"
    request = urllib.request.Request(url, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            body = response.read().decode("utf-8", "replace")[:200]
            return 200 <= response.status < 300, body or "queued"
    except Exception as exc:
        return False, str(exc)[:200]


def detect_public_links(log_dir: Path | None = None, public_port: int = 3001) -> dict:
    """Detect live Cloudflare tunnel URL, tunnel status, and public IPv6 address."""
    info = {
        "cloudflare_url": None,
        "cloudflare_location": "BOM",
        "cloudflare_protocol": "QUIC",
        "cloudflare_status": "OFFLINE",
        "ipv6_url": None,
        "ipv6_address": None,
    }

    if log_dir and log_dir.is_dir():
        cf_log = log_dir / "cloudflare.log"
        if cf_log.is_file():
            try:
                size = cf_log.stat().st_size
                with open(cf_log, "r", errors="ignore") as f:
                    if size > 16384:
                        f.seek(size - 16384)
                    text = f.read()

                urls = re.findall(r"https://[a-zA-Z0-9-]+\.trycloudflare\.com", text)
                if urls:
                    info["cloudflare_url"] = urls[-1]

                locs = re.findall(r"location=([a-zA-Z0-9]+)", text)
                if locs:
                    info["cloudflare_location"] = locs[-1].upper()

                protos = re.findall(r"protocol=([a-zA-Z0-9]+)", text)
                if protos:
                    info["cloudflare_protocol"] = protos[-1].upper()

                if "Registered tunnel connection" in text or "Connection registered" in text:
                    info["cloudflare_status"] = "CONNECTED"
                elif info["cloudflare_url"]:
                    info["cloudflare_status"] = "CONNECTING"
            except Exception:
                pass

    # Detect global IPv6 address from network interfaces
    try:
        res = subprocess.run(
            ["ifconfig", "en0"],
            capture_output=True,
            text=True,
            timeout=0.8,
        )
        m = re.search(r"inet6\s+(2[0-9a-fA-F:]+)\s+prefixlen\s+64\s+autoconf\s+secured", res.stdout)
        if not m:
            m = re.search(r"inet6\s+(2[0-9a-fA-F:]+)\s+prefixlen", res.stdout)
        if m:
            ipv6 = m.group(1)
            info["ipv6_address"] = ipv6
            info["ipv6_url"] = f"http://[{ipv6}]:{public_port}"
    except Exception:
        pass

    return info


def fetch_playback_telemetry(conn: sqlite3.Connection, limit: int = 30) -> list[dict]:
    """Fetch recent client playback telemetry events."""
    try:
        rows = conn.execute(
            """
            SELECT t.id, t.asset_id, t.session_id, t.event, t.position_seconds,
                   t.created_at, t.payload_json, a.title AS title
            FROM playback_telemetry t
            LEFT JOIN assets a ON a.id = t.asset_id
            ORDER BY t.created_at DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        return [dict(row) for row in reversed(rows)]
    except sqlite3.Error:
        return []


_UVICORN_PATTERN = re.compile(
    r"INFO:\s+(\S+)\s+-\s+\"([A-Z]+)\s+([^\s\"]+)\s+([^\"]+)\"\s+(\d+)\s*(.*)"
)


def tail_network_and_stream_logs(
    log_dir: Path, offsets: dict[str, int], max_lines: int = 80
) -> tuple[list[dict], dict[str, int]]:
    """Read newly appended lines from backend.log and cloudflare.log without re-reading."""
    entries: list[dict] = []
    new_offsets = dict(offsets)

    # 1. Read backend.log (HLS streams, segments, manifests, API)
    backend_log = log_dir / "backend.log"
    if backend_log.is_file():
        try:
            curr_size = backend_log.stat().st_size
            last_pos = offsets.get("backend.log", max(0, curr_size - 30000))
            if curr_size < last_pos:
                last_pos = 0

            with open(backend_log, "r", errors="ignore") as f:
                f.seek(last_pos)
                lines = f.readlines()
                new_offsets["backend.log"] = f.tell()

            for line in lines[-max_lines:]:
                m = _UVICORN_PATTERN.search(line)
                if not m:
                    continue
                ip_raw, method, path, proto, status_str, status_msg = m.groups()
                if path.startswith("/healthz"):
                    continue

                status = int(status_str)
                ip = ip_raw.rsplit(":", 1)[0].strip("[]")

                if "/media/" in path:
                    if path.endswith(".m3u8"):
                        source = "HLS MANIFEST"
                    elif "/thumbnails/" in path or path.endswith((".webp", ".jpg", ".png")):
                        source = "HLS THUMB"
                    elif "/audio/" in path:
                        source = "HLS AUDIO"
                    elif path.endswith(".vtt"):
                        source = "SUBTITLE"
                    else:
                        source = "HLS VIDEO"
                elif path.startswith("/api/"):
                    source = "API"
                else:
                    source = "HTTP"

                clean_path = path
                if len(clean_path) > 75:
                    parts = clean_path.split("/")
                    if len(parts) > 4:
                        clean_path = f"/{parts[1]}/…/{parts[-2]}/{parts[-1]}"

                clock = time.strftime("%H:%M:%S")
                entries.append({
                    "timestamp": clock,
                    "source": source,
                    "level": "INFO" if status < 400 else "ERROR",
                    "method": method,
                    "path": clean_path,
                    "ip": ip,
                    "status": status,
                    "status_msg": status_msg.strip(),
                    "raw": f"[{source:12}] {status} {method:4} {clean_path} ({ip})",
                })
        except Exception:
            pass

    # 2. Read cloudflare.log (tunnel connection health, edge events)
    cf_log = log_dir / "cloudflare.log"
    if cf_log.is_file():
        try:
            curr_size = cf_log.stat().st_size
            last_pos = offsets.get("cloudflare.log", max(0, curr_size - 15000))
            if curr_size < last_pos:
                last_pos = 0

            with open(cf_log, "r", errors="ignore") as f:
                f.seek(last_pos)
                cf_lines = f.readlines()
                new_offsets["cloudflare.log"] = f.tell()

            for line in cf_lines:
                line_str = line.strip()
                if not line_str:
                    continue
                if any(k in line_str for k in ("Registered tunnel connection", "Connection registered", "Your quick Tunnel", "tunnel connection curve")):
                    clock = time.strftime("%H:%M:%S")
                    msg = line_str
                    if "INF" in msg:
                        msg = msg.split("INF", 1)[-1].strip()
                    entries.append({
                        "timestamp": clock,
                        "source": "CLOUDFLARE",
                        "level": "SUCCESS",
                        "message": msg,
                        "raw": f"[CLOUDFLARE  ] 🟢 {msg}",
                    })
                elif "ERR" in line_str or "error" in line_str.lower():
                    clock = time.strftime("%H:%M:%S")
                    entries.append({
                        "timestamp": clock,
                        "source": "CLOUDFLARE",
                        "level": "ERROR",
                        "message": line_str,
                        "raw": f"[CLOUDFLARE  ] 🔴 {line_str}",
                    })
        except Exception:
            pass

    return entries, new_offsets

