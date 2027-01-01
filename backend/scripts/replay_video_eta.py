"""Replay a past VIDEO stage without encoding. Run in backend with PYTHONPATH=."""

import argparse
import json
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from statistics import median
from types import SimpleNamespace

from app.worker.progress import Remaining, weights_for
from app.worker.video_eta import EncodeClock, queue_eta


def replay(db, job, trace, slots):
    db.row_factory = sqlite3.Row
    rows = db.execute(
        """
        SELECT codec,width,height,fps,duration_seconds FROM video_renditions v
        JOIN processing_jobs j ON j.asset_version_id=v.asset_version_id
        JOIN assets a ON j.asset_id=a.id WHERE j.id=? ORDER BY width*height,codec
    """,
        (job,),
    ).fetchall()
    clocks = {
        f"{r['codec'].upper()} {r['width']}x{r['height']}": EncodeClock.plan(
            SimpleNamespace(**r), r["duration_seconds"], r["fps"], slots, {}
        )
        for r in rows
    }
    duration = rows[0]["duration_seconds"]
    stages = db.execute(
        "SELECT stage,started_at,finished_at FROM job_stages WHERE job_id=?", (job,)
    ).fetchall()
    times = {
        r["stage"]: (
            datetime.fromisoformat(r["started_at"]),
            datetime.fromisoformat(r["finished_at"]),
        )
        for r in stages
    }
    start, end = times["VIDEO"]
    finished = times["CLEANUP"][1]
    # No later stage timings or learned speeds from this run in the predictor.
    future = [SimpleNamespace(stage=k) for k, (a, _) in times.items() if a >= end]
    smooth = Remaining(sum(weights_for(future, {}, duration).values()))
    events = iter(
        db.execute(
            """
        SELECT created_at,message,payload_json FROM job_logs
        WHERE job_id=? AND stage='VIDEO' AND created_at BETWEEN ? AND ?
        AND (message LIKE '%Completed transcode:%' OR message LIKE '%Time:%')
        ORDER BY created_at
    """,
            (job, str(start), str(end)),
        )
    )
    event = next(events, None)
    samples = []
    for line in trace.read_text().splitlines():
        point = json.loads(line)
        now = datetime.fromisoformat(point["utc"]).astimezone(UTC).replace(tzinfo=None)
        if not start <= now <= end or point["stage"] != "VIDEO" or point["eta"] is None:
            continue
        while event and (stamp := datetime.fromisoformat(event["created_at"])) <= now:
            data = json.loads(event["payload_json"])
            clock = clocks[data["rendition"]]
            elapsed = (stamp - start).total_seconds()
            if "Completed transcode:" in event["message"]:
                clock.finish(elapsed)
            elif clock.fraction < 1:
                clock.observe(elapsed, data["rendition_percent"] / 100)
            event = next(events, None)
        elapsed = (now - start).total_seconds()
        hint = queue_eta(list(clocks.values()), slots, elapsed)
        predicted = smooth.update(elapsed, point["stage_pct"], hint)
        actual = (finished - now).total_seconds()
        samples.append((point["progress_pct"], point["eta"], predicted, actual))
    print(
        "Video-stage snapshots:",
        len(samples),
        "nearest halfway:",
        min(samples, key=lambda s: abs(s[0] - 50)),
    )
    for index, name in [(1, "original"), (2, "replay")]:
        errors = sorted(abs(row[index] - row[3]) for row in samples)
        print(
            name,
            "absolute errors (seconds), median",
            round(median(errors)),
            "p90",
            round(errors[int(0.9 * len(errors))]),
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("job")
    parser.add_argument("trace", type=Path)
    parser.add_argument("--slots", type=int, default=2)
    args = parser.parse_args()
    with closing(sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        replay(db, args.job, args.trace, args.slots)
