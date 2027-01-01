"""Estimate remaining wall time on the actual VideoToolbox queue."""

import json
import math
from collections import defaultdict
from dataclasses import dataclass
from statistics import median

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import JobLog


def historical_fps(session: Session) -> dict[str, float]:
    """Completed, uninterrupted attempts only. A cache hit is not encoder speed."""
    if not isinstance(session, Session):
        return {}
    rows = session.scalars(
        select(JobLog.payload_json)
        .where(JobLog.stage == "VIDEO", JobLog.message.like("%Completed transcode:%"))
        .order_by(JobLog.id.desc())
        .limit(180)
    )
    buckets = defaultdict(list)
    for raw in rows:
        try:
            data = json.loads(raw)
            speed = float(data["wall_fps"])
            key = data["cost_profile"]
            if 1 < speed < 1000 and isinstance(key, str) and len(buckets[key]) < 7:
                buckets[key].append(speed)
        except (TypeError, ValueError, KeyError):
            continue
    return {k: median(v) for k, v in buckets.items()}


@dataclass
class EncodeClock:
    profile: str
    lanes: int
    frames: float
    prior: float
    started: float | None = None
    resumed: float = 0.0
    fraction: float = 0.0
    phase: str = "queued"
    phase_start: float = 0.0
    extra: float = 0.0
    solo_prior: float = 0.0
    solo_at: float | None = None
    solo_fraction: float = 0.0

    @classmethod
    def plan(cls, row, seconds, fps, slots, history):
        lanes = 1 if row.width > 1920 or row.height > 1080 else slots
        key = f"{row.codec}:{row.width}x{row.height}:{lanes}"
        # Approximate M2 rates including source reads and hardware contention.
        # Never transfer an HD chunk's instantaneous rate to queued UHD work.
        pixels = row.width * row.height / 2_073_600
        wall_fps = (115 if row.codec == "h264" else 90) / (
            (1 + 0.22 * pixels) * (1 + 0.55 * (lanes - 1))
        )
        frames = seconds * fps
        solo_key = f"{row.codec}:{row.width}x{row.height}:1"
        solo_rate = history.get(solo_key, wall_fps * (1 + 0.55 * (lanes - 1)))
        return cls(
            key,
            lanes,
            frames,
            max(1, frames / history.get(key, wall_fps)),
            solo_prior=frames / solo_rate,
        )

    def observe(self, now: float, fraction: float, phase="encode", resumed=False):
        if self.started is None:
            self.started = self.phase_start = now
        if phase != self.phase:
            if self.phase in {"verify", "concat"}:
                self.extra += now - self.phase_start
            self.phase_start = now
            self.phase = phase
        self.fraction = max(self.fraction, min(0.995, fraction))
        if resumed:
            self.resumed = self.fraction
            self.started = now

    def remaining(self, now: float) -> float:
        if self.fraction == 1:
            return 0
        prior = self.prior
        done = self.fraction - self.resumed
        started = self.started
        if self.solo_at is not None:
            started = self.solo_at
            prior = self.solo_prior
            done = self.fraction - self.solo_fraction
        if started is not None and done > 0:
            elapsed = now - started
            # An early chunk, a verification retry, and a stream-copy join
            # cannot instantly reset the estimate for an entire rendition.
            confidence = min(1, elapsed / 120, done * 12)
            observed = min(prior * 5, max(prior / 5, elapsed / done))
            prior += confidence * (observed - prior)
        return max(1, prior * (1 - self.fraction))

    def finish(self, now: float) -> dict:
        self.observe(now, 1, "done")
        self.fraction = 1
        elapsed = now - self.started
        sample_time = elapsed if self.solo_at is None else self.solo_at - self.started
        sample_frames = self.frames * (1 if self.solo_at is None else self.solo_fraction)
        return {
            "cost_profile": self.profile,
            "wall_fps": round(sample_frames / sample_time, 3)
            if not self.resumed and sample_time >= 30
            else None,
            "wall_seconds": round(elapsed, 2),
            "verification_and_join_seconds": round(self.extra, 2),
        }


def queue_eta(clocks: list[EncodeClock], slots: int, now: float) -> int:
    # Submission order matches the pool. Finish the HD queue before starting
    # exclusive jobs. Two incomplete lanes cannot be averaged into one.
    lanes = [0.0] * slots
    serial = 0.0
    shared = [c for c in clocks if c.lanes > 1 and c.fraction < 1]
    # Once the other HD encode finishes, the remaining encode has the
    # engine to itself. Measure the new rate from this transition onward.
    if len(shared) == 1:
        last = shared[0]
        if last.solo_at is None and last.started is not None and last.solo_prior:
            last.solo_at, last.solo_fraction = now, last.fraction
    for clock in clocks:
        left = clock.remaining(now)
        if clock.lanes == 1:
            serial += left
        else:
            lanes[lanes.index(min(lanes))] += left
    parallel = max(lanes)
    if len(shared) >= 2 and slots == 2:
        # The tail after the other lane drains also runs without contention.
        tail = parallel - min(lanes)
        parallel -= tail * (1 - 1 / 1.55)
    return math.ceil(parallel + serial)
