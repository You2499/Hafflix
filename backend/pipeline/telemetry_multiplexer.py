"""
Thread-safe log and telemetry multiplexer for concurrent pipeline execution.
Guarantees collision-free stdout delivery for multi-worker DAGs on Apple Silicon M2.
Provides zero-buffering, dual disk persistence, and ultra-granular telemetry.
"""

import json
import logging
import math
import os
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any, Callable, Dict, Optional

try:
    from rich.console import Console
    _rich_console = Console(file=sys.stdout, highlight=False, force_terminal=True)
except ImportError:
    _rich_console = None


def format_duration_compact(seconds: float) -> str:
    """Format seconds into compact countdown ETA string (e.g. '14s', '1m 22s', '1h 05m')."""
    if seconds is None or seconds <= 0 or math.isnan(seconds) or math.isinf(seconds):
        return "0s"
    s = int(round(seconds))
    if s < 60:
        return f"{s}s"
    elif s < 3600:
        m = s // 60
        rem = s % 60
        return f"{m}m {rem:02d}s"
    else:
        h = s // 3600
        m = (s % 3600) // 60
        return f"{h}h {m:02d}m"


class MultiplexerLogHandler(logging.Handler):
    """Bridges standard library logging to TelemetryMultiplexer."""

    def __init__(self, multiplexer: "TelemetryMultiplexer", default_worker: str = "Pipeline"):
        super().__init__()
        self.multiplexer = multiplexer
        self.default_worker = default_worker

    def emit(self, record: logging.LogRecord):
        try:
            msg = self.format(record)
            worker_tag = record.name if record.name and record.name != "root" else self.default_worker
            level = record.levelname
            self.multiplexer.emit_log(worker_tag=worker_tag, level=level, message=msg)
        except Exception:
            self.handleError(record)


class TelemetryMultiplexer:
    """Centralized thread-safe multiplexer for stdout logs, structured telemetry, and state files."""

    _io_lock = threading.RLock()

    # Balanced weights across all sequential and concurrent DAG stages
    _stage_weights = {
        -1: 0.02, # Stage -1: Neural Model Verification
         0: 0.08, # Stage 0: Metadata & Palette
         1: 0.35, # Stage 1: Multi-Rendition Packaging (Worker 1)
         2: 0.20, # Stage 2: Audio Stem Separation (Worker 2)
         3: 0.10, # Stage 3: Subtitle Alignment (Worker 2)
         4: 0.12, # Stage 4: Smart Keyframing (Worker 3)
         5: 0.13, # Stage 5: Ambient Color Graph (Worker 3)
    }

    def __init__(self, cache_dir: Optional[Path] = None):
        self.cache_dir = cache_dir or Path(os.environ.get("HAFFLIX_CACHE_DIR", "/tmp/hafflix"))
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.state_file = self.cache_dir / "pipeline_state.json"
        self.output_dir: Optional[Path] = None
        self.log_file: Optional[Path] = None
        self.debug_log_file: Optional[Path] = None
        self.media_state_file: Optional[Path] = None

        self._stage_progress: Dict[int, float] = {k: 0.0 for k in self._stage_weights}
        self._last_emitted_overall: float = 0.0
        self._last_emitted_time: float = 0.0
        self._pipeline_start_time: float = time.monotonic()

        # Install standard logging handler bridge
        self._install_logging_handler()

    def _install_logging_handler(self) -> None:
        """Attach MultiplexerLogHandler to the root logger to capture all module logs."""
        root_logger = logging.getLogger()
        root_logger.setLevel(logging.DEBUG)

        for h in root_logger.handlers:
            if isinstance(h, MultiplexerLogHandler):
                return

        handler = MultiplexerLogHandler(self)
        handler.setLevel(logging.INFO)
        formatter = logging.Formatter("%(message)s")
        handler.setFormatter(formatter)
        root_logger.addHandler(handler)

    def set_output_dir(self, output_dir: Path) -> None:
        """Configure output media directory for complete single-folder telemetry & log encapsulation."""
        with self._io_lock:
            self.output_dir = Path(output_dir).resolve()
            self.output_dir.mkdir(parents=True, exist_ok=True)
            self.log_file = self.output_dir / "pipeline.log"
            self.debug_log_file = self.output_dir / "debug.log"
            self.media_state_file = self.output_dir / "pipeline_state.json"
            self._pipeline_start_time = time.monotonic()

    def _write_disk_sync(self, file_path: Optional[Path], text: str) -> None:
        """Perform synchronous, unbuffered disk append with fsync."""
        if not file_path:
            return
        try:
            with open(file_path, "a", encoding="utf-8", buffering=1) as f:
                f.write(text)
                f.flush()
                try:
                    os.fsync(f.fileno())
                except Exception:
                    pass
        except Exception:
            pass

    def emit_log(
        self,
        worker_tag: str,
        level: str,
        message: str,
        color: Optional[str] = None,
    ) -> None:
        """Emit an atomically formatted, thread-safe log message with worker tags."""
        ts = time.strftime("%H:%M:%S")
        level_upper = level.upper()
        formatted_tag = f"[{worker_tag}]"
        log_line = f"[{ts}] {formatted_tag} [{level_upper}] {message}\n"

        with self._io_lock:
            if _rich_console and color:
                _rich_console.print(f"[{color}][{ts}] {formatted_tag} [{level_upper}] {message}[/{color}]")
                try:
                    _rich_console.file.flush()
                except Exception:
                    pass
            else:
                sys.stdout.write(log_line)
                sys.stdout.flush()

            # Synchronous unbuffered persistence
            if level_upper in ("INFO", "WARN", "WARNING", "ERROR", "SUCCESS"):
                self._write_disk_sync(self.log_file, log_line)
            self._write_disk_sync(self.debug_log_file, log_line)

    def emit_debug_raw(self, worker_tag: str, raw_line: str) -> None:
        """Emit raw stderr or subprocess diagnostic directly to debug.log."""
        ts = time.strftime("%H:%M:%S")
        log_line = f"[{ts}] [{worker_tag}] [DEBUG_RAW] {raw_line.rstrip()}\n"
        with self._io_lock:
            self._write_disk_sync(self.debug_log_file, log_line)

    def emit_exception(self, worker_tag: str, exc: BaseException, context_msg: str = "") -> None:
        """Format and emit a clean multi-line stack trace without truncation."""
        tb_lines = traceback.format_exception(type(exc), exc, exc.__traceback__)
        header = f"EXCEPTION in [{worker_tag}]: {context_msg} ({type(exc).__name__}: {str(exc)})"
        self.emit_log(worker_tag, "ERROR", header, color="bold red")
        for block in tb_lines:
            for line in block.splitlines():
                if line.strip():
                    self.emit_log(worker_tag, "ERROR", f"  {line.rstrip()}", color="red")

    def emit_telemetry(
        self,
        stage_idx: int,
        pct: float,
        spd: str = "1.0x",
        msg: str = "",
        extra: Optional[Dict[str, Any]] = None,
        sub_step_id: Optional[str] = None,
        sub_step_name: Optional[str] = None,
        overall_pct: Optional[float] = None,
        fps: float = 0.0,
        active_item: Optional[Any] = None,
        total_items: Optional[Any] = None,
        item_unit: str = "items",
        eta_s: float = 0.0,
        eta_str: Optional[str] = None,
        stage_eta_str: Optional[str] = None,
    ) -> None:
        """Emit standardized structured JSON telemetry line guaranteed never to collide with logs."""
        with self._io_lock:
            now_mono = time.monotonic()
            now_epoch = time.time()

            # Merge any extra keys passed in dictionary
            if extra:
                if not sub_step_id and "sub_step_id" in extra:
                    sub_step_id = extra.get("sub_step_id")
                elif not sub_step_id and "sub_step" in extra:
                    sub_step_id = extra.get("sub_step")
                if not sub_step_name and "sub_step_name" in extra:
                    sub_step_name = extra.get("sub_step_name")
                if fps == 0.0 and "fps" in extra:
                    fps = float(extra.get("fps", 0.0) or 0.0)
                if active_item is None and "active_item" in extra:
                    active_item = extra.get("active_item")
                elif active_item is None and "segment_current" in extra:
                    active_item = extra.get("segment_current")
                if total_items is None and "total_items" in extra:
                    total_items = extra.get("total_items")
                elif total_items is None and "segment_total" in extra:
                    total_items = extra.get("segment_total")
                if item_unit == "items" and "item_unit" in extra:
                    item_unit = extra.get("item_unit", "items")
                if eta_s == 0.0 and "eta_s" in extra:
                    eta_s = float(extra.get("eta_s", 0.0) or 0.0)
                if not eta_str and "eta_str" in extra:
                    eta_str = extra.get("eta_str")
                if not stage_eta_str and "stage_eta_str" in extra:
                    stage_eta_str = extra.get("stage_eta_str")
                if overall_pct is None and "overall_pct" in extra:
                    overall_pct = float(extra.get("overall_pct", 0.0))

            # Compute monotonic overall progress if not passed directly
            if overall_pct is None:
                self._stage_progress[stage_idx] = max(
                    self._stage_progress.get(stage_idx, 0.0), min(100.0, pct)
                )
                raw_overall = sum(
                    self._stage_progress[s] * weight for s, weight in self._stage_weights.items()
                )
                computed_overall = max(self._last_emitted_overall, min(99.9, raw_overall))
            else:
                computed_overall = max(self._last_emitted_overall, min(100.0, overall_pct))

            self._last_emitted_overall = computed_overall

            # Compute overall pipeline ETA if not provided
            if stage_eta_str is None:
                elapsed = max(0.1, now_mono - self._pipeline_start_time)
                if computed_overall > 1.0:
                    rem_overall_s = (elapsed / computed_overall) * (100.0 - computed_overall)
                    stage_eta_str = format_duration_compact(rem_overall_s)
                else:
                    stage_eta_str = "calculating..."

            if eta_str is None and eta_s > 0:
                eta_str = format_duration_compact(eta_s)
            elif eta_str is None:
                eta_str = "0s"

            payload = {
                "stage": stage_idx,
                "sub_step_id": sub_step_id or f"S{stage_idx}",
                "sub_step_name": sub_step_name or f"Stage {stage_idx}",
                "pct": round(pct, 1),
                "overall_pct": round(computed_overall, 1),
                "spd": spd,
                "fps": round(fps, 1),
                "active_item": active_item,
                "total_items": total_items,
                "item_unit": item_unit,
                "eta_s": round(eta_s, 1),
                "eta_str": eta_str,
                "stage_eta_str": stage_eta_str,
                "msg": msg,
                "ts": now_epoch,
            }
            if extra:
                payload.update(extra)

            telemetry_line = f"__TELEMETRY__{json.dumps(payload)}\n"
            sys.stdout.write(telemetry_line)
            sys.stdout.flush()

            # Persist state snapshots atomically for dashboard cache & media folder
            state_data = {
                "stage_idx": stage_idx,
                "sub_step": sub_step_id,
                "sub_step_name": sub_step_name,
                "progress": round(computed_overall, 1),
                "rendition_pct": round(pct, 1),
                "speed": spd,
                "fps": round(fps, 1),
                "active_segment": active_item if (item_unit == "segments" or "seg" in str(item_unit).lower()) else None,
                "total_segments": total_items if (item_unit == "segments" or "seg" in str(item_unit).lower()) else None,
                "eta_str": eta_str,
                "stage_eta_str": stage_eta_str,
                "message": msg,
                "timestamp": now_epoch,
                "pid": os.getpid(),
            }
            if extra:
                state_data.update(extra)

            try:
                tmp_file = self.state_file.with_suffix(".tmp")
                with open(tmp_file, "w", encoding="utf-8") as f:
                    json.dump(state_data, f)
                os.replace(tmp_file, self.state_file)
            except Exception:
                pass

            if self.media_state_file:
                try:
                    media_tmp = self.media_state_file.with_suffix(".tmp")
                    with open(media_tmp, "w", encoding="utf-8") as f:
                        json.dump(state_data, f, indent=2)
                    os.replace(media_tmp, self.media_state_file)
                except Exception:
                    pass

            # Record telemetry in pipeline.log
            ts = time.strftime("%H:%M:%S")
            telemetry_log = f"[{ts}] [TELEMETRY] [{sub_step_id or stage_idx}] {sub_step_name or ''}: {pct:.1f}% @ {spd} - {msg}\n"
            self._write_disk_sync(self.log_file, telemetry_log)
            self._write_disk_sync(self.debug_log_file, telemetry_log)

    def finalize(self, status: str = "completed", details: Optional[Dict[str, Any]] = None) -> None:
        """Finalize state and write completion records to media folder."""
        final_data = {
            "status": status,
            "progress": 100.0 if status == "completed" else self._last_emitted_overall,
            "completed_at": time.time(),
            "details": details or {},
        }
        with self._io_lock:
            if self.media_state_file:
                try:
                    with open(self.media_state_file, "w", encoding="utf-8") as f:
                        json.dump(final_data, f, indent=2)
                except Exception:
                    pass
            ts = time.strftime("%H:%M:%S")
            fin_line = f"[{ts}] [PIPELINE] [{status.upper()}] Final state recorded. Self-contained media package complete.\n"
            self._write_disk_sync(self.log_file, fin_line)
            self._write_disk_sync(self.debug_log_file, fin_line)

    def update_stage_progress(
        self,
        stage_idx: int,
        pct: float,
        spd: str = "1.0x",
        msg: str = "",
        force: bool = False,
        extra: Optional[Dict[str, Any]] = None,
        sub_step_id: Optional[str] = None,
        sub_step_name: Optional[str] = None,
        fps: float = 0.0,
        active_item: Optional[Any] = None,
        total_items: Optional[Any] = None,
        item_unit: str = "items",
        eta_s: float = 0.0,
        eta_str: Optional[str] = None,
        stage_eta_str: Optional[str] = None,
    ) -> None:
        """Thread-safe monotonic weighted progress aggregator with dual-threshold throttling."""
        with self._io_lock:
            self._stage_progress[stage_idx] = max(
                self._stage_progress.get(stage_idx, 0.0), min(100.0, pct)
            )

            # Calculate weighted overall progress
            raw_overall = sum(
                self._stage_progress[s] * weight for s, weight in self._stage_weights.items()
            )
            overall = max(self._last_emitted_overall, min(99.9, raw_overall))
            if force:
                overall = max(self._last_emitted_overall, min(100.0, raw_overall))

            now = time.monotonic()
            time_elapsed = now - self._last_emitted_time
            pct_delta = overall - self._last_emitted_overall

            # Dual threshold: emit every 150ms or every 0.5% progress step, or when forced
            if force or (time_elapsed >= 0.15) or (pct_delta >= 0.5):
                self._last_emitted_time = now
                self._last_emitted_overall = overall
                self.emit_telemetry(
                    stage_idx=stage_idx,
                    pct=pct,
                    spd=spd,
                    msg=msg,
                    extra=extra,
                    sub_step_id=sub_step_id,
                    sub_step_name=sub_step_name,
                    overall_pct=overall,
                    fps=fps,
                    active_item=active_item,
                    total_items=total_items,
                    item_unit=item_unit,
                    eta_s=eta_s,
                    eta_str=eta_str,
                    stage_eta_str=stage_eta_str,
                )
