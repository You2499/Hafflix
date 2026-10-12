from __future__ import annotations

import json
from contextlib import suppress
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import delete, select

from app.config import settings
from app.db import Asset, CastMember, SessionLocal, utc_now
from app.storage.filesystem import media_file_url
from app.tmdb.client import TmdbClient, TmdbError, TmdbNotConfigured, image_url

router = APIRouter(prefix="/api/v3/assets", tags=["tmdb"])


class ImportSelection(BaseModel):
    tmdb_id: int = Field(gt=0)
    fields: list[str] = Field(default_factory=list)


def _client() -> TmdbClient:
    try:
        return TmdbClient(settings.tmdb_read_token)
    except TmdbNotConfigured as exc:
        raise HTTPException(status_code=503, detail="TMDB is not configured") from exc


def _tmdb_dir(asset_id: str) -> Path:
    from app.storage.filesystem import LibraryStorage

    target = LibraryStorage(settings.library_root).library_root / "assets" / asset_id / "tmdb"
    target.mkdir(parents=True, exist_ok=True)
    return target


@router.get("/search")
def tmdb_search_global(
    query: str = Query(min_length=1, max_length=200),
    year: int | None = Query(default=None, ge=1900, le=2100),
    limit: int = Query(default=8, ge=1, le=12),
) -> list[dict[str, object]]:
    """Catalog-agnostic TMDB search for the acquisition radar.

    Returns full details per hit (genres, top cast, votes) plus whether the
    tmdb_id already exists in the local catalog, so the admin UI can rank
    candidates without extra round-trips. Read-only.
    """
    clean_query = query.strip()
    try:
        client = _client()
        hits = client.search_movies(clean_query, year)
    except TmdbError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    with SessionLocal() as session:
        catalog_ids = {
            row_tmdb_id
            for (row_tmdb_id,) in session.execute(
                select(Asset.tmdb_id).where(Asset.tmdb_id.is_not(None))
            ).all()
        }

    results: list[dict[str, object]] = []
    for hit in hits[:limit]:
        try:
            details = client.movie_details(hit.tmdb_id)
        except TmdbError:
            continue
        directors = [m.name for m in details.crew if m.job == "Director"][:2]
        results.append(
            {
                "tmdb_id": hit.tmdb_id,
                "title": details.title or hit.title,
                "release_date": details.release_date,
                "release_year": int(details.release_date[:4]) if details.release_date and len(details.release_date) >= 4 else None,
                "overview": details.overview or hit.overview,
                "genres": details.genres,
                "vote_average": details.vote_average,
                "vote_count": details.vote_count,
                "directors": directors,
                "cast": [m.name for m in details.cast[:3]],
                "poster_preview_url": image_url(details.poster_path or hit.poster_path, "w342"),
                "backdrop_preview_url": image_url(details.backdrop_path or hit.backdrop_path, "w780"),
                "in_catalog": hit.tmdb_id in catalog_ids,
            }
        )
    return results


@router.get("/opportunities")
def tmdb_opportunities(
    seed: list[str] = Query(default=[]),
    genre: list[str] = Query(default=[]),
    limit: int = Query(default=16, ge=1, le=24),
) -> list[dict[str, object]]:
    """Driver-based acquisition candidates (global, catalog-aware).

    Query params (repeatable):
      seed=<assetId>:<weight>:<label> — a catalog title driving demand, e.g.
        `<id>:10:Finished 1x: Spider-Man`. Recommendations for its tmdb_id
        inherit the weight as driver attribution.
      genre=<name> — a gap genre to discover proven titles in.

    Each candidate carries its drivers so the UI can rank and explain fit.
    Read-only.
    """
    try:
        client = _client()
    except TmdbNotConfigured as exc:
        raise HTTPException(status_code=503, detail="TMDB is not configured") from exc

    seed_specs: list[tuple[str, float, str]] = []
    for raw in seed:
        parts = raw.split(":", 2)
        if len(parts) != 3:
            continue
        try:
            weight = float(parts[1])
        except ValueError:
            continue
        seed_specs.append((parts[0], weight, parts[2] or "Catalog demand"))

    genre_names = [g.strip() for g in genre if g and g.strip()][:6]

    with SessionLocal() as session:
        asset_rows = session.execute(
            select(Asset.id, Asset.tmdb_id)
        ).all()
        asset_to_tmdb = {row_id: row_tmdb for (row_id, row_tmdb) in asset_rows if row_tmdb}
        catalog_ids = set(asset_to_tmdb.values())

    genre_id_by_name = {name.lower(): gid for gid, name in client.genre_map().items()}

    merged: dict[int, dict[str, object]] = {}

    def _absorb(hits: list[dict[str, object]], driver: dict[str, object]) -> None:
        for hit in hits:
            if not isinstance(hit, dict) or not hit.get("tmdb_id"):
                continue
            tid = int(hit["tmdb_id"])
            entry = merged.get(tid)
            if entry is None:
                entry = dict(hit)
                entry["drivers"] = []
                merged[tid] = entry
            drivers = entry["drivers"]
            if isinstance(drivers, list) and driver not in drivers:
                drivers.append(driver)

    for asset_id, weight, label in seed_specs[:6]:
        tmdb_id = asset_to_tmdb.get(asset_id)
        if not tmdb_id:
            continue
        _absorb(
            client.recommendations(tmdb_id, limit=5),
            {"kind": "seed", "label": label, "weight": weight},
        )

    for name in genre_names:
        gid = genre_id_by_name.get(name.lower())
        if not gid:
            continue
        _absorb(
            client.discover_by_genres([gid], limit=6),
            {"kind": "genre", "label": f"Fills {name}", "weight": 20.0},
        )

    genre_names_by_id = client.genre_map()
    results: list[dict[str, object]] = []
    for tid, entry in list(merged.items())[:limit]:
        gids = entry.get("genre_ids") if isinstance(entry.get("genre_ids"), list) else []
        genres = [genre_names_by_id[g] for g in gids if g in genre_names_by_id]
        release_date = entry.get("release_date") if isinstance(entry.get("release_date"), str) else None
        results.append(
            {
                "tmdb_id": tid,
                "title": entry.get("title") or "",
                "release_date": release_date,
                "release_year": int(release_date[:4]) if release_date and len(release_date) >= 4 and release_date[:4].isdigit() else None,
                "overview": entry.get("overview") or "",
                "genres": genres,
                "vote_average": entry.get("vote_average") or 0.0,
                "vote_count": entry.get("vote_count") or 0,
                "poster_preview_url": image_url(entry.get("poster_path") if isinstance(entry.get("poster_path"), str) else None, "w342"),
                "in_catalog": tid in catalog_ids,
                "drivers": entry.get("drivers") or [],
            }
        )
    return results


@router.get("/{asset_id}/tmdb/search")
def tmdb_search(
    asset_id: str,
    query: str = Query(min_length=1, max_length=200),
    year: int | None = Query(default=None, ge=1900, le=2100),
) -> list[dict[str, object]]:
    with SessionLocal() as session:
        if session.get(Asset, asset_id) is None:
            raise HTTPException(status_code=404, detail="Asset not found")

    import re

    clean_query = query.strip()
    effective_year = year
    if effective_year is None:
        paren_match = re.search(r"\((\d{4})\)", clean_query)
        year_match = paren_match or re.search(r"\b(19\d{2}|20\d{2})\b", clean_query)
        if year_match:
            try:
                candidate = int(year_match.group(1))
                if 1900 <= candidate <= 2100:
                    pattern = r"\(?\b" + str(candidate) + r"\b\)?"
                    clean_query = re.sub(pattern, "", clean_query).strip()
            except ValueError:
                pass
    else:
        clean_query = re.sub(r"\(?\b" + str(year) + r"\b\)?", "", clean_query).strip()

    clean_query = re.sub(r"\s+", " ", clean_query).strip() or query.strip()

    try:
        hits = _client().search_movies(clean_query, effective_year)
        if not hits and effective_year is not None:
            hits = _client().search_movies(clean_query, None)
    except TmdbError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return [
        {
            "tmdb_id": hit.tmdb_id,
            "title": hit.title,
            "original_title": hit.original_title,
            "release_date": hit.release_date,
            "overview": hit.overview,
            "poster_preview_url": image_url(hit.poster_path, "w342"),
            "backdrop_preview_url": image_url(hit.backdrop_path, "w780"),
            "vote_average": hit.vote_average,
            "vote_count": hit.vote_count,
        }
        for hit in hits
    ]


@router.get("/{asset_id}/tmdb/preview")
def tmdb_preview(asset_id: str, tmdb_id: int = Query(gt=0)) -> dict[str, object]:
    with SessionLocal() as session:
        if session.get(Asset, asset_id) is None:
            raise HTTPException(status_code=404, detail="Asset not found")
    try:
        details = _client().movie_details(tmdb_id)
    except TmdbError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "tmdb_id": details.tmdb_id,
        "title": details.title,
        "original_title": details.original_title,
        "tagline": details.tagline,
        "overview": details.overview,
        "release_date": details.release_date,
        "runtime_min": details.runtime_min,
        "genres": details.genres,
        "vote_average": details.vote_average,
        "vote_count": details.vote_count,
        "imdb_id": details.imdb_id,
        "poster_preview_url": image_url(details.poster_path, "w342"),
        "poster_download_path": details.poster_path,
        "backdrop_preview_url": image_url(details.backdrop_path, "w780"),
        "backdrop_download_path": details.backdrop_path,
        "cast": [
            {
                "name": member.name,
                "character": member.character,
                "profile_preview_url": image_url(member.profile_path, "w185"),
                "profile_download_path": member.profile_path,
                "order": member.order,
            }
            for member in details.cast
        ],
        "crew": [{"name": member.name, "job": member.job} for member in details.crew],
    }


@router.post("/{asset_id}/tmdb/import")
def tmdb_import(asset_id: str, selection: ImportSelection) -> dict[str, object]:
    wanted = set(selection.fields)
    allowed = {"details", "synopsis", "cast", "poster", "backdrop"}
    unknown = wanted - allowed
    if unknown:
        raise HTTPException(status_code=400, detail=f"unknown fields: {sorted(unknown)}")
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(status_code=404, detail="Asset not found")
        try:
            client = _client()
            details = client.movie_details(selection.tmdb_id)
        except TmdbError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

        applied: list[str] = []
        warnings: list[str] = []
        if "details" in wanted:
            asset.title = details.title or asset.title
            if details.release_date and len(details.release_date) >= 4:
                with suppress(ValueError):
                    asset.release_year = int(details.release_date[:4])
            asset.tagline = details.tagline or None
            asset.runtime_min = details.runtime_min
            asset.genres_json = json.dumps(details.genres)
            asset.vote_average = details.vote_average
            asset.vote_count = details.vote_count
            asset.tmdb_id = details.tmdb_id
            asset.imdb_id = details.imdb_id
            applied.append("details")
        if "synopsis" in wanted and details.overview:
            asset.synopsis = details.overview
            applied.append("synopsis")
        if "cast" in wanted:
            session.execute(delete(CastMember).where(CastMember.asset_id == asset.id))
            target_dir = _tmdb_dir(asset.id) / "cast"
            # A shorter new cast would otherwise leave stale NN.jpg files
            # from the previous apply orphaned on disk. Clear first.
            if target_dir.is_dir():
                for stale in target_dir.glob("*.jpg"):
                    if stale.is_file():
                        with suppress(OSError):
                            stale.unlink()
            for position, member in enumerate(details.cast):
                profile_url: str | None = None
                if member.profile_path:
                    try:
                        local = client.download_image(
                            member.profile_path, "w185", target_dir / f"{position:02d}.jpg"
                        )
                        profile_url = media_file_url(asset.id, f"tmdb/cast/{local.name}", local)
                    except TmdbError as exc:
                        warnings.append(f"cast image for {member.name}: {exc}")
                session.add(
                    CastMember(
                        id=f"{asset.id}:cast:{position:02d}",
                        asset_id=asset.id,
                        name=member.name,
                        character=member.character or None,
                        profile_url=profile_url,
                        cast_order=position,
                    )
                )
            applied.append("cast")
        if "poster" in wanted:
            if details.poster_path:
                try:
                    local = client.download_image(
                        details.poster_path, "w500", _tmdb_dir(asset.id) / "poster.jpg"
                    )
                    asset.poster_url = media_file_url(asset.id, f"tmdb/{local.name}", local)
                    applied.append("poster")
                except TmdbError as exc:
                    warnings.append(f"poster: {exc}")
            else:
                warnings.append("poster: TMDB has no poster for this title")
        if "backdrop" in wanted:
            if details.backdrop_path:
                try:
                    local = client.download_image(
                        details.backdrop_path, "original", _tmdb_dir(asset.id) / "backdrop.jpg"
                    )
                    asset.backdrop_url = media_file_url(asset.id, f"tmdb/{local.name}", local)
                    applied.append("backdrop")
                except TmdbError as exc:
                    warnings.append(f"backdrop: {exc}")
            else:
                warnings.append("backdrop: TMDB has no backdrop for this title")
        asset.updated_at = utc_now()
        session.commit()

        if asset.state == "READY":
            try:
                from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
                from app.analysis.tint_extractor import extract_tint_from_image_path
                from app.storage.filesystem import LibraryStorage
                storage = LibraryStorage(settings.library_root)
                asset_dir = storage.library_root / "assets" / asset.id

                poster_path = None
                for candidate in [
                    asset_dir / "title-treatment-source.webp",
                    asset_dir / "title-treatment-source.png",
                    storage.library_root / "assets" / asset.id / "poster_custom.webp",
                    storage.library_root / "assets" / asset.id / "poster_custom.png",
                    asset_dir / "tmdb" / "poster.jpg",
                    asset_dir / "thumbnails" / "poster.webp",
                ]:
                    if candidate.is_file():
                        poster_path = candidate
                        break

                backdrop_path = None
                for candidate in [
                    storage.library_root / "assets" / asset.id / "backdrop_custom.webp",
                    storage.library_root / "assets" / asset.id / "backdrop_custom.png",
                    asset_dir / "tmdb" / "backdrop.jpg",
                    asset_dir / "thumbnails" / "backdrop.webp",
                ]:
                    if candidate.is_file():
                        backdrop_path = candidate
                        break

                poster_tint = extract_tint_from_image_path(poster_path)
                backdrop_tint = extract_tint_from_image_path(backdrop_path)
                treatment_path = asset_dir / "title-treatment.png"
                treatment_url = (
                    media_file_url(asset.id, "title-treatment.png", treatment_path)
                    if treatment_path.is_file()
                    else None
                )
                badges = json.loads(asset.quality_badges_json or "{}")
                payload = build_sync_payload(
                    asset_id=asset.id,
                    title=asset.title,
                    synopsis=asset.synopsis,
                    release_year=asset.release_year,
                    runtime_min=asset.runtime_min if hasattr(asset, "runtime_min") else None,
                    genres=[],
                    poster_url=asset.poster_url,
                    backdrop_url=asset.backdrop_url,
                    duration_seconds=asset.duration_seconds or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    poster_tint=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                )
                sync_movie_to_convex(payload)
            except Exception:
                pass

        return {"applied": applied, "warnings": warnings}


@router.get("/{asset_id}/tmdb/current")
def tmdb_current(asset_id: str) -> dict[str, object]:
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(status_code=404, detail="Asset not found")
        cast = list(
            session.scalars(
                select(CastMember)
                .where(CastMember.asset_id == asset.id)
                .order_by(CastMember.cast_order)
            )
        )
        try:
            genres = json.loads(asset.genres_json or "[]")
        except ValueError:
            genres = []
        return {
            "tmdb_id": asset.tmdb_id,
            "tagline": asset.tagline,
            "runtime_min": asset.runtime_min,
            "genres": genres,
            "vote_average": asset.vote_average,
            "vote_count": asset.vote_count,
            "imdb_id": asset.imdb_id,
            "backdrop_url": asset.backdrop_url,
            "cast": [
                {
                    "name": member.name,
                    "character": member.character,
                    "profile_url": member.profile_url,
                    "order": member.cast_order,
                }
                for member in cast
            ],
        }
