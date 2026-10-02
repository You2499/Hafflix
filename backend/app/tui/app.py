"""Hafflix Ops — Redesigned Fullscreen Terminal Command Center.

Dual-pane live streaming console (Transcode logs + Cloudflare/HLS network logs),
prominent public access link banner, active transcode telemetry card,
and interactive controls.
"""

from __future__ import annotations

import argparse
import os
import platform
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from typing import ClassVar

from rich.text import Text
from textual import on
from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical, VerticalScroll
from textual.widgets import DataTable, Footer, RichLog, Static

from app.tui import data as ops

DEFAULT_DB = Path(__file__).resolve().parent.parent.parent / "cinema" / "cinema.db"
DEFAULT_BACKEND_URL = "http://127.0.0.1:8000"
POLL_SECONDS = 1.5
LOG_TAIL = 200
BAR_WIDTH = 38
TITLE_WIDTH = 45


def short_id(value: object) -> str:
    return str(value or "")[:8]


def trunc(text: str, width: int) -> str:
    return text[: width - 1] + "…" if len(text) > width else text


def progress_bar(fraction: float, width: int = BAR_WIDTH) -> Text:
    clamped = max(0.0, min(1.0, fraction))
    filled = round(clamped * width)
    bar = Text()
    bar.append("█" * filled, style="bold #E50914")
    bar.append("░" * (width - filled), style="#2A2A2A")
    bar.append(f"  {clamped * 100:.1f}%", style="bold white")
    return bar


STATUS_STYLE = {
    "RUNNING": "bold #33D17A",
    "QUEUED": "#888888",
    "COMPLETED": "#33D17A",
    "FAILED": "bold #FF5C5C",
    "CANCELLED": "#FF5C5C",
}

LEVEL_STYLE = {
    "ERROR": "bold #FF5C5C",
    "WARN": "bold #F59E0B",
    "SUCCESS": "bold #33D17A",
    "INFO": "#A8A8A8",
    "DEBUG": "#555555",
}

SOURCE_STYLE = {
    "CLOUDFLARE": "bold #00D1FF",
    "HLS VIDEO": "bold #33D17A",
    "HLS AUDIO": "bold #A78BFA",
    "HLS MANIFEST": "bold #F59E0B",
    "HLS THUMB": "#60A5FA",
    "SUBTITLE": "#F472B6",
    "PLAYBACK": "bold #10B981",
    "API": "#94A3B8",
    "HTTP": "#64748B",
}


class HafflixTop(App):
    """Fullscreen ops command center with dual-pane real-time logs."""

    CSS = """
    Screen {
        background: #0A0A0A;
        color: #FFFFFF;
    }
    DataTable, RichLog, VerticalScroll {
        scrollbar-size: 0 0;
    }
    #topbar {
        height: 5;
        background: #111111;
        border-bottom: solid #262626;
        padding: 0 1;
    }
    #middle-section {
        height: 14;
        border-bottom: solid #262626;
    }
    #jobs-box {
        width: 54%;
        border-right: solid #262626;
        padding: 0 1;
    }
    #active-card {
        width: 46%;
        padding: 0 1;
    }
    .panel-header {
        height: 1;
        color: #888888;
        text-style: bold;
        padding-top: 0;
        margin-bottom: 0;
    }
    #jobs-table {
        height: 11;
        background: #0A0A0A;
    }
    #empty {
        display: none;
        height: 1fr;
        align: center middle;
    }
    #empty.open {
        display: block;
    }
    #empty-title {
        text-align: center;
        color: white;
        text-style: bold;
    }
    #empty-sub {
        text-align: center;
        color: #888888;
    }
    #card-title-row {
        height: 1;
    }
    #card-progress-row {
        height: 1;
    }
    #card-metrics-row {
        height: 2;
    }
    #card-rung-row {
        height: 1;
    }
    #stages-scroll {
        height: 5;
    }
    #logs-section {
        height: 1fr;
    }
    #worker-pane {
        width: 50%;
        border-right: solid #262626;
        padding: 0 1;
    }
    #network-pane {
        width: 50%;
        padding: 0 1;
    }
    .log-title-bar {
        height: 1;
        background: #141414;
        color: #A8A8A8;
        text-style: bold;
        padding: 0 1;
    }
    #worker-logs, #network-logs {
        height: 1fr;
        background: #0A0A0A;
    }
    #confirm {
        display: none;
        height: 1fr;
        align: center middle;
    }
    #confirm.open {
        display: block;
    }
    .confirm-box {
        width: 62;
        height: auto;
        border: solid #E50914;
        background: #161616;
        padding: 1 2;
    }
    #confirm-title {
        color: white;
        text-style: bold;
    }
    #confirm-sub {
        color: #A8A8A8;
    }
    #confirm-keys {
        color: white;
        margin-top: 1;
    }
    """

    BINDINGS: ClassVar[list[Binding]] = [
        Binding("q", "quit_detach", "Detach"),
        Binding("c", "copy_link", "Copy Link"),
        Binding("p", "toggle_pause", "Pause Logs"),
        Binding("g", "jump_latest", "Latest"),
        Binding("tab", "switch_focus", "Switch Pane"),
        Binding("r", "retry_job", "Retry"),
        Binding("s", "shutdown", "Stop all"),
        Binding("j", "cursor_down", "Down"),
        Binding("k", "cursor_up", "Up"),
        Binding("ctrl+c", "force_quit", "Quit"),
        Binding("y", "confirm_yes", "Confirm stop", show=False),
        Binding("n", "confirm_no", "Keep watching", show=False),
        Binding("escape", "confirm_no", "Keep watching", show=False),
    ]

    def __init__(
        self,
        db_path: Path,
        backend_url: str,
        log_dir: Path | None = None,
        poll_seconds: float = POLL_SECONDS,
    ) -> None:
        super().__init__()
        self.db_path = db_path
        self.backend_url = backend_url
        self.log_dir = log_dir or db_path.parent / "logs"
        self.poll_seconds = poll_seconds

        self.selected_id: str | None = None
        self.logs_paused = False
        self.last_worker_log_id: int | None = None
        self.last_telemetry_id: str | None = None
        self.file_offsets: dict[str, int] = {}
        self.stage_signature: tuple | None = None

        self.api_ok = False
        self.api_latency: int | None = None
        self.known_ids: set[str] = set()
        self.confirm_open = False
        self.use_videotoolbox = platform.system() == "Darwin"
        self.eta_samples: list[tuple[float, float]] = []
        self.public_info: dict = {
            "cloudflare_url": None,
            "cloudflare_location": "BOM",
            "cloudflare_protocol": "QUIC",
            "cloudflare_status": "SEARCHING",
            "ipv6_url": None,
            "ipv6_address": None,
        }

    def compose(self) -> ComposeResult:
        yield Static("", id="topbar")

        with Horizontal(id="middle-section"):
            with Vertical(id="jobs-box"):
                yield Static("JOBS & TRANSCODE QUEUE", classes="panel-header")
                yield DataTable(id="jobs-table", cursor_type="row")
                with Vertical(id="empty"):
                    yield Static("No jobs in pipeline", id="empty-title")
                    yield Static("Ingest media in /admin to start processing.", id="empty-sub")
            with Vertical(id="active-card"):
                yield Static("ACTIVE JOB TELEMETRY", classes="panel-header")
                yield Static("", id="card-title-row")
                yield Static("", id="card-progress-row")
                yield Static("", id="card-metrics-row")
                yield Static("", id="card-rung-row")
                with VerticalScroll(id="stages-scroll"):
                    yield Static("", id="card-stages")

        with Horizontal(id="logs-section"):
            with Vertical(id="worker-pane"):
                yield Static(
                    "⚙ ENCODING PIPELINE (FFmpeg / Worker)  [Live]",
                    id="worker-title",
                    classes="log-title-bar",
                )
                yield RichLog(id="worker-logs", highlight=False, markup=False, max_lines=2500)
            with Vertical(id="network-pane"):
                yield Static(
                    "🌐 NETWORK, CLOUDFLARE & HLS TRAFFIC  [Live Stream]",
                    id="network-title",
                    classes="log-title-bar",
                )
                yield RichLog(id="network-logs", highlight=False, markup=False, max_lines=2500)

        with Vertical(id="confirm"), Vertical(classes="confirm-box"):
            yield Static("Stop all Hafflix services and quit?", id="confirm-title")
            yield Static(
                "Backend, worker, and frontend servers will be stopped. "
                "Any in-progress transcode will checkpoint.",
                id="confirm-sub",
            )
            yield Static("[y] Stop everything    [n] Keep watching", id="confirm-keys")

        yield Footer()

    async def on_mount(self) -> None:
        table = self.query_one("#jobs-table", DataTable)
        table.add_column("TITLE", key="title")
        table.add_column("STAGE", key="stage")
        table.add_column("PROG", key="prog")
        table.add_column("SPEED", key="speed")
        table.add_column("FPS", key="fps")
        table.add_column("ETA", key="eta")
        table.add_column("STATUS", key="status")
        table.focus()

        # Seed initial log offsets from existing files so we don't dump 20MB of history on startup
        if self.log_dir.is_dir():
            b_log = self.log_dir / "backend.log"
            if b_log.is_file():
                self.file_offsets["backend.log"] = max(0, b_log.stat().st_size - 15000)
            cf_log = self.log_dir / "cloudflare.log"
            if cf_log.is_file():
                self.file_offsets["cloudflare.log"] = max(0, cf_log.stat().st_size - 10000)

        self.set_interval(self.poll_seconds, self.refresh_data)
        self.refresh_data()

    def action_quit_detach(self) -> None:
        if self.confirm_open:
            self.hide_confirm()
            return
        self.exit(0)

    def action_force_quit(self) -> None:
        self.exit(return_code=130)

    def action_shutdown(self) -> None:
        if not self.confirm_open:
            self.confirm_open = True
            self.query_one("#confirm").add_class("open")

    def hide_confirm(self) -> None:
        self.confirm_open = False
        self.query_one("#confirm").remove_class("open")

    def action_confirm_yes(self) -> None:
        if self.confirm_open:
            self.exit(return_code=42)

    def action_confirm_no(self) -> None:
        if self.confirm_open:
            self.hide_confirm()

    def action_copy_link(self) -> None:
        url = self.public_info.get("cloudflare_url")
        if url:
            try:
                proc = subprocess.Popen(["pbcopy"], stdin=subprocess.PIPE)
                proc.communicate(url.encode("utf-8"))
                self.notify(f"Copied to clipboard:\n{url}", title="Link Copied", severity="information")
            except Exception:
                self.notify(f"Link: {url}", title="Public URL", severity="information")
        else:
            self.notify("No active Cloudflare link found yet", severity="warning")

    def action_toggle_pause(self) -> None:
        self.logs_paused = not self.logs_paused
        w_log = self.query_one("#worker-logs", RichLog)
        n_log = self.query_one("#network-logs", RichLog)
        w_log.auto_scroll = not self.logs_paused
        n_log.auto_scroll = not self.logs_paused

        w_title = self.query_one("#worker-title", Static)
        n_title = self.query_one("#network-title", Static)
        if self.logs_paused:
            w_title.update("⚙ ENCODING PIPELINE (FFmpeg / Worker)  [PAUSED — press 'p' to resume]")
            n_title.update("🌐 NETWORK, CLOUDFLARE & HLS TRAFFIC  [PAUSED — press 'p' to resume]")
            self.notify("Logs paused — press 'p' to resume or 'g' for latest")
        else:
            w_title.update("⚙ ENCODING PIPELINE (FFmpeg / Worker)  [Live]")
            n_title.update("🌐 NETWORK, CLOUDFLARE & HLS TRAFFIC  [Live Stream]")
            self.notify("Logs live")

    def action_jump_latest(self) -> None:
        if self.logs_paused:
            self.action_toggle_pause()
        self.query_one("#worker-logs", RichLog).scroll_end(animate=False)
        self.query_one("#network-logs", RichLog).scroll_end(animate=False)

    def action_switch_focus(self) -> None:
        table = self.query_one("#jobs-table", DataTable)
        w_log = self.query_one("#worker-logs", RichLog)
        n_log = self.query_one("#network-logs", RichLog)
        if table.has_focus:
            w_log.focus()
        elif w_log.has_focus:
            n_log.focus()
        else:
            table.focus()

    def action_cursor_down(self) -> None:
        self.query_one("#jobs-table", DataTable).action_cursor_down()

    def action_cursor_up(self) -> None:
        self.query_one("#jobs-table", DataTable).action_cursor_up()

    def action_retry_job(self) -> None:
        if self.confirm_open:
            return
        job_id = self.selected_id
        if not job_id:
            self.notify("No job selected", severity="warning")
            return
        try:
            with ops.connect_ro(self.db_path) as conn:
                row = conn.execute(
                    "SELECT status FROM processing_jobs WHERE id = ?", (job_id,)
                ).fetchone()
            status = row["status"] if row else None
        except sqlite3.Error:
            status = None
        if status not in ("FAILED", "CANCELLED"):
            self.notify("Selected job is not failed — nothing to retry", severity="warning")
            return
        ok, detail = ops.post_retry(self.backend_url, job_id)
        if ok:
            self.notify(f"Retry queued for {short_id(job_id)}")
        else:
            self.notify(f"Retry failed: {detail}", severity="error")
        self.refresh_data()

    @on(DataTable.RowHighlighted, "#jobs-table")
    def job_highlighted(self, event: DataTable.RowHighlighted) -> None:
        job_id = str(event.row_key.value) if event.row_key is not None else None
        if job_id and job_id != self.selected_id:
            self.selected_id = job_id
            self.last_worker_log_id = None
            self.stage_signature = None
            self.eta_samples = []
            self.render_detail()

    def snapshot(self) -> dict | None:
        try:
            with ops.connect_ro(self.db_path) as conn:
                jobs = ops.fetch_jobs(conn)
                counts = ops.fetch_counts(conn)
                telemetry = ops.fetch_playback_telemetry(conn, limit=25)
        except (sqlite3.Error, OSError):
            return None

        self.api_ok, self.api_latency = ops.check_backend(self.backend_url)
        self.public_info = ops.detect_public_links(self.log_dir)

        net_logs, self.file_offsets = ops.tail_network_and_stream_logs(
            self.log_dir, self.file_offsets, max_lines=60
        )

        return {
            "jobs": jobs,
            "counts": counts,
            "telemetry": telemetry,
            "network_logs": net_logs,
        }

    def refresh_data(self) -> None:
        snap = self.snapshot()
        if snap is None:
            self.query_one("#topbar", Static).update(
                Text("HAFFLIX OPS  ·  Database temporarily unavailable", style="bold #FF5C5C")
            )
            return

        self.render_header(snap)
        self.render_jobs(snap["jobs"])
        self.render_detail()
        self.render_network_logs(snap)

    def render_header(self, snap: dict) -> None:
        jobs: list[dict] = snap["jobs"]
        counts: dict = snap["counts"]
        active = next((j for j in jobs if j.get("status") == "RUNNING"), None)
        running = sum(1 for j in jobs if j.get("status") == "RUNNING")

        api_color = "#33D17A" if self.api_ok else "#FF4D4D"
        api_latency_str = f"{self.api_latency}ms" if self.api_latency is not None else "DOWN"
        worker_color = "#33D17A" if running else "#888888"
        worker_text = f"WORKER {running} active" if running else "WORKER idle"
        titles = counts.get("titles", 0)
        clock = time.strftime("%H:%M:%S")

        # Line 1: Main Status Ribbon
        line1 = Text()
        line1.append("HAFFLIX OPS COMMAND CENTER", style="bold #E50914")
        line1.append("   ")
        line1.append(f"● API {api_latency_str}", style=f"bold {api_color}")
        line1.append("   ")
        line1.append(f"● {worker_text}", style=f"bold {worker_color}")
        line1.append("   ")
        line1.append(f"{titles} titles", style="#A8A8A8")
        line1.append("   ")
        cf_status = self.public_info.get("cloudflare_status", "OFFLINE")
        cf_color = "#33D17A" if cf_status == "CONNECTED" else "#F59E0B" if cf_status == "CONNECTING" else "#888888"
        line1.append(f"● TUNNEL {cf_status}", style=f"bold {cf_color}")
        line1.append("   ")
        line1.append(clock, style="#666666")

        # Line 2: Prominent Cloudflare Link Banner
        line2 = Text()
        cf_url = self.public_info.get("cloudflare_url")
        if cf_url:
            line2.append("🌐 PUBLIC CLOUDFLARE LINK: ", style="bold #A8A8A8")
            line2.append(f" {cf_url} ", style="bold #00D1FF on #002233")
            line2.append("  [Press 'c' to copy]", style="bold #F59E0B")
        else:
            line2.append("🌐 PUBLIC CLOUDFLARE LINK: ", style="bold #A8A8A8")
            line2.append("Starting tunnel / awaiting connection...", style="#888888")

        # Line 3: Direct IPv6 & Ports
        line3 = Text()
        ipv6_url = self.public_info.get("ipv6_url")
        if ipv6_url:
            line3.append("🔗 DIRECT IPv6: ", style="bold #A8A8A8")
            line3.append(ipv6_url, style="#33D17A")
            line3.append("  ·  ", style="#444444")
        edge_loc = self.public_info.get("cloudflare_location", "BOM")
        edge_proto = self.public_info.get("cloudflare_protocol", "QUIC")
        line3.append(f"EDGE: {edge_loc} ({edge_proto})", style="#00D1FF")
        line3.append("  ·  ", style="#444444")
        line3.append("PORTS: Dev :3000 | Prod :3001 | API :8000 | Admin :3000/admin", style="#777777")

        self.query_one("#topbar", Static).update(Text.assemble(line1, "\n", line2, "\n", line3))

    def render_jobs(self, jobs: list[dict]) -> None:
        table = self.query_one("#jobs-table", DataTable)
        empty = self.query_one("#empty", Vertical)
        seen = {str(j.get("id")) for j in jobs}

        if not jobs:
            table.display = False
            empty.add_class("open")
            self.selected_id = None
            self.known_ids = set()
            return

        empty.remove_class("open")
        table.display = True

        # Extract live speed & fps from latest job logs for the table
        log_metrics: dict[str, dict] = {}
        try:
            with ops.connect_ro(self.db_path) as conn:
                for job in jobs:
                    jid = str(job.get("id"))
                    recent = ops.fetch_recent_logs(conn, jid, 30)
                    log_metrics[jid] = ops.latest_metrics(recent)
        except Exception:
            pass

        if self.known_ids != seen or table.row_count != len(jobs):
            table.clear()
            for job in jobs:
                jid = str(job.get("id"))
                m = log_metrics.get(jid, {})
                sp = m.get("speed") or (f"{m['speed_float']:.2f}x" if m.get("speed_float") else "—")
                fps = f"{m['fps']:.0f}" if m.get("fps") else "—"
                table.add_row(
                    trunc(str(job.get("title") or short_id(jid)), TITLE_WIDTH),
                    str(job.get("current_stage") or "--"),
                    f"{float(job.get('progress_percent') or 0):.0f}%",
                    str(sp),
                    str(fps),
                    ops.format_eta(job.get("eta_seconds")),
                    str(job.get("status") or "?"),
                    key=jid,
                )
            self.known_ids = seen
        else:
            for job in jobs:
                key = str(job.get("id"))
                m = log_metrics.get(key, {})
                sp = m.get("speed") or (f"{m['speed_float']:.2f}x" if m.get("speed_float") else "—")
                fps = f"{m['fps']:.0f}" if m.get("fps") else "—"
                table.update_cell(
                    key, "title", trunc(str(job.get("title") or short_id(key)), TITLE_WIDTH)
                )
                table.update_cell(key, "stage", str(job.get("current_stage") or "--"))
                table.update_cell(
                    key, "prog", f"{float(job.get('progress_percent') or 0):.0f}%"
                )
                table.update_cell(key, "speed", str(sp))
                table.update_cell(key, "fps", str(fps))
                table.update_cell(key, "eta", ops.format_eta(job.get("eta_seconds")))
                table.update_cell(key, "status", str(job.get("status") or "?"))

        if self.selected_id not in seen:
            self.selected_id = str(jobs[0]["id"]) if jobs else None
        if self.selected_id and table.row_count:
            try:
                index = next(
                    i for i, j in enumerate(jobs) if str(j.get("id")) == self.selected_id
                )
                table.move_cursor(row=index, animate=False)
            except StopIteration:
                pass

    def current_job(self) -> dict | None:
        if not self.selected_id:
            return None
        try:
            with ops.connect_ro(self.db_path) as conn:
                row = conn.execute(
                    """
                    SELECT j.*, a.title AS title
                    FROM processing_jobs j
                    LEFT JOIN assets a ON a.id = j.asset_id
                    WHERE j.id = ?
                    """,
                    (self.selected_id,),
                ).fetchone()
                return dict(row) if row else None
        except (sqlite3.Error, OSError):
            return None

    def active_rung(self, logs: list[dict]) -> dict:
        for entry in reversed(logs[-30:]):
            parsed = ops.parse_progress_metrics(str(entry.get("message") or ""))
            if parsed.get("codec"):
                return parsed
        return {}

    def resolve_eta(self, job: dict) -> str:
        try:
            worker_eta = float(str(job.get("eta_seconds") or 0))
        except (TypeError, ValueError):
            worker_eta = 0
        if worker_eta > 0:
            return ops.format_eta(worker_eta)
        if job.get("status") != "RUNNING":
            return "--"
        try:
            pct = float(job.get("progress_percent") or 0)
        except (TypeError, ValueError):
            return "--"
        now = time.monotonic()
        self.eta_samples.append((now, pct))
        self.eta_samples = [(t, p) for t, p in self.eta_samples if now - t <= 120]
        if len(self.eta_samples) >= 2:
            (t0, p0), (t1, p1) = self.eta_samples[0], self.eta_samples[-1]
            if t1 - t0 >= 10 and p1 - p0 >= 0.2 and p1 < 100:
                estimate = ops.format_eta((100.0 - p1) / ((p1 - p0) / (t1 - t0)))
                return f"~{estimate}" if estimate != "--" else "--"
        return "--"

    def resolve_engine(self, job: dict, logs: list[dict], renditions: list[dict]) -> str:
        rung = self.active_rung(logs)
        if not rung:
            return "--"
        dv_profile = None
        for row in renditions:
            try:
                same = (
                    str(row.get("codec")).lower() == rung["codec"]
                    and int(row.get("width") or 0) == rung["width"]
                    and int(row.get("height") or 0) == rung["height"]
                )
            except (TypeError, ValueError):
                same = False
            if same:
                dv_profile = row.get("dolby_vision_profile")
                break
        hdr_source = any(
            str(r.get("hdr_format") or "").upper() in ("HDR10", "HLG", "DOLBY_VISION")
            for r in renditions
        )
        tonemap = rung["codec"] == "h264" and hdr_source
        return ops.resolve_engine(
            rung["codec"],
            dv_profile=dv_profile,
            tonemap=tonemap,
            use_videotoolbox=self.use_videotoolbox,
        )

    def rung_line(self, logs: list[dict], renditions: list[dict]) -> Text:
        rung = self.active_rung(logs)
        if not rung:
            return Text("—", style="#666666")
        bitrate = "--"
        extra = ""
        for row in renditions:
            try:
                same = (
                    str(row.get("codec")).lower() == rung["codec"]
                    and int(row.get("width") or 0) == rung["width"]
                    and int(row.get("height") or 0) == rung["height"]
                )
            except (TypeError, ValueError):
                same = False
            if same:
                raw = row.get("average_bitrate_bps") or row.get("bitrate_bps")
                try:
                    bitrate = f"{float(raw) / 1_000_000:.1f}M" if raw else "--"
                except (TypeError, ValueError):
                    bitrate = "--"
                if row.get("dolby_vision_profile"):
                    extra = f" · DV{row.get('dolby_vision_profile')}"
                elif row.get("hdr_format"):
                    extra = f" · {row.get('hdr_format')}"
                break
        line = Text()
        line.append(f"{str(rung['codec']).upper()} {rung['width']}x{rung['height']}", style="bold white")
        line.append(f" · {bitrate}{extra}", style="#888888")
        return line

    def render_detail(self) -> None:
        job = self.current_job()
        title_row = self.query_one("#card-title-row", Static)
        prog_row = self.query_one("#card-progress-row", Static)
        metrics_row = self.query_one("#card-metrics-row", Static)
        rung_row = self.query_one("#card-rung-row", Static)
        stages_view = self.query_one("#card-stages", Static)

        if job is None:
            title_row.update(Text("No active job", style="#666666"))
            prog_row.update(progress_bar(0.0))
            metrics_row.update(Text("--", style="#666666"))
            rung_row.update(Text("—", style="#666666"))
            stages_view.update(Text(""))
            return

        header = Text()
        header.append(trunc(str(job.get("title") or short_id(job.get("id"))), TITLE_WIDTH), style="bold white")
        header.append("   ")
        header.append(str(job.get("status") or "?"), style=STATUS_STYLE.get(str(job.get("status")), "white"))
        header.append("   ")
        header.append(f"ID: {short_id(job.get('id'))} · {job.get('current_stage') or '--'!s}", style="#777777")
        title_row.update(header)

        prog_row.update(progress_bar(float(job.get("progress_percent") or 0) / 100.0))

        try:
            with ops.connect_ro(self.db_path) as conn:
                stages = ops.fetch_job_stages(conn, str(job.get("id")))
                renditions = ops.fetch_renditions(conn, job.get("asset_version_id"))
                logs = ops.fetch_recent_logs(conn, str(job.get("id")), LOG_TAIL)
                metrics = ops.latest_metrics(logs)
        except (sqlite3.Error, OSError):
            stages, renditions, logs, metrics = [], [], [], {}

        speed_text = "--"
        if isinstance(metrics.get("speed"), str) and metrics["speed"]:
            speed_text = str(metrics["speed"])
        elif isinstance(metrics.get("speed_float"), (int, float)):
            speed_text = f"{metrics['speed_float']:.2f}x"
        if isinstance(metrics.get("fps"), (int, float)):
            speed_text += f" · {metrics['fps']:.0f}fps"

        m_line1 = Text()
        m_line1.append("SPEED ", style="#777777")
        m_line1.append(f"{speed_text:<18}", style="bold white")
        m_line1.append("ETA ", style="#777777")
        m_line1.append(f"{self.resolve_eta(job):<12}", style="bold #33D17A")
        m_line1.append("ENGINE ", style="#777777")
        m_line1.append(self.resolve_engine(job, logs, renditions), style="bold white")

        m_line2 = Text()
        m_line2.append("ELAPSED ", style="#777777")
        m_line2.append(f"{ops.format_job_elapsed(job):<16}", style="white")
        # A/V sync health for this job's asset (cached 60s in data layer).
        try:
            library_root = self.db_path.parent / "library"
            sync = ops.fetch_sync_health(library_root, job.get("asset_id"))
        except Exception:
            sync = None
        if sync is not None:
            spread = float(sync.get("spread_seconds") or 0.0)
            tracks = sync.get("tracks") or []
            color = "#33D17A" if sync.get("passed") else "#FF5C5C"
            m_line2.append(
                f"SYNC ±{spread:.2f}s·{len(tracks)}trk",
                style=color,
            )
        if metrics.get("frame"):
            m_line2.append(f"FRAME #{metrics['frame']:,}", style="#888888")
        if isinstance(metrics.get("cleanup_mb"), (int, float)):
            files = metrics.get("cleanup_files")
            detail = f"{files} files, " if isinstance(files, int) else ""
            m_line2.append(f"RECLAIMED {detail}{metrics['cleanup_mb']:.1f}MB", style="#33D17A")

        metrics_row.update(Text.assemble(m_line1, "\n", m_line2))
        rung_row.update(self.rung_line(logs, renditions))

        # Compact Stages Flow
        signature = tuple(
            (
                s.get("stage"),
                s.get("status"),
                round(float(s.get("progress_percent") or 0)),
            )
            for s in stages
        )
        if signature != self.stage_signature:
            self.stage_signature = signature
            body = Text()
            for i, stage in enumerate(stages):
                status = str(stage.get("status"))
                dot = "●" if status == "COMPLETED" else "◐" if status == "RUNNING" else "○"
                color = "#33D17A" if status == "COMPLETED" else "bold white" if status == "RUNNING" else "#555555"
                body.append(f"{dot} ", style=color)
                body.append(f"{stage.get('stage')} ", style="white" if status == "RUNNING" else "#888888")
                if status == "RUNNING":
                    body.append(f"{float(stage.get('progress_percent') or 0):.0f}% ", style="bold #33D17A")
                if (i + 1) % 4 == 0 and i < len(stages) - 1:
                    body.append("\n")
                elif i < len(stages) - 1:
                    body.append(" ")
            stages_view.update(body)

        # Worker Transcoding Logs Pane
        w_log_widget = self.query_one("#worker-logs", RichLog)
        if self.last_worker_log_id is None:
            w_log_widget.clear()
            for entry in logs[-60:]:
                w_log_widget.write(self.format_worker_log(entry))
            ids = [r["id"] for r in logs if r.get("id") is not None]
            self.last_worker_log_id = max(ids) if ids else -1
        elif not self.logs_paused:
            fresh = [r for r in logs if r.get("id") is not None and r["id"] > self.last_worker_log_id]
            for entry in fresh:
                w_log_widget.write(self.format_worker_log(entry))
            if fresh:
                self.last_worker_log_id = max(r["id"] for r in fresh)

    @staticmethod
    def format_worker_log(entry: dict) -> Text:
        line = Text()
        level = str(entry.get("level") or "INFO")
        stage = str(entry.get("stage") or "")
        line.append(f"[{stage:10}] ", style="#666666")
        line.append(f"{level:5} ", style=LEVEL_STYLE.get(level, "#A8A8A8"))
        line.append(str(entry.get("message") or ""), style="white")
        return line

    def render_network_logs(self, snap: dict) -> None:
        """Render live streaming logs: Cloudflare tunnel, HLS video requests, and playback telemetry."""
        n_log_widget = self.query_one("#network-logs", RichLog)
        net_entries: list[dict] = snap.get("network_logs", [])
        telemetry: list[dict] = snap.get("telemetry", [])

        # Process telemetry events
        if telemetry:
            newest_tel_id = str(telemetry[-1].get("id"))
            if self.last_telemetry_id != newest_tel_id:
                for t in telemetry[-10:]:
                    tid = str(t.get("id"))
                    if self.last_telemetry_id is None or tid > self.last_telemetry_id:
                        event = str(t.get("event") or "").upper()
                        pos = float(t.get("position_seconds") or 0)
                        title = t.get("title") or "Movie"
                        sess = short_id(t.get("session_id"))
                        mins, secs = divmod(int(pos), 60)
                        pos_str = f"{mins:02d}:{secs:02d}"

                        icon = "▶" if event == "PLAY" else "⏸" if event == "PAUSE" else "⏩" if "SEEK" in event else "⏳"
                        t_line = Text()
                        t_line.append(f"[{time.strftime('%H:%M:%S')}] ", style="#555555")
                        t_line.append("[PLAYBACK    ] ", style=SOURCE_STYLE["PLAYBACK"])
                        t_line.append(f"{icon} {event:6} ", style="bold #10B981")
                        t_line.append(f"{title} @ {pos_str} ", style="bold white")
                        t_line.append(f"(session: {sess})", style="#666666")
                        if not self.logs_paused:
                            n_log_widget.write(t_line)
                self.last_telemetry_id = newest_tel_id

        # Process network / streaming HTTP requests
        if net_entries and not self.logs_paused:
            for entry in net_entries:
                line = Text()
                line.append(f"[{entry.get('timestamp') or time.strftime('%H:%M:%S')}] ", style="#555555")

                source = entry.get("source", "HTTP")
                src_style = SOURCE_STYLE.get(source, "#888888")
                line.append(f"[{source:12}] ", style=src_style)

                if "raw" in entry and entry.get("source") == "CLOUDFLARE":
                    line.append(entry.get("message", ""), style="white")
                else:
                    status = entry.get("status", 200)
                    if status == 200:
                        st_style = "bold #33D17A"
                    elif status == 206:
                        st_style = "bold #00D1FF"
                    elif status == 304:
                        st_style = "#666666"
                    else:
                        st_style = "bold #FF5C5C"

                    line.append(f"{status} ", style=st_style)
                    line.append(f"{entry.get('method', 'GET'):4} ", style="bold white")
                    line.append(f"{entry.get('path', '')} ", style="white")
                    if entry.get("ip"):
                        line.append(f"({entry.get('ip')})", style="#666666")

                n_log_widget.write(line)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Hafflix terminal operations command center")
    parser.add_argument("--db", default=str(DEFAULT_DB), help="Cinema SQLite database path")
    parser.add_argument("--backend-url", default=DEFAULT_BACKEND_URL, help="Backend base URL")
    parser.add_argument("--log-dir", default=str(DEFAULT_DB.parent / "logs"), help="Logs directory")
    parser.add_argument("--poll", type=float, default=POLL_SECONDS, help="Refresh interval seconds")
    args = parser.parse_args(argv)

    db_path = Path(args.db)
    if not db_path.is_file():
        print(f"hafflix-top: database not found: {db_path!s}", file=sys.stderr)
        return 1

    app = HafflixTop(
        db_path=db_path,
        backend_url=args.backend_url,
        log_dir=Path(args.log_dir),
        poll_seconds=max(0.5, args.poll),
    )
    app.run()
    return app.return_code or 0


if __name__ == "__main__":
    sys.exit(main())
