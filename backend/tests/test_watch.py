from pathlib import Path

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api import watch as watch_api
from app.db import Asset, Base, PlaybackTelemetry, WatchProgress


@pytest.fixture
def session_factory(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'db.sqlite'}")
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    with factory() as session:
        session.add(Asset(id="asset-1", title="Test", state="READY", duration_seconds=120.0))
        session.commit()
    return factory


def test_watch_progress_isolated_by_user_and_resumes(session_factory, monkeypatch) -> None:
    monkeypatch.setattr(watch_api, "SessionLocal", session_factory)

    first = watch_api.save_watch_progress(
        "asset-1",
        watch_api.WatchProgressRequest(position_seconds=40.0, duration_seconds=120.0),
        "viewer-a",
    )
    second = watch_api.save_watch_progress(
        "asset-1",
        watch_api.WatchProgressRequest(position_seconds=80.0, duration_seconds=120.0),
        "viewer-b",
    )

    assert first.position_seconds == 40.0
    assert second.position_seconds == 80.0
    assert watch_api.get_watch_progress("asset-1", "viewer-a").position_seconds == 40.0
    assert watch_api.get_watch_progress("asset-1", "viewer-b").position_seconds == 80.0

    with session_factory() as session:
        assert session.query(WatchProgress).count() == 2


def test_watch_progress_clamps_completion_and_rejects_far_future_position(
    session_factory, monkeypatch
) -> None:
    monkeypatch.setattr(watch_api, "SessionLocal", session_factory)

    completed = watch_api.save_watch_progress(
        "asset-1",
        watch_api.WatchProgressRequest(position_seconds=119.5, duration_seconds=120.0),
        "viewer-a",
    )
    assert completed.completed is True
    assert completed.position_seconds == 119.5

    with pytest.raises(HTTPException) as exc_info:
        watch_api.save_watch_progress(
            "asset-1",
            watch_api.WatchProgressRequest(position_seconds=122.0, duration_seconds=120.0),
            "viewer-a",
        )
    assert exc_info.value.status_code == 422


def test_explicit_in_progress_clears_stale_completion(session_factory, monkeypatch) -> None:
    """Remove→Undo must restore the rail: completed:false + a real position
    unsets the latch instead of OR-ing history forward forever."""
    monkeypatch.setattr(watch_api, "SessionLocal", session_factory)

    done = watch_api.save_watch_progress(
        "asset-1",
        watch_api.WatchProgressRequest(
            position_seconds=0.0, duration_seconds=120.0, completed=True
        ),
        "viewer-a",
    )
    assert done.completed is True
    assert watch_api.list_continue_watching("viewer-a") == []

    restored = watch_api.save_watch_progress(
        "asset-1",
        watch_api.WatchProgressRequest(
            position_seconds=80.0, duration_seconds=120.0, completed=False
        ),
        "viewer-a",
    )
    assert restored.completed is False
    listed = watch_api.list_continue_watching("viewer-a")
    assert [row.asset_id for row in listed] == ["asset-1"]


def test_watch_requires_user_identity(session_factory, monkeypatch) -> None:
    monkeypatch.setattr(watch_api, "SessionLocal", session_factory)

    with pytest.raises(HTTPException) as exc_info:
        watch_api.get_watch_progress("asset-1", None)
    assert exc_info.value.status_code == 400


def test_watch_telemetry_is_append_only_and_scoped(session_factory, monkeypatch) -> None:
    monkeypatch.setattr(watch_api, "SessionLocal", session_factory)

    watch_api.record_watch_telemetry(
        "asset-1",
        watch_api.WatchTelemetryRequest(
            session_id="session-a",
            event="play",
            position_seconds=2.5,
            payload={"family": "h264-sdr"},
        ),
        "viewer-a",
    )
    watch_api.record_watch_telemetry(
        "asset-1",
        watch_api.WatchTelemetryRequest(
            session_id="session-b",
            event="pause",
            position_seconds=8.0,
        ),
        "viewer-b",
    )

    with session_factory() as session:
        rows = session.query(PlaybackTelemetry).order_by(PlaybackTelemetry.session_id).all()
        assert len(rows) == 2
        assert rows[0].user_id == "viewer-a"
        assert rows[0].payload_json == '{"family":"h264-sdr"}'
        assert rows[1].user_id == "viewer-b"


def test_is_story_complete_legacy_without_credits_marking() -> None:
    rule = watch_api.is_story_complete
    # Unmarked titles keep the legacy positional rule.
    assert rule(position_seconds=10.0, duration_seconds=100.0, ended=False, credits_start_seconds=None, has_post_credits=False) is False
    assert rule(position_seconds=96.0, duration_seconds=100.0, ended=False, credits_start_seconds=None, has_post_credits=False) is True
    assert rule(position_seconds=85.0, duration_seconds=100.0, ended=False, credits_start_seconds=None, has_post_credits=False) is True
    assert rule(position_seconds=50.0, duration_seconds=100.0, ended=True, credits_start_seconds=None, has_post_credits=False) is True


def test_is_story_complete_credits_without_post_credits() -> None:
    rule = watch_api.is_story_complete
    # Reaching the marked credits start completes a normal movie.
    assert rule(position_seconds=5871.0, duration_seconds=6362.0, ended=False, credits_start_seconds=5871.25, has_post_credits=False) is False
    assert rule(position_seconds=5871.25, duration_seconds=6362.0, ended=False, credits_start_seconds=5871.25, has_post_credits=False) is True
    assert rule(position_seconds=6000.0, duration_seconds=6362.0, ended=False, credits_start_seconds=5871.25, has_post_credits=False) is True


def test_is_story_complete_post_credits_stays_resumable() -> None:
    rule = watch_api.is_story_complete
    # Marvel case: parked mid-credits with a stinger ahead never completes.
    assert rule(position_seconds=6000.0, duration_seconds=6362.0, ended=False, credits_start_seconds=5871.25, has_post_credits=True) is False
    assert rule(position_seconds=6360.0, duration_seconds=6362.0, ended=False, credits_start_seconds=5871.25, has_post_credits=True) is False
    # Only the true timeline end (or player ended) completes it.
    assert rule(position_seconds=6361.5, duration_seconds=6362.0, ended=False, credits_start_seconds=5871.25, has_post_credits=True) is True
    assert rule(position_seconds=6000.0, duration_seconds=6362.0, ended=True, credits_start_seconds=5871.25, has_post_credits=True) is True


def test_is_story_complete_stinger_end_rips_title_out() -> None:
    rule = watch_api.is_story_complete
    stingers = [{"start_seconds": 5999.0, "end_seconds": 6100.0}]
    # Inside the stinger: stays resumable.
    assert rule(position_seconds=6045.0, duration_seconds=6362.0, ended=False, credits_start_seconds=5871.25, has_post_credits=True, stingers=stingers) is False
    # Past the stinger end with trailing credits left: completed anyway.
    assert rule(position_seconds=6100.0, duration_seconds=6362.0, ended=False, credits_start_seconds=5871.25, has_post_credits=True, stingers=stingers) is True
    assert rule(position_seconds=6200.0, duration_seconds=6362.0, ended=False, credits_start_seconds=5871.25, has_post_credits=True, stingers=stingers) is True
    # Open-ended stinger falls back to the timeline-end rule.
    open_ended = [{"start_seconds": 5999.0, "end_seconds": None}]
    assert rule(position_seconds=6100.0, duration_seconds=6362.0, ended=False, credits_start_seconds=5871.25, has_post_credits=True, stingers=open_ended) is False
    assert rule(position_seconds=6361.5, duration_seconds=6362.0, ended=False, credits_start_seconds=5871.25, has_post_credits=True, stingers=open_ended) is True
