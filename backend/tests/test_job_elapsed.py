from datetime import UTC, datetime, timedelta

from app.tui.data import _parse_stamp, format_job_elapsed


def _job(created_at, status="RUNNING", updated_at=None):
    return {"created_at": created_at, "status": status, "updated_at": updated_at}


def test_matches_api_semantics_for_running_job() -> None:
    start = datetime(2026, 9, 28, 10, 0, 0, tzinfo=UTC)
    now = start + timedelta(hours=3, minutes=5, seconds=9)
    assert format_job_elapsed(_job(start), now=now) == "3h 05m"


def test_terminal_states_freeze_at_end_stamp() -> None:
    start = datetime(2026, 9, 28, 10, 0, 0, tzinfo=UTC)
    end = start + timedelta(hours=4, minutes=1)
    later = end + timedelta(hours=9)
    for status in ("COMPLETED", "FAILED", "CANCELLED"):
        assert format_job_elapsed(_job(start, status, end), now=later) == "4h 01m"


def test_running_job_ignores_stale_end_stamp() -> None:
    start = datetime(2026, 9, 28, 10, 0, 0, tzinfo=UTC)
    now = start + timedelta(minutes=42)
    assert format_job_elapsed(_job(start, "RUNNING", start), now=now) == "42m 00s"


def test_parses_every_stored_shape() -> None:
    now = datetime(2026, 9, 28, 11, 0, 0, tzinfo=UTC)
    assert format_job_elapsed(_job("2026-09-28 10:00:00"), now=now) == "1h 00m"
    assert format_job_elapsed(_job("2026-09-28T10:00:00Z"), now=now) == "1h 00m"
    assert format_job_elapsed(_job("2026-09-28T10:00:00+00:00"), now=now) == "1h 00m"
    epoch = int(datetime(2026, 9, 28, 10, 0, 0, tzinfo=UTC).timestamp())
    assert format_job_elapsed(_job(epoch), now=now) == "1h 00m"
    assert format_job_elapsed(_job(epoch * 1000), now=now) == "1h 00m"
    assert format_job_elapsed(_job(None), now=now) == "--"
    assert format_job_elapsed(_job("not-a-time"), now=now) == "--"


def test_future_start_clamps_to_zero() -> None:
    now = datetime(2026, 9, 28, 10, 0, 0, tzinfo=UTC)
    assert format_job_elapsed(_job(now + timedelta(minutes=5)), now=now) == "0s"


def test_parse_stamp_rejects_junk() -> None:
    assert _parse_stamp(None) is None
    assert _parse_stamp("") is None
    assert _parse_stamp("garbage") is None
    assert _parse_stamp(-5) is None
    parsed = _parse_stamp("2026-09-28 10:00:00")
    assert parsed is not None and parsed.tzinfo is not None
