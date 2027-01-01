"""Job progress uses fixed per-attempt weights so a changing speed cannot rewind it."""
from __future__ import annotations

import math
from dataclasses import dataclass

# Relative cold-start costs. Measured active time takes over on subsequent jobs.
_COST = dict(VIDEO=175, QUALITY_SEARCH=9, SCENES=6, COMPLEXITY=7, TRICKPLAY=1.5,
             THUMBNAILS=6, SUBTITLES=2, AUDIO_DELIVERY=2, PACKAGE=1, QC=1,
             BROWSER_QUALIFICATION=0.15, PUBLISH=1, MANIFESTS=0.15)
SCALED = frozenset(_COST) - {"BROWSER_QUALIFICATION", "QUALITY_SEARCH", "QC"}
# Even a very short excerpt needs complete search, package QC and browser
# passes. Their costs depend more on sample count than movie length.
_SAMPLE_COST = {"QUALITY_SEARCH": 90, "QC": 22, "BROWSER_QUALIFICATION": 4}


def weights_for(stages, history: dict[str, float], seconds: float | None) -> dict[str, float]:
    unit = max(0.1, (seconds or 3600) / 100)
    weights = {}
    for row in stages:
        prior = max(0.1, _COST.get(row.stage, 0.04) * unit, _SAMPLE_COST.get(row.stage, 0))
        measured = history.get(row.stage)
        weights[row.stage] = (min(prior * 4, max(prior / 4, measured))
                              if measured else prior)
    return weights


def progress(stages, weights) -> float:
    total = sum(weights.values())
    done = sum(weights[row.stage] * (100 if row.status == "COMPLETED" else
               row.progress_percent if row.status == "RUNNING" else 0) for row in stages)
    return min(99.9, round(done / total, 2)) if total else 0.0


@dataclass
class Remaining:
    future: float
    estimate: float | None = None
    last: float = 0.0

    def update(self, elapsed: float, pct: float, hint: object = None) -> int | None:
        try:
            eta = float(hint)
        except (ValueError, TypeError):
            eta = 0.0
        if pct >= 100:
            return max(1, math.ceil(self.future))
        if not (math.isfinite(eta) and eta > 0):
            if elapsed < 3 or pct < 1:
                return None if self.estimate is None else math.ceil(self.estimate + self.future)
            eta = elapsed * (100 - pct) / pct
        delta = max(0.0, elapsed - self.last)
        self.last = elapsed
        if self.estimate is None:
            self.estimate = eta
        else:
            previous = max(0.0, self.estimate - delta)
            self.estimate = previous + (eta - previous) * (1 - math.exp(-delta / 12))
        return max(1, math.ceil(self.estimate + self.future))
