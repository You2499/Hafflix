from __future__ import annotations

import json
from datetime import UTC, datetime
from uuid import uuid4

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.db import Asset, PlaybackTelemetry, SessionLocal, WatchProgress, utc_now

router = APIRouter(prefix="/api/v3/watch", tags=["watch"])


class WatchProgressRequest(BaseModel):
    position_seconds: float = Field(ge=0)
    duration_seconds: float = Field(gt=0)
    completed: bool = False

    @field_validator("position_seconds", "duration_seconds")
    @classmethod
    def finite_number(cls, value: float) -> float:
        if value != value or value in (float("inf"), float("-inf")):
            raise ValueError("watch timing values must be finite")
        return value


class WatchProgressResponse(BaseModel):
    asset_id: str
    position_seconds: float
    duration_seconds: float
    completed: bool
    updated_at: datetime


class WatchTelemetryRequest(BaseModel):
    session_id: str = Field(min_length=1, max_length=64)
    event: str = Field(min_length=1, max_length=64)
    position_seconds: float | None = Field(default=None, ge=0)
    payload: dict[str, object] = Field(default_factory=dict)

    @field_validator("position_seconds")
    @classmethod
    def finite_position(cls, value: float | None) -> float | None:
        if value is not None and (
            value != value or value in (float("inf"), float("-inf"))
        ):
            raise ValueError("position_seconds must be finite")
        return value


def _user_id(value: str | None) -> str:
    if value is None or not value.strip() or len(value) > 64:
        raise HTTPException(
            status_code=400,
            detail="X-User-ID must be a non-empty value up to 64 characters",
        )
    return value.strip()


def _asset_or_404(session, asset_id: str) -> Asset:
    asset = session.scalar(select(Asset).where(Asset.id == asset_id))
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    if asset.state != "READY":
        raise HTTPException(status_code=409, detail="Asset is not yet playable")
    return asset


def _asset_stingers(asset: Asset) -> list[dict[str, float | None]]:
    """Stinger spans for the completion rule (start required, end optional)."""
    import json

    try:
        raw = json.loads(asset.post_credit_stingers_json or "[]")
    except (ValueError, TypeError):
        return []
    if not isinstance(raw, list):
        return []
    spans: list[dict[str, float | None]] = []
    for item in raw:
        if isinstance(item, (int, float)) and float(item) >= 0:
            spans.append({"start_seconds": float(item), "end_seconds": None})
        elif isinstance(item, dict) and isinstance(item.get("start_seconds"), (int, float)):
            start = float(item["start_seconds"])
            end = item.get("end_seconds")
            if start >= 0:
                spans.append({
                    "start_seconds": start,
                    "end_seconds": float(end) if isinstance(end, (int, float)) and float(end) >= 0 else None,
                })
    return sorted(spans, key=lambda row: row["start_seconds"])


def is_story_complete(
    *,
    position_seconds: float,
    duration_seconds: float,
    ended: bool,
    credits_start_seconds: float | None,
    has_post_credits: bool,
    stingers: list[dict[str, float | None]] | None = None,
) -> bool:
    """Credit-aware completion shared by the save and list endpoints.

    - Player-reported `ended` always completes.
    - Credits marked, no post-credits: reaching credits_start completes.
    - Credits marked + stingers: completion keys off the LAST stinger end —
      closing past a watched stinger rips the title out even with trailing
      credits left; an open-ended stinger behaves like the timeline-end
      rule. Parking mid-credits with a stinger ahead never completes.
    - Unmarked titles keep the legacy positional rule (95% / 30s tail).
    """
    if ended:
        return True
    if duration_seconds <= 0 or position_seconds < 0:
        return False
    if credits_start_seconds is not None and credits_start_seconds >= 0:
        if has_post_credits:
            tail = max(duration_seconds - 1.0, 0.0)
            ends = [
                row["end_seconds"]
                if isinstance(row.get("end_seconds"), (int, float))
                else tail
                for row in (stingers or [])
                if isinstance(row.get("start_seconds"), (int, float))
            ]
            last_end = max(ends) if ends else tail
            return position_seconds >= last_end
        return position_seconds >= credits_start_seconds
    fraction = position_seconds / duration_seconds
    remaining = duration_seconds - position_seconds
    return fraction >= 0.95 or remaining < 30.0


@router.get("/continue/list", response_model=list[WatchProgressResponse])
def list_continue_watching(
    x_user_id: str | None = Header(default=None),
) -> list[WatchProgressResponse]:
    """Resumable titles for the viewer: started, unfinished, with position.

    Eligibility mirrors the player (position >30s, not within 30s of the
    end, not completed). One request feeds the Continue Watching rail —
    no per-card fetching. Only READY assets are returned.
    """
    user_id = _user_id(x_user_id)
    with SessionLocal() as session:
        rows = list(
            session.scalars(
                select(WatchProgress)
                .join(Asset, Asset.id == WatchProgress.asset_id)
                .where(
                    WatchProgress.user_id == user_id,
                    WatchProgress.completed.is_(False),
                    WatchProgress.position_seconds > 30.0,
                    Asset.state == "READY",
                )
                .order_by(WatchProgress.updated_at.desc())
            )
        )
        result: list[WatchProgressResponse] = []
        for progress in rows:
            asset = session.get(Asset, progress.asset_id)
            if asset is None or asset.state != "READY":
                continue
            if asset.credits_start_seconds is not None:
                # Credit-marked titles use story completion (a Marvel title
                # parked mid-credits stays resumable); unmarked titles keep
                # the exact legacy filters below, unchanged.
                if is_story_complete(
                    position_seconds=progress.position_seconds,
                    duration_seconds=progress.duration_seconds,
                    ended=progress.completed,
                    credits_start_seconds=asset.credits_start_seconds,
                    has_post_credits=bool(asset.has_post_credits),
                    stingers=_asset_stingers(asset),
                ):
                    continue
                result.append(
                    WatchProgressResponse(
                        asset_id=progress.asset_id,
                        position_seconds=progress.position_seconds,
                        duration_seconds=progress.duration_seconds,
                        completed=progress.completed,
                        updated_at=progress.updated_at,
                    )
                )
                continue
            remaining = progress.duration_seconds - progress.position_seconds
            if progress.duration_seconds > 0 and remaining < 30.0:
                continue
            result.append(
                WatchProgressResponse(
                    asset_id=progress.asset_id,
                    position_seconds=progress.position_seconds,
                    duration_seconds=progress.duration_seconds,
                    completed=progress.completed,
                    updated_at=progress.updated_at,
                )
            )
        return result


@router.get("/{asset_id}", response_model=WatchProgressResponse)
def get_watch_progress(
    asset_id: str,
    x_user_id: str | None = Header(default=None),
) -> WatchProgressResponse:
    user_id = _user_id(x_user_id)
    with SessionLocal() as session:
        _asset_or_404(session, asset_id)
        progress = session.scalar(
            select(WatchProgress).where(
                WatchProgress.user_id == user_id,
                WatchProgress.asset_id == asset_id,
            )
        )
        if progress is None:
            return WatchProgressResponse(
                asset_id=asset_id,
                position_seconds=0.0,
                duration_seconds=0.0,
                completed=False,
                updated_at=utc_now(),
            )
        return WatchProgressResponse(
            asset_id=asset_id,
            position_seconds=progress.position_seconds,
            duration_seconds=progress.duration_seconds,
            completed=progress.completed,
            updated_at=progress.updated_at,
        )


@router.put("/{asset_id}", response_model=WatchProgressResponse)
def save_watch_progress(
    asset_id: str,
    request: WatchProgressRequest,
    x_user_id: str | None = Header(default=None),
) -> WatchProgressResponse:
    user_id = _user_id(x_user_id)
    with SessionLocal() as session:
        asset = _asset_or_404(session, asset_id)
        duration = asset.duration_seconds or request.duration_seconds
        if duration <= 0:
            raise HTTPException(status_code=409, detail="Asset duration is unavailable")
        if request.position_seconds > duration + 1.0:
            raise HTTPException(
                status_code=422,
                detail="position_seconds exceeds asset duration",
            )
        position = min(request.position_seconds, duration)

        progress = session.scalar(
            select(WatchProgress).where(
                WatchProgress.user_id == user_id,
                WatchProgress.asset_id == asset_id,
            )
        )
        # Completion reflects the latest truthful report — never an OR over
        # history. A sticky latch made Remove→Undo (completed:false + the
        # real position) a lie: the rail stayed hidden forever with a toast
        # claiming restoration. Credit-marked titles use story completion;
        # unmarked titles keep the exact legacy tail rule, unchanged.
        if asset.credits_start_seconds is not None:
            completed = request.completed or is_story_complete(
                position_seconds=position,
                duration_seconds=duration,
                ended=False,
                credits_start_seconds=asset.credits_start_seconds,
                has_post_credits=bool(asset.has_post_credits),
                stingers=_asset_stingers(asset),
            )
        else:
            completed = request.completed or position >= max(duration - 1.0, 0.0)
        if progress is None:
            progress = WatchProgress(
                id=uuid4().hex,
                user_id=user_id,
                asset_id=asset_id,
            )
            session.add(progress)
        progress.position_seconds = position
        progress.duration_seconds = duration
        progress.completed = completed
        progress.updated_at = utc_now()
        try:
            session.commit()
        except IntegrityError:
            # Lost a concurrent-insert race on (user_id, asset_id): re-read
            # the winner and apply our update onto it.
            session.rollback()
            progress = session.scalar(
                select(WatchProgress).where(
                    WatchProgress.user_id == user_id,
                    WatchProgress.asset_id == asset_id,
                )
            )
            if progress is None:
                raise
            progress.position_seconds = position
            progress.duration_seconds = duration
            progress.completed = completed
            progress.updated_at = utc_now()
            session.commit()
        return WatchProgressResponse(
            asset_id=asset_id,
            position_seconds=progress.position_seconds,
            duration_seconds=progress.duration_seconds,
            completed=progress.completed,
            updated_at=progress.updated_at,
        )


@router.post("/{asset_id}/telemetry", status_code=204)
def record_watch_telemetry(
    asset_id: str,
    request: WatchTelemetryRequest,
    x_user_id: str | None = Header(default=None),
) -> None:
    user_id = _user_id(x_user_id)
    with SessionLocal() as session:
        _asset_or_404(session, asset_id)
        session.add(
            PlaybackTelemetry(
                id=uuid4().hex,
                user_id=user_id,
                asset_id=asset_id,
                session_id=request.session_id,
                event=request.event,
                position_seconds=request.position_seconds,
                payload_json=json.dumps(
                    request.payload,
                    separators=(",", ":"),
                    sort_keys=True,
                ),
                created_at=datetime.now(UTC),
            )
        )
        session.commit()
