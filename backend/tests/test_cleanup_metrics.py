import json

from app.tui.data import latest_metrics


def _entry(message, payload=None):
    return {
        "message": message,
        "payload_json": json.dumps(payload) if payload is not None else None,
    }


def test_latest_metrics_surfaces_cleanup_reclaim() -> None:
    logs = [
        _entry("[VIDEO] done", {"fps": 24.0}),
        _entry(
            "[CLEANUP] Reclaimed 4 intermediate file(s) (12800.0 MB).",
            {"cleanup_files": 4, "cleanup_mb": 12800.0},
        ),
    ]
    metrics = latest_metrics(logs)
    assert metrics["cleanup_files"] == 4
    assert metrics["cleanup_mb"] == 12800.0
    # Newest matching entry wins outright (no merging across entries).
    assert "fps" not in metrics


def test_latest_metrics_without_cleanup_keys_stays_quiet() -> None:
    metrics = latest_metrics([_entry("[VIDEO] done", {"fps": 24.0})])
    assert "cleanup_files" not in metrics
    assert "cleanup_mb" not in metrics
    assert latest_metrics([_entry("plain line")]) == {}
