"""Hafflix Ops — fullscreen terminal command center.

Launched by ./start.sh (or ./dashboard.sh for attach-only). Polls the
SQLite database read-only plus the backend health endpoint; closing the
browser is safe, everything observable lives here.
"""

from __future__ import annotations

import argparse
import platform
import sqlite3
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
POLL_SECONDS = 2.0
LOG_TAIL = 300
BAR_WIDTH = 40
TITLE_WIDTH = 50


def short_id(value: object) -> str:
    return str(value or "")[:8]


def trunc(text: str, width: int) -> str:
    return text[: width - 1] + "…" if len(text) > width else text


def progress_text(fraction: float) -> Text:
    clamped = max(0.0, min(1.0, fraction))
    filled = round(clamped * BAR_WIDTH)
    bar = Text()
    bar.append("█" * filled, style="white")
    bar.append("░" * (BAR_WIDTH - filled), style="#333333")
    bar.append(f"  {clamped * 100:.1f}%", style="white")
    return bar


STATUS_STYLE = {
    "RUNNING": "bold white",
    "QUEUED": "#888888",
    "COMPLETED": "#33D17A",
    "FAILED": "#FF5C5C",
    "CANCELLED": "#FF5C5C",
}
LEVEL_STYLE = {
    "ERROR": "#FF5C5C",
    "WARN": "#F59E0B",
    "SUCCESS": "#33D17A",
    "INFO": "#A8A8A8",
    "DEBUG": "#666666",
}


class HafflixTop(App):
    """Fullscreen ops dashboard.

    q detaches (exit 0, stack keeps running), s + y stops everything
    (exit 42), Ctrl+C quits immediately (exit 130, stack stops too).
    """

    CSS = """
    Screen {
        background: #0F0F0F;
        color: #FFFFFF;
    }
    DataTable, RichLog, VerticalScroll {
        scrollbar-size: 0 0;
    }
    #topbar {
        height: 3;
        background: #0F0F0F;
        border-bottom: solid #222222;
        padding: 0 1;
    }
    #jobs-label {
        height: 1;
        padding: 0 1;
        margin-top: 1;
    }
    #jobs-table {
        height: 8;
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
    #middle {
        height: 1fr;
    }
    #left {
        width: 45%;
        border-right: solid #222222;
        padding: 0 1;
    }
    #right {
        width: 55%;
        padding: 0 1;
    }
    .panel-title {
        color: #888888;
        text-style: bold;
    }
    #job-title {
        height: 2;
    }
    #progress {
        height: 1;
    }
    #metrics {
        height: 2;
    }
    #rungline {
        height: 1;
    }
    #stages-wrap {
        height: 1fr;
    }
    #logs {
        height: 1fr;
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
        width: 58;
        height: auto;
        border: solid #FF4D4D;
        background: #181818;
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
        Binding("r", "retry_job", "Retry"),
        Binding("p", "toggle_pause", "Pause"),
        Binding("g", "jump_latest", "Latest"),
        Binding("s", "shutdown", "Stop all"),
        Binding("j", "cursor_down", "Down"),
        Binding("k", "cursor_up", "Up"),
        Binding("ctrl+c", "force_quit", "Quit"),
        Binding("y", "confirm_yes", "Confirm stop", show=False),
        Binding("n", "confirm_no", "Keep watching", show=False),
        Binding("escape", "confirm_no", "Keep watching", show=False),
    ]

    def __init__(
        self, db_path: Path, backend_url: str, poll_seconds: float = POLL_SECONDS
    ) -> None:
        super().__init__()
        self.db_path = db_path
        self.backend_url = backend_url
        self.poll_seconds = poll_seconds
        self.selected_id: str | None = None
        self.logs_paused = False
        self.last_log_id: int | None = None
        self.stage_signature: tuple | None = None
        self.api_ok = False
        self.api_latency: int | None = None
        self.known_ids: set[str] = set()
        self.confirm_open = False
        self.use_videotoolbox = platform.system() == "Darwin"
        self.eta_samples: list[tuple[float, float]] = []

    def compose(self) -> ComposeResult:
        yield Static("", id="topbar")
        yield Static("JOBS", classes="panel-title", id="jobs-label")
        yield DataTable(id="jobs-table", cursor_type="row")
        with Vertical(id="empty"):
            yield Static("No jobs yet", id="empty-title")
            yield Static("Ingest a title in /admin — it appears here live.", id="empty-sub")
        with Horizontal(id="middle"):
            with Vertical(id="left"):
                yield Static("", id="job-title")
                yield Static("", id="progress")
                yield Static("", id="metrics")
                yield Static("", id="rungline")
                yield Static("STAGES", classes="panel-title")
                with VerticalScroll(id="stages-wrap"):
                    yield Static("", id="stages")
            with Vertical(id="right"):
                yield Static("LOGS", classes="panel-title")
                yield RichLog(id="logs", highlight=False, markup=False, max_lines=1000)
        with Vertical(id="confirm"), Vertical(classes="confirm-box"):
            yield Static("Stop all services and quit?", id="confirm-title")
            yield Static(
                "Backend, worker and frontends stop. "
                "The terminal returns to start.sh.",
                id="confirm-sub",
            )
            yield Static("[y] Stop everything    [n] Keep watching", id="confirm-keys")
        yield Footer()

    async def on_mount(self) -> None:
        table = self.query_one("#jobs-table", DataTable)
        table.add_column("TITLE", key="title")
        table.add_column("STAGE", key="stage")
        table.add_column("PROG", key="prog")
        table.add_column("ETA", key="eta")
        table.add_column("STATUS", key="status")
        table.focus()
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

    def action_toggle_pause(self) -> None:
        self.logs_paused = not self.logs_paused
        log = self.query_one("#logs", RichLog)
        log.auto_scroll = not self.logs_paused
        self.notify("Logs paused — p resumes" if self.logs_paused else "Logs live")

    def action_jump_latest(self) -> None:
        if self.logs_paused:
            self.logs_paused = False
        log = self.query_one("#logs", RichLog)
        log.auto_scroll = True
        log.scroll_end(animate=False)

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
            self.last_log_id = None
            self.stage_signature = None
            self.eta_samples = []
            self.render_detail()

    def snapshot(self) -> dict | None:
        try:
            with ops.connect_ro(self.db_path) as conn:
                jobs = ops.fetch_jobs(conn)
                counts = ops.fetch_counts(conn)
        except (sqlite3.Error, OSError):
            return None
        self.api_ok, self.api_latency = ops.check_backend(self.backend_url)
        return {"jobs": jobs, "counts": counts}

    def refresh_data(self) -> None:
        snap = self.snapshot()
        if snap is None:
            self.query_one("#topbar", Static).update(
                Text("HAFFLIX OPS  ·  database unavailable", style="bold #FF5C5C")
            )
            return
        self.render_header(snap)
        self.render_jobs(snap["jobs"])
        self.render_detail()

    def render_header(self, snap: dict) -> None:
        jobs: list[dict] = snap["jobs"]
        counts: dict = snap["counts"]
        active = next((j for j in jobs if j.get("status") == "RUNNING"), None)
        running = sum(1 for j in jobs if j.get("status") == "RUNNING")
        api_dot = "#33D17A" if self.api_ok else "#FF4D4D"
        api_text = f"{self.api_latency}ms" if self.api_latency is not None else "down"
        worker_dot = "#33D17A" if running else "#888888"
        titles = counts.get("titles", 0)
        clock = time.strftime("%H:%M:%S")
        line1 = Text()
        line1.append("HAFFLIX OPS", style="bold #E50914")
        line1.append("   ")
        line1.append(f"API {api_text}", style=api_dot)
        line1.append("   ")
        line1.append("WORKER live" if running else "WORKER idle", style=worker_dot)
        line1.append("   ")
        line1.append(f"{titles} titles", style="#888888")
        line1.append("   ")
        line1.append(clock, style="#666666")
        line2 = Text()
        if active:
            line2.append(
                trunc(str(active.get("title") or short_id(active.get("id"))), TITLE_WIDTH),
                style="bold white",
            )
            line2.append("  ·  ", style="#666666")
            line2.append(str(active.get("current_stage") or "--"), style="#A8A8A8")
            line2.append("  ·  ", style="#666666")
            line2.append(
                f"{float(active.get('progress_percent') or 0):.1f}%", style="white"
            )
        else:
            line2.append("Idle — ingest a title in /admin to start", style="#666666")
        self.query_one("#topbar", Static).update(Text.assemble(line1, "\n", line2))

    def render_jobs(self, jobs: list[dict]) -> None:
        table = self.query_one("#jobs-table", DataTable)
        empty = self.query_one("#empty", Vertical)
        label = self.query_one("#jobs-label", Static)
        middle = self.query_one("#middle", Horizontal)
        seen = {str(j.get("id")) for j in jobs}
        if not jobs:
            table.display = False
            label.display = False
            middle.display = False
            empty.add_class("open")
            self.selected_id = None
            self.known_ids = set()
            return
        empty.remove_class("open")
        table.display = True
        label.display = True
        middle.display = True
        if self.known_ids != seen or table.row_count != len(jobs):
            table.clear()
            for job in jobs:
                table.add_row(
                    trunc(str(job.get("title") or short_id(job.get("id"))), TITLE_WIDTH),
                    str(job.get("current_stage") or "--"),
                    f"{float(job.get('progress_percent') or 0):.0f}%",
                    ops.format_eta(job.get("eta_seconds")),
                    str(job.get("status") or "?"),
                    key=str(job.get("id")),
                )
            self.known_ids = seen
        else:
            for job in jobs:
                key = str(job.get("id"))
                table.update_cell(
                    key, "title", trunc(str(job.get("title") or short_id(key)), TITLE_WIDTH)
                )
                table.update_cell(key, "stage", str(job.get("current_stage") or "--"))
                table.update_cell(
                    key, "prog", f"{float(job.get('progress_percent') or 0):.0f}%"
                )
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
                if row is None:
                    return None
                return dict(row)
        except (sqlite3.Error, OSError):
            return None

    def active_rung(self, logs: list[dict]) -> dict:
        for entry in reversed(logs[-30:]):
            parsed = ops.parse_progress_metrics(str(entry.get("message") or ""))
            if parsed.get("codec"):
                return parsed
        return {}

    def resolve_eta(self, job: dict) -> str:
        """Worker ETA first; otherwise pace measured from our own samples."""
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
        """Name the real encoder by mirroring Encoder policy: DV is always
        software libx265, tonemap/AV1 force software, otherwise the macOS
        VideoToolbox preference decides. Unknown until a rung reports."""
        rung = self.active_rung(logs)
        if not rung:
            return "--"
        _ = job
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
        line.append(
            f"{str(rung['codec']).upper()} {rung['width']}x{rung['height']}",
            style="white",
        )
        line.append(f" · {bitrate}{extra}", style="#888888")
        return line

    def render_detail(self) -> None:
        job = self.current_job()
        title_widget = self.query_one("#job-title", Static)
        progress = self.query_one("#progress", Static)
        if job is None:
            title_widget.update(Text("No jobs yet", style="#666666"))
            progress.update(progress_text(0.0))
            self.query_one("#metrics", Static).update(Text("--", style="#666666"))
            self.query_one("#rungline", Static).update(Text("—", style="#666666"))
            self.query_one("#stages", Static).update(Text(""))
            return
        header = Text()
        header.append(
            trunc(str(job.get("title") or short_id(job.get("id"))), TITLE_WIDTH),
            style="bold white",
        )
        header.append("   ")
        header.append(
            str(job.get("status") or "?"),
            style=STATUS_STYLE.get(str(job.get("status")), "white"),
        )
        idline = Text(
            f"{short_id(job.get('id'))} · {job.get('current_stage') or '--'!s}",
            style="#666666",
        )
        title_widget.update(Text.assemble(header, "\n", idline))
        progress.update(
            progress_text(float(job.get("progress_percent") or 0) / 100.0)
        )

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
        metrics_line = Text()
        metrics_line.append("SPEED ", style="#666666")
        metrics_line.append(f"{speed_text:<16}", style="bold white")
        metrics_line.append("LEFT ", style="#666666")
        metrics_line.append(self.resolve_eta(job), style="bold white")
        elapsed_line = Text()
        ended_at = None if job.get("status") == "RUNNING" else job.get("updated_at")
        elapsed_line.append("ELAPSED ", style="#666666")
        elapsed_line.append(
            f"{ops.format_span(job.get('created_at'), ended_at):<16}", style="bold white"
        )
        elapsed_line.append("ENGINE ", style="#666666")
        elapsed_line.append(
            self.resolve_engine(job, logs, renditions), style="bold white"
        )
        self.query_one("#metrics", Static).update(
            Text.assemble(metrics_line, "\n", elapsed_line)
        )
        self.query_one("#rungline", Static).update(self.rung_line(logs, renditions))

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
            if not stages:
                body.append("No stage records yet", style="#666666")
            for stage in stages:
                status = str(stage.get("status"))
                dot = "●" if status == "COMPLETED" else "◐" if status == "RUNNING" else "○"
                if status == "COMPLETED":
                    color = "#33D17A"
                elif status == "RUNNING":
                    color = "white"
                elif status in ("FAILED", "CANCELLED"):
                    color = "#FF5C5C"
                else:
                    color = "#666666"
                body.append(f"{dot} ", style=color)
                body.append(str(stage.get("stage")), style="#A8A8A8")
                body.append(
                    f"  {float(stage.get('progress_percent') or 0):.0f}%",
                    style="#666666",
                )
                if stage.get("error_message"):
                    body.append("  !", style="#FF5C5C")
                body.append("\n")
            self.query_one("#stages", Static).update(body)

        log_widget = self.query_one("#logs", RichLog)
        if self.last_log_id is None:
            log_widget.clear()
            for entry in logs[-100:]:
                log_widget.write(self.format_log(entry))
            ids = [r["id"] for r in logs if r.get("id") is not None]
            self.last_log_id = max(ids) if ids else -1
        elif not self.logs_paused:
            fresh = [
                r for r in logs if r.get("id") is not None and r["id"] > self.last_log_id
            ]
            for entry in fresh:
                log_widget.write(self.format_log(entry))
            if fresh:
                self.last_log_id = max(r["id"] for r in fresh)

    @staticmethod
    def format_log(entry: dict) -> Text:
        line = Text()
        line.append(f"{entry.get('stage') or ''!s} ", style="#666666")
        level = str(entry.get("level") or "INFO")
        line.append(f"{level!s:7} ", style=LEVEL_STYLE.get(level, "#A8A8A8"))
        line.append(str(entry.get("message") or ""), style="white")
        return line


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Hafflix terminal operations dashboard")
    parser.add_argument("--db", default=str(DEFAULT_DB), help="Cinema SQLite database path")
    parser.add_argument("--backend-url", default=DEFAULT_BACKEND_URL, help="Backend base URL")
    parser.add_argument("--poll", type=float, default=POLL_SECONDS, help="Refresh interval seconds")
    args = parser.parse_args(argv)
    db_path = Path(args.db)
    if not db_path.is_file():
        print(f"hafflix-top: database not found: {db_path!s}", file=sys.stderr)
        return 1
    app = HafflixTop(
        db_path=db_path, backend_url=args.backend_url, poll_seconds=max(0.5, args.poll)
    )
    app.run()
    return app.return_code or 0
