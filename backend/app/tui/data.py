"""Read-only polling layer for the terminal dashboard.

Everything here is side-effect free and never touches the pipeline: the
dashboard opens the SQLite database read-only (WAL-safe) and hits the
backend health endpoint only. Pure functions so the smoke test can run
against a throwaway fixture database.
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path


def connect_ro(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5.0)
    conn.row_factory = sqlite3.Row
    return conn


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
    wanted = ("speed", "speed_float", "fps", "bitrate_kbps", "vmaf", "frame")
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
