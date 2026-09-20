from __future__ import annotations

import json

from pathlib import Path

from fastapi import APIRouter
from sqlalchemy import select

from app.config import settings
from app.db import Asset, CastMember, SessionLocal
from app.domain.models import CastPayload, LibraryAsset, QualityBadges
from app.storage.filesystem import LibraryStorage

router = APIRouter(prefix="/api/v3/library", tags=["library"])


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
                        poster = f"/media/{row.id}/thumbnails/poster.webp"
                        break
            treatment_path = asset_dir / "title-treatment.png"
            treatment_url = (
                f"/media/{row.id}/title-treatment.png"
                if treatment_path.is_file()
                else None
            )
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
