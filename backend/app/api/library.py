from __future__ import annotations

import json

from pathlib import Path

from fastapi import APIRouter
from sqlalchemy import select

from app.config import settings
from app.db import Asset, CastMember, SessionLocal
from app.domain.models import CastPayload, LibraryAsset, QualityBadges, TitleDisplay
from app.storage.filesystem import LibraryStorage, media_file_url

router = APIRouter(prefix="/api/v3/library", tags=["library"])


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
    if scale == 1.0 and x is None and y is None and w is None:
        return None
    return TitleDisplay(scale=scale, x=x, y=y, w=w)


@router.get("", response_model=list[LibraryAsset])
def library() -> list[LibraryAsset]:
    storage = LibraryStorage(settings.library_root)
    with SessionLocal() as session:
        rows = session.scalars(
            select(Asset)
            .where(Asset.state == "READY")
            .order_by(Asset.created_at.desc())
        ).all()
        result: list[LibraryAsset] = []
        for row in rows:
            asset_dir = storage.library_root / "assets" / row.id
            if not asset_dir.is_dir():
                continue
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
                # Strip the /media/<id>/ prefix to resolve nested files
                # (e.g. tmdb/poster.jpg) back to disk.
                prefix = f"/media/{row.id}/"
                rel = poster.split("?")[0][len(prefix):] if poster.startswith(prefix) else Path(poster.split("?")[0]).name
                poster_file = asset_dir / rel
                if poster_file.is_file():
                    poster = media_file_url(row.id, rel, poster_file)
            treatment_path = asset_dir / "title-treatment.png"
            treatment_url = (
                media_file_url(row.id, "title-treatment.png", treatment_path)
                if treatment_path.is_file()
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
            result.append(
                LibraryAsset(
                    id=row.id,
                    title=row.title,
                    duration_seconds=row.duration_seconds,
                    poster_url=poster,
                    title_treatment_url=treatment_url,
                    title_treatment_display=treatment_display,
                    master_manifest_url=row.master_manifest_url or "",
                    quality=QualityBadges.model_validate(json.loads(row.quality_badges_json or "{}")),
                    release_year=row.release_year,
                    synopsis=row.synopsis,
                    tagline=row.tagline,
                    genres=[str(item) for item in genres if item],
                    runtime_min=row.runtime_min,
                    vote_average=row.vote_average,
                    backdrop_url=row.backdrop_url,
                    cast=[
                        CastPayload(
                            name=member.name,
                            character=member.character,
                            profile_url=member.profile_url,
                            order=member.cast_order,
                        )
                        for member in cast_rows
                    ],
                )
            )
        return result
