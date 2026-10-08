from __future__ import annotations

import asyncio
import json
import signal
import threading
import time
from collections import defaultdict, deque
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any, AsyncGenerator

from sqlalchemy import select

from app.db import JobLog, SessionLocal, utc_now


@dataclass
class LogEntry:
    id: int
    job_id: str
    stage: str
    level: str
    message: str
    timestamp: str
    payload: dict[str, Any] | None = None


class LogDistributor:
    """Thread-safe and process-friendly log pub-sub broker.

    Connects offline workers to FastAPI SSE/WebSocket clients and persists
    events to SQLite `job_logs` in WAL mode.
    """

    def __init__(self, memory_ring_limit: int = 20000):
        self._lock = threading.Lock()
        self._seq = 0
        self._shutdown = False
        self._ring: dict[str, deque[LogEntry]] = defaultdict(lambda: deque(maxlen=memory_ring_limit))
        self._subscribers: dict[str, set[asyncio.Queue[LogEntry]]] = defaultdict(set)
        self._global_subscribers: set[asyncio.Queue[LogEntry]] = set()
        self._debug_throttle: dict[tuple[str, str], float] = {}

    def shutdown(self) -> None:
        self._shutdown = True

    def reset_shutdown(self) -> None:
        self._shutdown = False

    def record_and_publish(
        self,
        job_id: str,
        stage: str,
        level: str,
        message: str,
        payload: dict[str, Any] | None = None,
    ) -> LogEntry:
        now_utc = utc_now()
        ts = now_utc.strftime("%H:%M:%S")

        # 1. Persist to SQLite WAL database. DEBUG progress ticks fire
        # several times per second per job (thousands of rows that only the
        # 1.5s dashboard poll ever reads, and it only needs fresh gauges).
        # Persist at most one DEBUG row per 5s per (job, stage); everything
        # still flows through the live memory ring + subscriber fan-out
        # below untouched, and INFO+ keeps full durability for the audit
        # trail and checkpoint resume.
        entry_id = 0
        persist = True
        if level.upper() == "DEBUG":
            import time as _time

            key = (job_id, stage)
            now_mono = _time.monotonic()
            with self._lock:
                last = self._debug_throttle.get(key, 0.0)
                if now_mono - last < 5.0:
                    persist = False
                else:
                    self._debug_throttle[key] = now_mono
        if persist:
            try:
                with SessionLocal() as session:
                    log_row = JobLog(
                        job_id=job_id,
                        stage=stage,
                        level=level.upper(),
                        message=message,
                        payload_json=json.dumps(payload) if payload else None,
                        created_at=now_utc,
                    )
                    session.add(log_row)
                    session.commit()
                    entry_id = log_row.id
            except Exception:
                pass

        with self._lock:
            if not entry_id:
                self._seq += 1
                entry_id = self._seq
            else:
                self._seq = max(self._seq, entry_id)

            entry = LogEntry(
                id=entry_id,
                job_id=job_id,
                stage=stage,
                level=level.upper(),
                message=message,
                timestamp=ts,
                payload=payload,
            )
            self._ring[job_id].append(entry)

            # Fan out to async subscribers
            targets = list(self._subscribers[job_id]) + list(self._global_subscribers)
            for q in targets:
                try:
                    q.put_nowait(entry)
                except Exception:
                    pass

        return entry

    def get_recent_logs(self, job_id: str, limit: int = 200) -> list[LogEntry]:
        """Fetch historical logs from DB, falling back to memory ring."""
        try:
            with SessionLocal() as session:
                rows = session.scalars(
                    select(JobLog)
                    .where(JobLog.job_id == job_id)
                    .order_by(JobLog.id.desc())
                    .limit(limit)
                ).all()
                if rows:
                    return [
                        LogEntry(
                            id=r.id,
                            job_id=r.job_id,
                            stage=r.stage,
                            level=r.level,
                            message=r.message,
                            timestamp=r.created_at.strftime("%H:%M:%S") if r.created_at else "",
                            payload=json.loads(r.payload_json) if r.payload_json else None,
                        )
                        for r in reversed(rows)
                    ]
        except Exception:
            pass

        with self._lock:
            return list(self._ring[job_id])[-limit:]

    def get_logs_after(self, job_id: str, after_id: int, limit: int = 200) -> list[LogEntry]:
        """Fetch logs created with ID greater than after_id for cross-process live streaming."""
        try:
            with SessionLocal() as session:
                rows = session.scalars(
                    select(JobLog)
                    .where(JobLog.job_id == job_id, JobLog.id > after_id)
                    .order_by(JobLog.id.asc())
                    .limit(limit)
                ).all()
                if rows:
                    return [
                        LogEntry(
                            id=r.id,
                            job_id=r.job_id,
                            stage=r.stage,
                            level=r.level,
                            message=r.message,
                            timestamp=r.created_at.strftime("%H:%M:%S") if r.created_at else "",
                            payload=json.loads(r.payload_json) if r.payload_json else None,
                        )
                        for r in rows
                    ]
        except Exception:
            pass
        return []

    async def subscribe(
        self,
        job_id: str | None = None,
        include_history: bool = True,
    ) -> AsyncGenerator[LogEntry, None]:
        q: asyncio.Queue[LogEntry] = asyncio.Queue(maxsize=1000)

        with self._lock:
            if job_id:
                self._subscribers[job_id].add(q)
            else:
                self._global_subscribers.add(q)

        last_seen_id = 0
        last_yield_time = time.monotonic()
        try:
            if include_history and job_id:
                history = self.get_recent_logs(job_id, limit=200)
                for item in history:
                    if item.id > last_seen_id:
                        last_seen_id = item.id
                    yield item
                last_yield_time = time.monotonic()

            # Hybrid cross-process real-time loop:
            # 1. Drain in-process async queue
            # 2. Poll SQLite WAL for entries inserted by external worker process (sub-100ms latency)
            # 3. Emit periodic None keepalive when idle to prevent SSE socket timeouts
            # 4. Cycle stream every 120s to allow graceful re-handshakes and prevent zombie sockets
            loop_start = time.monotonic()
            while not self._shutdown and (time.monotonic() - loop_start < 120.0):
                has_yielded = False
                while not q.empty():
                    try:
                        entry = q.get_nowait()
                        if entry.id > last_seen_id:
                            last_seen_id = entry.id
                            yield entry
                            has_yielded = True
                    except asyncio.QueueEmpty:
                        break

                if job_id:
                    new_entries = self.get_logs_after(job_id, last_seen_id)
                    for item in new_entries:
                        if item.id > last_seen_id:
                            last_seen_id = item.id
                            yield item
                            has_yielded = True

                if has_yielded:
                    last_yield_time = time.monotonic()
                elif time.monotonic() - last_yield_time >= 4.0:
                    last_yield_time = time.monotonic()
                    yield None

                await asyncio.sleep(0.1)
        finally:
            with self._lock:
                if job_id:
                    self._subscribers[job_id].discard(q)
                else:
                    self._global_subscribers.discard(q)


log_broker = LogDistributor()


def register_broker_signals() -> None:
    """Ensure SIGINT and SIGTERM immediately flag broker shutdown so SSE connections close gracefully in <50ms on server reload."""
    try:
        orig_sigint = signal.getsignal(signal.SIGINT)
        orig_sigterm = signal.getsignal(signal.SIGTERM)

        def _sig_handler(sig: int, frame: Any) -> None:
            log_broker.shutdown()
            if sig == signal.SIGINT and callable(orig_sigint):
                orig_sigint(sig, frame)
            elif sig == signal.SIGTERM and callable(orig_sigterm):
                orig_sigterm(sig, frame)

        signal.signal(signal.SIGINT, _sig_handler)
        signal.signal(signal.SIGTERM, _sig_handler)
    except (ValueError, AttributeError):
        pass


register_broker_signals()

