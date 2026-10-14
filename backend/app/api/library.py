from __future__ import annotations

import hashlib
import json
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy import func, select

from app.config import settings
from app.db import Asset, CastMember, SessionLocal, utc_now
from app.domain.models import CastPayload, LibraryAsset, QualityBadges, StingerMark, TitleDisplay
from app.storage.filesystem import LibraryStorage, media_file_url, version_artwork_url

router = APIRouter(prefix="/api/v3/library", tags=["library"])


class SpotlightPayload(BaseModel):
    asset_id: str | None = None


class SpotlightStatus(BaseModel):
    asset_id: str | None = None
    title: str | None = None
    is_manual: bool = False


TREATMENT_SOURCE_STEM = "title-treatment-source"
TREATMENT_SOURCE_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp")


def _treatment_source(asset_dir: Path) -> Path | None:
    """Original poster the title treatment was cut from (title baked in).

    Mirrors the stored-source lookup in the title-treatment endpoints so the
    served URL never hardcodes an extension.
    """
    for suffix in TREATMENT_SOURCE_SUFFIXES:
        candidate = asset_dir / f"{TREATMENT_SOURCE_STEM}{suffix}"
        if candidate.is_file():
            return candidate
    return None


def _treatment_display(asset_dir: Path) -> TitleDisplay | None:
    """Per-asset overlay geometry tuned in the Metadata tab.

    Returns None only when nothing is customized (scale 1.0 with no
    placement overrides) so position-only customizations survive.
    """
    meta_path = asset_dir / "title-treatment.json"
    if not meta_path.is_file():
        return None
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    display = meta.get("display") if isinstance(meta, dict) else None
    if not isinstance(display, dict):
        return None

    def _coord(raw: object, lo: float, hi: float) -> float | None:
        try:
            value = float(raw)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return None
        if value != value:  # NaN
            return None
        return min(hi, max(lo, value))

    try:
        scale = float(display.get("scale", 1.0))
    except (TypeError, ValueError):
        return None
    scale = min(1.0, max(0.4, scale))
    x = _coord(display.get("x"), -25.0, 100.0)
    y = _coord(display.get("y"), -25.0, 100.0)
    w = _coord(display.get("w"), 10.0, 100.0)
    rot = _coord(display.get("rot"), -180.0, 180.0)
    if scale == 1.0 and x is None and y is None and w is None and rot is None:
        return None
    return TitleDisplay(scale=scale, x=x, y=y, w=w, rot=rot)


def _stinger_marks(raw_json: str | None) -> list[StingerMark]:
    """Parse stored stinger spans for the library payload (never raises)."""
    try:
        raw = json.loads(raw_json or "[]")
    except (ValueError, TypeError):
        return []
    if not isinstance(raw, list):
        return []
    marks: list[StingerMark] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        start = item.get("start_seconds")
        if not isinstance(start, (int, float)) or float(start) < 0:
            continue
        end = item.get("end_seconds")
        marks.append(
            StingerMark(
                start_seconds=float(start),
                end_seconds=float(end) if isinstance(end, (int, float)) and float(end) >= 0 else None,
            )
        )
    return sorted(marks, key=lambda mark: mark.start_seconds)


@router.get("", response_model=list[LibraryAsset])
def library(request: Request = None, response: Response = None) -> list[LibraryAsset]:
    storage = LibraryStorage(settings.library_root)
    spotlight_id = storage.get_spotlight_asset_id()
    with SessionLocal() as session:
        # Cheap pre-query ETag: count + newest row touch + spotlight pick.
        # Artwork-only mutations bump updated_at (see _touch_asset and the
        # heal branches), so this hash moves exactly when the payload would.
        asset_mark = session.execute(
            select(
                func.count(Asset.id),
                func.max(Asset.updated_at),
                func.group_concat(Asset.thematic_rails_json),
            ).where(Asset.state == "READY")
        ).one()
        cast_mark = session.execute(select(func.count(CastMember.id))).scalar()
        etag = hashlib.sha256(
            f"{asset_mark[0]}|{asset_mark[1]}|{asset_mark[2]}|{cast_mark}|{spotlight_id}".encode()
        ).hexdigest()[:32]
        etag_quoted = f'"{etag}"'
        if response is not None:
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        rows = session.scalars(
            select(Asset)
            .where(Asset.state == "READY")
            .order_by(Asset.created_at.desc())
        ).all()
        result: list[LibraryAsset] = []
        healed = False
        for row in rows:
            asset_dir = storage.library_root / "assets" / row.id
            if not asset_dir.is_dir():
                continue
            # Custom poster upload is an explicit user choice and always takes priority
            custom_url = storage.custom_poster_url(row.id)
            if custom_url is not None:
                poster = custom_url
                if row.poster_url != custom_url:
                    row.poster_url = custom_url
                    row.updated_at = utc_now()
                    healed = True
            else:
                poster = row.poster_url
                if not poster:
                    for candidate in asset_dir.glob("**/thumbnails/poster.webp"):
                        if candidate.is_file():
                            poster = media_file_url(
                                row.id, "thumbnails/poster.webp", candidate
                            )
                            break
                else:
                    # Version DB-pointed artwork too: re-uploads keep the URL.
                    poster = version_artwork_url(row.id, poster, storage.library_root)
            treatment_path = asset_dir / "title-treatment.png"
            treatment_url = (
                media_file_url(row.id, "title-treatment.png", treatment_path)
                if treatment_path.is_file()
                else None
            )
            treatment_source_path = _treatment_source(asset_dir)
            treatment_source_url = (
                media_file_url(row.id, treatment_source_path.name, treatment_source_path)
                if treatment_source_path is not None
                else None
            )
            treatment_display = _treatment_display(asset_dir)
            try:
                genres = json.loads(row.genres_json or "[]")
            except ValueError:
                genres = []
            cast_rows = list(
                session.scalars(
                    select(CastMember)
                    .where(CastMember.asset_id == row.id)
                    .order_by(CastMember.cast_order)
                    .limit(12)
                )
            )
            backdrop = row.backdrop_url
            if backdrop:
                prefix = f"/media/{row.id}/"
                rel = (
                    backdrop.split("?")[0][len(prefix):]
                    if backdrop.startswith(prefix)
                    else Path(backdrop.split("?")[0]).name
                )
                backdrop_file = asset_dir / rel
                if backdrop_file.is_file():
                    backdrop = media_file_url(row.id, rel, backdrop_file)

            cast_payloads: list[CastPayload] = []
            for member in cast_rows:
                p_url = member.profile_url
                if p_url and "?v=" not in p_url:
                    prefix = f"/media/{row.id}/"
                    rel = (
                        p_url.split("?")[0][len(prefix):]
                        if p_url.startswith(prefix)
                        else Path(p_url.split("?")[0]).name
                    )
                    cf = asset_dir / rel
                    if cf.is_file():
                        p_url = media_file_url(row.id, rel, cf)
                cast_payloads.append(
                    CastPayload(
                        name=member.name,
                        character=member.character,
                        profile_url=p_url,
                        order=member.cast_order,
                    )
                )

            result.append(
                LibraryAsset(
                    id=row.id,
                    title=row.title,
                    duration_seconds=row.duration_seconds,
                    poster_url=poster,
                    title_treatment_url=treatment_url,
                    title_treatment_source_url=treatment_source_url,
                    title_treatment_display=treatment_display,
                    master_manifest_url=row.master_manifest_url or "",
                    quality=QualityBadges.model_validate(
                        json.loads(row.quality_badges_json or "{}")
                    ),
                    release_year=row.release_year,
                    synopsis=row.synopsis,
                    tagline=row.tagline,
                    genres=[str(item) for item in genres if item],
                    runtime_min=row.runtime_min,
                    vote_average=row.vote_average,
                    backdrop_url=backdrop,
                    cast=cast_payloads,
                    is_spotlight=(row.id == spotlight_id),
                    credits_start_seconds=row.credits_start_seconds,
                    has_post_credits=bool(row.has_post_credits),
                    post_credit_stingers=_stinger_marks(row.post_credit_stingers_json),
                    embedding=json.loads(row.embedding_json) if row.embedding_json else None,
                    thematic_rails=json.loads(row.thematic_rails_json or "[]"),
                    spotlight_chips=json.loads(row.spotlight_chips_json or "[]") if getattr(row, "spotlight_chips_json", None) else [],
                )
            )
        if healed:
            session.commit()
        return result


@router.get("/version")
def library_version() -> dict[str, object]:
    """Cheap catalog fingerprint: READY count + max touch + etag.

    One indexed aggregate — no JSON, no joins, no disk walk. The Tuner radar
    polls this to detect ingest landings and re-evaluate (fast re-rank, never
    a model rerun).
    """
    import hashlib

    from sqlalchemy import func, select

    from app.db import Asset, SessionLocal

    with SessionLocal() as session:
        count, max_updated = session.execute(
            select(func.count(Asset.id), func.max(Asset.updated_at)).where(Asset.state == "READY")
        ).one()
    version = {
        "count": int(count or 0),
        "max_updated_at": max_updated.isoformat() if max_updated else None,
    }
    version["etag"] = hashlib.sha256(f"{version['count']}|{version['max_updated_at']}".encode()).hexdigest()[:16]
    return version


@router.get("/spotlight", response_model=SpotlightStatus)
def get_spotlight() -> SpotlightStatus:
    storage = LibraryStorage(settings.library_root)
    pinned_id = storage.get_spotlight_asset_id()
    if not pinned_id:
        return SpotlightStatus(asset_id=None, title=None, is_manual=False)
    with SessionLocal() as session:
        asset = session.get(Asset, pinned_id)
        if asset and asset.state == "READY":
            return SpotlightStatus(asset_id=asset.id, title=asset.title, is_manual=True)
    return SpotlightStatus(asset_id=None, title=None, is_manual=False)


@router.put("/spotlight", response_model=SpotlightStatus)
def set_spotlight(payload: SpotlightPayload) -> SpotlightStatus:
    storage = LibraryStorage(settings.library_root)
    if not payload.asset_id:
        storage.set_spotlight_asset_id(None)
        return SpotlightStatus(asset_id=None, title=None, is_manual=False)
    with SessionLocal() as session:
        asset = session.get(Asset, payload.asset_id)
        if not asset or asset.state != "READY":
            storage.set_spotlight_asset_id(None)
            return SpotlightStatus(asset_id=None, title=None, is_manual=False)
        storage.set_spotlight_asset_id(asset.id)
        return SpotlightStatus(asset_id=asset.id, title=asset.title, is_manual=True)


_sync_health_cache: dict[str, tuple[float, float, dict]] = {}
_SYNC_HEALTH_TTL_S = 60.0


def _package_stamp(package_dir) -> float:
    """Playlist-mtime stamp: in-place tail trims rewrite playlists + segments
    without bumping dir mtime on POSIX, so dir-mtime keys serve stale
    passed/failed forever. TUI already keys on playlist mtimes — copy it."""
    try:
        mtimes = [p.stat().st_mtime for p in package_dir.glob("*/playlist.m3u8")]
        return max(mtimes) if mtimes else 0.0
    except OSError:
        return 0.0


@router.get("/sync-health", response_model=dict[str, dict])
def sync_health() -> dict[str, dict]:
    """Per-title A/V timeline sync for the admin library + TUI.

    Measures published package trees sample-exact (header reads only —
    seconds per title, not minutes). Results cached per asset keyed by
    playlist mtimes + 60s TTL, so polling this endpoint is cheap and
    in-place repairs never serve stale.
    """
    import time

    from app.package.alignment import summarize_package

    storage = LibraryStorage(settings.library_root)
    result: dict[str, dict] = {}
    now = time.monotonic()
    with SessionLocal() as session:
        assets = session.scalars(select(Asset).where(Asset.state == "READY")).all()
        for asset in assets:
            version_dirs = sorted(
                (storage.library_root / "assets" / asset.id / "versions").glob(
                    "*/published/package"
                )
            )
            if not version_dirs:
                result[asset.id] = {"tracks": [], "spread_seconds": 0.0, "passed": False}
                continue
            package_dir = version_dirs[-1]
            stamp = _package_stamp(package_dir)
            cached = _sync_health_cache.get(asset.id)
            if cached is not None and cached[0] == stamp and (now - cached[1]) < _SYNC_HEALTH_TTL_S:
                result[asset.id] = cached[2]
                continue
            summary = summarize_package(package_dir)
            _sync_health_cache[asset.id] = (stamp, now, summary)
            result[asset.id] = summary
    return result
