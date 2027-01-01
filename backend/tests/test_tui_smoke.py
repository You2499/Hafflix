"""Headless smoke test for the terminal dashboard.

Builds a throwaway SQLite fixture (subset schema only), boots the real
Textual app against it with a Pilot, and asserts the command center
renders jobs, detail, stages and logs without touching the live DB.
"""

from __future__ import annotations

import asyncio
import sqlite3
from pathlib import Path

from textual.widgets import DataTable

from app.tui.app import HafflixTop


def _fixture_db(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE assets (id VARCHAR(64) PRIMARY KEY, title VARCHAR(300));
        CREATE TABLE processing_jobs (
            id VARCHAR(64) PRIMARY KEY, asset_id VARCHAR(64),
            asset_version_id VARCHAR(64), status VARCHAR(32),
            current_stage VARCHAR(64), progress_percent FLOAT,
            eta_seconds INTEGER, error_message TEXT, claimed_by VARCHAR(128),
            created_at DATETIME, updated_at DATETIME
        );
        CREATE TABLE job_stages (
            id VARCHAR(64) PRIMARY KEY, job_id VARCHAR(64), stage VARCHAR(64),
            status VARCHAR(32), progress_percent FLOAT, started_at DATETIME,
            finished_at DATETIME, error_message TEXT, checkpoint_json TEXT
        );
        CREATE TABLE video_renditions (
            id VARCHAR(64) PRIMARY KEY, asset_version_id VARCHAR(64),
            codec VARCHAR(64), width INTEGER, height INTEGER, fps FLOAT,
            bitrate_bps INTEGER, average_bitrate_bps INTEGER,
            peak_bitrate_bps INTEGER, hdr_format VARCHAR(64),
            dolby_vision_profile VARCHAR(32), pixel_format VARCHAR(32),
            path TEXT, ready BOOLEAN
        );
        CREATE TABLE job_logs (
            id INTEGER PRIMARY KEY, job_id VARCHAR(64), stage VARCHAR(64),
            level VARCHAR(16), message TEXT, payload_json TEXT,
            created_at DATETIME
        );
        """
    )
    conn.execute("INSERT INTO assets (id, title) VALUES ('a1', 'Smoke Feature')")
    conn.execute(
        """INSERT INTO processing_jobs
        (id, asset_id, asset_version_id, status, current_stage, progress_percent,
         eta_seconds, error_message, claimed_by, created_at, updated_at)
        VALUES ('j1', 'a1', 'v1', 'RUNNING', 'VIDEO', 42.5, 900, NULL, 'w1',
                '2026-09-25 10:00:00', '2026-09-25 10:05:00')"""
    )
    conn.execute(
        """INSERT INTO job_stages
        (id, job_id, stage, status, progress_percent, checkpoint_json)
        VALUES ('s1', 'j1', 'VIDEO', 'RUNNING', 42.5, '{}')"""
    )
    conn.execute(
        """INSERT INTO video_renditions
        (id, asset_version_id, codec, width, height, fps, bitrate_bps,
         average_bitrate_bps, peak_bitrate_bps, hdr_format,
         dolby_vision_profile, pixel_format, path, ready)
        VALUES ('r1', 'v1', 'hevc', 1920, 1036, 24.0, 9652000, NULL, NULL,
                'HDR10', NULL, 'yuv420p10le', '/tmp/x.mp4', 0)"""
    )
    conn.execute(
        """INSERT INTO job_logs
        (job_id, stage, level, message, payload_json, created_at)
        VALUES ('j1', 'VIDEO', 'INFO', 'encoding chunk 3',
                '{"speed": "0.94x", "fps": 23.0}', '2026-09-25 10:05:00')"""
    )
    conn.execute(
        """INSERT INTO job_logs
        (job_id, stage, level, message, payload_json, created_at)
        VALUES ('j1', 'VIDEO', 'INFO', ?, NULL, '2026-09-25 10:06:00')""",
        (
            "[VIDEO] [3/4] HEVC 1920x1036: 0.9% | Time: 00:00:58 | "
            "Speed: 0.94x | 23.0 fps | 6,208 kbps Frame #228",
        ),
    )
    conn.commit()
    conn.close()


def _run() -> None:
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "smoke.db"
        _fixture_db(db)
        app = HafflixTop(db_path=db, backend_url="http://127.0.0.1:9", poll_seconds=60.0)

        async def scenario() -> None:
            async with app.run_test(size=(120, 30)) as pilot:
                await pilot.pause()
                table = app.query_one("#jobs-table", DataTable)
                assert table.row_count == 1
                assert app.selected_id == "j1"
                assert app.last_worker_log_id == 2
                assert app.stage_signature == (("VIDEO", "RUNNING", 42),)
                await pilot.press("g")
                await pilot.press("q")

        asyncio.run(scenario())


def test_dashboard_boots_and_renders_fixture() -> None:
    _run()


def _empty_db(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE assets (id VARCHAR(64) PRIMARY KEY, title VARCHAR(300));
        CREATE TABLE processing_jobs (
            id VARCHAR(64) PRIMARY KEY, asset_id VARCHAR(64),
            asset_version_id VARCHAR(64), status VARCHAR(32),
            current_stage VARCHAR(64), progress_percent FLOAT,
            eta_seconds INTEGER, error_message TEXT, claimed_by VARCHAR(128),
            created_at DATETIME, updated_at DATETIME
        );
        CREATE TABLE job_stages (
            id VARCHAR(64) PRIMARY KEY, job_id VARCHAR(64), stage VARCHAR(64),
            status VARCHAR(32), progress_percent FLOAT, started_at DATETIME,
            finished_at DATETIME, error_message TEXT, checkpoint_json TEXT
        );
        CREATE TABLE video_renditions (
            id VARCHAR(64) PRIMARY KEY, asset_version_id VARCHAR(64),
            codec VARCHAR(64), width INTEGER, height INTEGER, fps FLOAT,
            bitrate_bps INTEGER, average_bitrate_bps INTEGER,
            peak_bitrate_bps INTEGER, hdr_format VARCHAR(64),
            dolby_vision_profile VARCHAR(32), pixel_format VARCHAR(32),
            path TEXT, ready BOOLEAN
        );
        CREATE TABLE job_logs (
            id INTEGER PRIMARY KEY, job_id VARCHAR(64), stage VARCHAR(64),
            level VARCHAR(16), message TEXT, payload_json TEXT,
            created_at DATETIME
        );
        """
    )
    conn.commit()
    conn.close()


def test_shutdown_confirm_flow() -> None:
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "empty.db"
        _empty_db(db)
        app = HafflixTop(db_path=db, backend_url="http://127.0.0.1:9", poll_seconds=60.0)

        async def scenario() -> None:
            async with app.run_test(size=(120, 30)) as pilot:
                await pilot.pause()
                assert app.confirm_open is False
                await pilot.press("s")
                assert app.confirm_open is True
                await pilot.press("n")
                assert app.confirm_open is False
                await pilot.press("s")
                await pilot.press("y")
            assert app.return_code == 42

        asyncio.run(scenario())


def test_progress_metrics_parsing() -> None:
    from app.tui import data as ops

    parsed = ops.parse_progress_metrics(
        "[VIDEO] [3/4] HEVC 1920x1036: 0.9% | Time: 00:00:58 | "
        "Speed: 0.94x | 23.0 fps | 6,208 kbps Frame #228 | Chunk 3/169"
    )
    assert parsed["codec"] == "hevc"
    assert (parsed["width"], parsed["height"]) == (1920, 1036)
    assert parsed["speed"] == "0.94x"
    assert parsed["fps"] == 23.0
    assert parsed["bitrate_kbps"] == 6208.0
    assert parsed["frame"] == 228
    assert ops.parse_progress_metrics("nothing useful here") == {}


def test_latest_metrics_prefers_text_over_nothing() -> None:
    from app.tui import data as ops

    logs = [
        {"id": 1, "message": "starting", "payload_json": None},
        {"id": 2, "message": "[VIDEO] [1/2] H264 1280x690: 1.1% | Speed: 2.10x",
         "payload_json": None},
    ]
    metrics = ops.latest_metrics(logs)
    assert metrics["speed"] == "2.10x"
    assert metrics["codec"] == "h264"


def test_resolve_engine_mirrors_encoder_policy() -> None:
    from app.tui import data as ops

    assert ops.resolve_engine("hevc", dv_profile="8.1", use_videotoolbox=True) == "Unsupported"
    # Tonemapped SDR rides VideoToolbox HW (tonemap+setparams stamps bt709
    # before VT) — matches Encoder._resolve_use_videotoolbox, HW-only pipeline.
    assert ops.resolve_engine("h264", tonemap=True, use_videotoolbox=True) == "VT HW"
    assert ops.resolve_engine("hevc", tonemap=True, use_videotoolbox=True) == "VT HW"
    assert ops.resolve_engine("h264", use_videotoolbox=True) == "VT HW"
    assert ops.resolve_engine("hevc", use_videotoolbox=True) == "VT HW"
    assert ops.resolve_engine("hevc", use_videotoolbox=False) == "Disabled"
    assert ops.resolve_engine("av1", use_videotoolbox=True) == "Unsupported"
    assert ops.resolve_engine(None, use_videotoolbox=True) == "—"


def test_format_span_never_blanks_with_one_stamp() -> None:
    from app.tui import data as ops

    assert ops.format_span("2026-09-25 10:00:00", "2026-09-25 10:05:00") == "5m 00s"
    assert ops.format_span(None, None) == "--"
    assert ops.format_span("2026-09-25 10:00:00", None) != "--"


def test_dashboard_empty_db_small_screen() -> None:
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "empty.db"
        _empty_db(db)
        app = HafflixTop(db_path=db, backend_url="http://127.0.0.1:9", poll_seconds=60.0)

        async def scenario() -> None:
            async with app.run_test(size=(80, 24)) as pilot:
                await pilot.pause()
                table = app.query_one("#jobs-table", DataTable)
                assert table.row_count == 0
                assert app.selected_id is None
                assert app.query_one("#empty").has_class("open")
                await pilot.press("q")

        asyncio.run(scenario())


def test_ctrl_c_quits_with_130() -> None:
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "empty.db"
        _empty_db(db)
        app = HafflixTop(db_path=db, backend_url="http://127.0.0.1:9", poll_seconds=60.0)

        async def scenario() -> None:
            async with app.run_test(size=(120, 30)) as pilot:
                await pilot.pause()
                await pilot.press("ctrl+c")
                await pilot.pause()
                code = app.return_code
                if code is None:
                    app.exit(0)
                assert code == 130

        asyncio.run(scenario())
