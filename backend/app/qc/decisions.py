"""Keep bitrate-search exceptions separate from measurements of packaged video."""

from math import isfinite


def _score(value: float) -> float:
    if type(value) not in (float, int) or not isfinite(value) or not 0 <= value <= 100:
        raise ValueError("Missing or invalid VMAF measurement")
    return value


def decide(target: float, search: dict, checks: list, windows: list, recheck: dict) -> dict:
    if not windows or _score(target) <= 0:
        raise ValueError("Packaged video needs a target and at least one final sample")
    missed = _score(search["score"]) < target
    if missed and search.get("at_limit_below_target") is not True:
        raise ValueError("Below-target search has no bitrate-limit evidence")
    chunk_miss = any(_score(item["score"]) < target for item in checks)
    worst = min(_score(window["score"]) for window in windows)
    final = "met" if worst >= target else "holdout_miss"
    if not abs(recheck["timestamp"] - search["timestamp"]) <= 0.05:
        raise ValueError("Packaged recheck does not match the search window")
    repeated = _score(recheck["score"])
    # An exhausted cap applies only to that shot, and never excuses a
    # regression there or a different failure in the independent samples.
    regression = repeated < min(target, search["score"])
    status = "cap_miss" if missed or chunk_miss else "met"
    if regression:
        status = "recheck_miss"
    if final != "met":
        status = final
    return {
        "search_status": "cap_miss" if missed else "met",
        "chunk_status": "miss" if chunk_miss else "met" if checks else "unmeasured",
        "packaged_status": final,
        "recheck_status": "miss" if regression else "met" if repeated >= target else "cap_miss",
        "status": status,
        "score": repeated if status == "recheck_miss" else worst,
    }


def verified_samples(report: dict, videos) -> bool:
    """Recompute the decision before publish, including after a worker restart."""
    rows = report.get("video_renditions")
    if not isinstance(rows, list) or not rows or len(rows) != len(videos):
        return False
    pending = {(v.codec, v.width, v.height) for v in videos}
    try:
        for row in rows:
            pending.remove((row["codec"], row["width"], row["height"]))
            verdict = decide(
                row["target"],
                row["search_window"],
                row["chunk_checks"],
                row["windows"],
                row["search_recheck"],
            )
            if verdict["status"] not in {"met", "cap_miss"} or any(
                row.get(k) != v for k, v in verdict.items()
            ):
                return False
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
        return False
    return not pending
