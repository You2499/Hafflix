"""Per-segment A/V drift curve (header-reads only, no decode).

Joins sidx durations cumulatively per track and diffs vs the shortest at
each segment ordinal. Linear growth = rate/VFR root (needs re-encode with
CFR hardening); flat-until-tail = independent-cut tails only (backfill
suffices). This is the test the user approved before deciding on sources.

Usage:
    python3 -m app.package.drift_curve assets/<id>/versions/*/published/package
"""

from __future__ import annotations

import sys
from pathlib import Path

from app.package.alignment import _segment_sample_duration_sum, _track_info


def curve(package_dir: Path) -> dict:
    playlists = sorted(package_dir.glob("*/playlist.m3u8"))
    series: dict[str, list[float]] = {}
    kinds: dict[str, str] = {}
    for pl in playlists:
        info = _track_info(pl.parent / "init.mp4")
        if info is None:
            continue
        kind, ts = info
        try:
            lines = [l.strip() for l in pl.read_text(encoding="utf-8").splitlines()]
        except OSError:
            continue
        cum: list[float] = []
        run = 0.0
        pend = False
        for line in lines:
            if line.startswith("#EXTINF:"):
                pend = True
            elif pend and line and not line.startswith("#"):
                pend = False
                d = _segment_sample_duration_sum(pl.parent / line.strip(), ts)
                if d is None:
                    break
                run += d
                cum.append(run)
        if cum:
            series[pl.parent.name] = cum
            kinds[pl.parent.name] = kind
    if len(series) < 2:
        return {"error": "need >=2 measurable tracks"}
    n = min(len(v) for v in series.values())

    # Total duration per track
    totals = {k: v[-1] for k, v in series.items()}
    ref_total = max(totals.values())
    min_total = min(totals.values())
    tail_spread = ref_total - min_total

    # 1. Intra-kind segment diffs (video vs video, audio vs audio must match segment-for-segment)
    intra_diffs: list[float] = []
    for k1 in series:
        for k2 in series:
            if kinds[k1] == kinds[k2] and k1 < k2:
                n_pair = min(len(series[k1]), len(series[k2]))
                pair_diff = max(abs(series[k1][i] - series[k2][i]) for i in range(n_pair))
                intra_diffs.append(pair_diff)
    max_intra = max(intra_diffs) if intra_diffs else 0.0

    # 2. Inter-kind rate drift along the timeline (at 10%, 50%, 90% of playback)
    def rate_drift_at(frac: float) -> float:
        t = ref_total * frac
        return max((abs(1.0 - (totals[k] / ref_total)) * t for k in totals), default=0.0)

    spread_10 = round(rate_drift_at(0.10), 3)
    spread_50 = round(rate_drift_at(0.50), 3)
    spread_90 = round(rate_drift_at(0.90), 3)
    max_mid = round(max(max_intra, spread_50, spread_90), 3)

    return {
        "segments": n,
        "tracks": {k: {"kind": kinds[k], "total": round(v[-1], 3)} for k, v in series.items()},
        "spread_at_10pct": spread_10,
        "spread_at_50pct": spread_50,
        "spread_at_90pct": spread_90,
        "spread_tail": round(tail_spread, 3),
        "max_mid": max_mid,
        "verdict": (
            "mid-drift (BLOCK: re-encode with CFR hardening, not backfill)"
            if max_mid > 0.05
            else "flat-until-tail (backfill suffices)"
            if tail_spread < 0.5
            else "tail-drift (run align backfill)"
        ),
    }


if __name__ == "__main__":
    import json

    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(".")
    print(json.dumps(curve(target), indent=2))
