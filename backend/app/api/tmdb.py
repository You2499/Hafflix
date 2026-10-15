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


class TunerRankRequest(BaseModel):
    liked: list[int] = Field(default_factory=list, max_length=200)
    disliked: list[int] = Field(default_factory=list, max_length=200)
    exclude: list[int] = Field(default_factory=list, max_length=500)
    limit: int = Field(default=12, ge=1, le=48)
    region: str = Field(default="US", max_length=2)
    # Contested lane: globally split titles (likes AND passes) jump the queue
    # so the next voter resolves the disagreement fastest. Ordering only —
    # never a score, never a weight.
    priority: list[int] = Field(default_factory=list, max_length=24)


class RadarVotesRequest(BaseModel):
    # Per-user votes: {user_id: {liked: [tmdb], disliked: [tmdb]}}
    users: dict[str, dict[str, list[int]]] = Field(default_factory=dict)
    # Client-known titles for pool-missing ids (counts-only rows): {tmdb_id: title}
    titles: dict[int, str] = Field(default_factory=dict)


class EmbedRunRequest(BaseModel):
    # Explicit admin-triggered embed. Only these ids are enriched + vectored.
    # Runs in a background job (first run loads the 1.4G model — minutes).
    tmdb_ids: list[int] = Field(default_factory=list, max_length=500)


def _shape_providers_for_region(raw: dict, region: str) -> dict[str, object]:
    """Pick flatrate/rent/buy/free/ads + link for one region from a watch/providers payload."""
    results = raw.get("results") if isinstance(raw, dict) else None
    entry = results.get(region) if isinstance(results, dict) else None
    if not isinstance(entry, dict):
        return {"region": region, "link": None, "flatrate": [], "rent": [], "buy": [], "free": [], "ads": []}

    def _providers(key: str) -> list[dict[str, object]]:
        items = entry.get(key)
        if not isinstance(items, list):
            return []
        out: list[dict[str, object]] = []
        for item in items[:8]:
            if not isinstance(item, dict):
                continue
            out.append(
                {
                    "provider_id": item.get("provider_id"),
                    "provider_name": item.get("provider_name"),
                    "logo_preview_url": image_url(item.get("logo_path") if isinstance(item.get("logo_path"), str) else None, "w92"),
                }
            )
        return out

    link = entry.get("link") if isinstance(entry.get("link"), str) else None
    return {
        "region": region,
        "link": link,
        "flatrate": _providers("flatrate"),
        "rent": _providers("rent"),
        "buy": _providers("buy"),
        "free": _providers("free"),
        "ads": _providers("ads"),
    }


# Tuner feed: EXPLORATION strata, not popularity charts. Hafflix doesn't
# recommend to viewers — it learns FROM viewers what to acquire. So the deck
# must span decades/genres/vote-bands (stratified Discover), with trending
# capped to ~25% so recent hype can't drown out everything else. Strata
# rotate by page so endless paging keeps covering new ground.
_TUNER_STRATA_PER_PAGE = 8
_TUNER_TRENDING_CAP = 5
_TUNER_MAX_PAGE = 500  # TMDB list/discover hard cap

# page -> (expires_at, cards); tmdb_id+region -> (expires_at, details).
_TUNER_CACHE: dict[int, tuple[float, list[dict[str, object]]]] = {}
_TUNER_CACHE_TTL_SECONDS = 30 * 60
_TUNER_DETAILS_CACHE: dict[tuple[int, str], tuple[float, dict[str, object]]] = {}
_TUNER_DETAILS_TTL_SECONDS = 6 * 60 * 60


@router.get("/tuner/cards")
def tuner_cards(
    page: int = Query(default=1, ge=1, le=_TUNER_MAX_PAGE),
) -> list[dict[str, object]]:
    """One Tuner page: exploration strata blended round-robin, deduped, catalog excluded.

    Stratified Discover (decade × genre family × vote band) with a capped
    trending slice — the frontend pages forward forever (up to TMDB's
    500-page cap). Cards are lightweight; IMDb and where-to-watch come from
    /tuner/details/{tmdb_id} lazily.
    """
    import time as _time

    cached = _TUNER_CACHE.get(page)
    if cached and cached[0] > _time.monotonic():
        return cached[1]
    cards = _build_tuner_cards(page)
    if cards:
        _TUNER_CACHE[page] = (_time.monotonic() + _TUNER_CACHE_TTL_SECONDS, cards)
    return cards


def _catalog_gap_genres(limit: int = 3) -> list[str]:
    """Genres with the thinnest catalog coverage — exploration priority.

    Derived live from Asset rows (no fixed list): what we own least of is
    what votes must teach us about first.
    """
    import json as _json

    with SessionLocal() as session:
        rows = session.execute(select(Asset.genres_json).where(Asset.state == "READY")).all()
    counts: dict[str, int] = {}
    for (raw,) in rows:
        try:
            genres = _json.loads(raw or "[]")
        except Exception:
            continue
        if isinstance(genres, list):
            for g in genres:
                if isinstance(g, str) and g.strip():
                    counts[g.strip()] = counts.get(g.strip(), 0) + 1
    if not counts:
        return []
    ordered = sorted(counts.items(), key=lambda kv: (kv[1], kv[0].lower()))
    return [name for name, _ in ordered[: max(1, limit)]]


def _franchise_base(title: str) -> str:
    """Normalize a title to its saga base so a deck never shows three sequels.

    Zero TMDB calls: strips subtitles (after ':'/'-'), trailing numbers,
    roman numerals and Part/Volume markers. Conservative by design — only
    collapses obvious kin ("Fall 2: Deadpoint" → "fall"), never distinct
    films. Collection-accurate data would cost a details call per candidate.
    """
    import re

    base = (title or "").lower().strip()
    # Colon always starts a subtitle; hyphens only with spaces around them
    # so "Spider-Man" survives while "Acampamento - Parte 2" still splits.
    base = re.split(r"\s*:\s*|\s+[-–—]\s+", base)[0]
    base = re.sub(r"\s*\(.*?\)\s*", " ", base)
    base = re.sub(
        r"\s+(\d+|i{1,3}v?|iv|vi{0,3}|ix|x|part\s*\d*|volume\s*\d*|vol\s*\d*)$",
        "",
        base,
    ).strip()
    return re.sub(r"\s+", " ", base)


def _build_tuner_cards(page: int) -> list[dict[str, object]]:
    from concurrent.futures import ThreadPoolExecutor

    from app.tmdb.client import TmdbClient as _TmdbClient

    client = _client()
    decades = _TmdbClient.TUNER_DECADES
    families = _TmdbClient.TUNER_GENRE_FAMILIES
    bands = _TmdbClient.TUNER_VOTE_BANDS

    specs: list[tuple[str, dict[str, object]]] = []
    for i in range(_TUNER_STRATA_PER_PAGE):
        decade_label, date_gte, date_lte = decades[(page - 1 + i) % len(decades)]
        family_label, family_genres = families[(page - 1 + i * 2) % len(families)]
        band = bands[(page - 1 + i) % len(bands)]
        specs.append(
            (
                f"{decade_label} · {family_label}",
                {
                    "kind": "stratum",
                    "genres": family_genres,
                    "gte": date_gte,
                    "lte": date_lte,
                    "band": band,
                    "page": ((page - 1 + i) // max(1, len(decades))) % 10 + 1,
                },
            )
        )
    # Gap genres get dedicated strata (recent-half spread so they stay rentable).
    for n, gap in enumerate(_catalog_gap_genres()):
        decade_label, date_gte, date_lte = decades[(page - 1 + n + 3) % len(decades)]
        specs.append(
            (
                f"Gap: {gap}",
                {
                    "kind": "stratum",
                    "genres": [gap],
                    "gte": date_gte,
                    "lte": date_lte,
                    "band": 5.0,
                    "page": 1,
                },
            )
        )
    specs.append(("Trending", {"kind": "trending"}))

    def _fetch(spec: dict[str, object]) -> list[dict[str, object]]:
        try:
            # One client per worker so each keeps its own polite pacing.
            worker = TmdbClient(settings.tmdb_read_token)
            if spec.get("kind") == "trending":
                return worker.tuner_feed_source("trending", page)[:_TUNER_TRENDING_CAP]
            genres = spec.get("genres")
            return worker.discover_stratum(
                genre_names=genres if isinstance(genres, list) else [],
                date_gte=str(spec.get("gte") or ""),
                date_lte=str(spec.get("lte") or ""),
                vote_avg_gte=float(spec.get("band") or 0.0),
                limit=4,
                page=int(spec.get("page") or 1),
            )
        except Exception:
            return []

    with ThreadPoolExecutor(max_workers=len(specs)) as pool:
        lists = list(pool.map(_fetch, [spec for _, spec in specs]))

    with SessionLocal() as session:
        catalog_ids = {
            row_tmdb_id
            for (row_tmdb_id,) in session.execute(
                select(Asset.tmdb_id).where(Asset.tmdb_id.is_not(None))
            ).all()
        }
    genre_names_by_id = client.genre_map()

    by_id: dict[int, dict[str, object]] = {}
    order: list[int] = []
    seen_bases: set[str] = set()
    longest = max((len(items) for items in lists), default=0)
    for i in range(longest):
        for (label, _), items in zip(specs, lists):
            if i >= len(items):
                continue
            hit = items[i]
            tid = int(hit.get("tmdb_id") or 0)
            if tid <= 0 or tid in catalog_ids:
                continue
            base = _franchise_base(str(hit.get("title") or ""))
            if base and base in seen_bases:
                continue
            if base:
                seen_bases.add(base)
            if tid in by_id:
                sources = by_id[tid]["sources"]
                if isinstance(sources, list) and label not in sources:
                    sources.append(label)
                continue
            release_date = hit.get("release_date") if isinstance(hit.get("release_date"), str) else None
            gids = hit.get("genre_ids") if isinstance(hit.get("genre_ids"), list) else []
            by_id[tid] = {
                "tmdb_id": tid,
                "title": hit.get("title") or "",
                "release_date": release_date,
                "release_year": int(release_date[:4]) if release_date and release_date[:4].isdigit() else None,
                "overview": hit.get("overview") or "",
                "genres": [genre_names_by_id[g] for g in gids if g in genre_names_by_id],
                "vote_average": hit.get("vote_average") or 0.0,
                "vote_count": hit.get("vote_count") or 0,
                "poster_preview_url": image_url(hit.get("poster_path") if isinstance(hit.get("poster_path"), str) else None, "w342"),
                "backdrop_preview_url": image_url(hit.get("backdrop_path") if isinstance(hit.get("backdrop_path"), str) else None, "w780"),
                "tmdb_url": f"https://www.themoviedb.org/movie/{tid}",
                "in_catalog": False,
                "sources": [label],
            }
            order.append(tid)
    return [by_id[tid] for tid in order]


@router.get("/tuner/details/{tmdb_id}")
def tuner_details(
    tmdb_id: int,
    region: str = Query(default="US", min_length=2, max_length=2),
) -> dict[str, object]:
    """Lazy per-card enrichment: IMDb link, runtime, where-to-watch (info only)."""
    import time as _time

    clean_region = (region or "US").upper()
    key = (tmdb_id, clean_region)
    cached = _TUNER_DETAILS_CACHE.get(key)
    if cached and cached[0] > _time.monotonic():
        return cached[1]
    full = _client().tuner_title(tmdb_id)
    imdb_id = full.get("imdb_id") if isinstance(full.get("imdb_id"), str) else None
    runtime = full.get("runtime") if isinstance(full.get("runtime"), int) else None
    out: dict[str, object] = {
        "tmdb_id": tmdb_id,
        "imdb_url": f"https://www.imdb.com/title/{imdb_id}/" if imdb_id else None,
        "runtime_min": runtime or None,
        "tagline": full.get("tagline") or "",
        "watch": _shape_providers_for_region(full.get("watch/providers") or {}, clean_region),
    }
    if full:
        _TUNER_DETAILS_CACHE[key] = (_time.monotonic() + _TUNER_DETAILS_TTL_SECONDS, out)
    return out


@router.get("/watch/regions")
def watch_regions() -> list[dict[str, object]]:
    """All Watch Provider regions (for the Tuner region picker). Read-only."""
    try:
        regions = _client().watch_provider_regions()
    except TmdbError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return regions  # type: ignore[return-value]


@router.get("/watch/providers/{tmdb_id}")
def watch_providers_for_title(
    tmdb_id: int,
    region: str = Query(default="US", min_length=2, max_length=2),
) -> dict[str, object]:
    """Watch Providers summary for one TMDB title + region. Read-only."""
    clean_region = (region or "US").upper()
    try:
        raw = _client().watch_providers(tmdb_id)
    except TmdbError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    shaped = _shape_providers_for_region(raw, clean_region)
    return {"tmdb_id": tmdb_id, **shaped}


@router.get("/tuner/pool/status")
def tuner_pool_status() -> dict[str, object]:
    """Isolated Tuner pool health: embedded count, pending, model-in-RAM flag,
    plus exploration diversity (decade + genre spread from dossiers)."""
    import json as _json
    from collections import Counter

    from sqlalchemy import func, select

    from app.db import SessionLocal, TunerTitle
    from app.tuner.service import model_loaded

    with SessionLocal() as session:
        total = session.execute(select(func.count()).select_from(TunerTitle)).scalar() or 0
        embedded = session.execute(
            select(func.count()).select_from(TunerTitle).where(TunerTitle.embedding_json.is_not(None))
        ).scalar() or 0
        dossiers = session.execute(select(TunerTitle.dossier_json)).all()
    decades: Counter[str] = Counter()
    genres: Counter[str] = Counter()
    for (raw,) in dossiers:
        try:
            d = _json.loads(raw or "{}")
        except Exception:
            continue
        if not isinstance(d, dict):
            continue
        year = str(d.get("year") or "")
        decades[year[:3] + "0s" if len(year) >= 4 and year[:4].isdigit() else "unknown"] += 1
        g = d.get("genres")
        if isinstance(g, list):
            for name in g[:3]:
                if name:
                    genres[str(name)] += 1
    return {
        "total": total,
        "embedded": embedded,
        "pending": max(0, total - embedded),
        "model_loaded": model_loaded(),
        "diversity": {"decades": dict(decades), "genres": dict(genres.most_common(10))},
    }


@router.post("/tuner/embed/run")
def tuner_embed_run(req: EmbedRunRequest) -> dict[str, object]:
    """Explicit admin-triggered embed: pull ids (Convex votes), run the model.

    Returns INSTANTLY with a job id — the ONLY path that loads EmbeddingGemma
    in the API process, and it runs in a daemon thread. Poll the job endpoint
    for progress; hard-kill when done.
    """
    from app.tuner.service import model_loaded, start_embed_job

    result = start_embed_job(req.tmdb_ids)
    result["model_loaded"] = model_loaded()
    return result


@router.get("/tuner/embed/job/{job_id}")
def tuner_embed_job(job_id: str) -> dict[str, object]:
    """Progress for an embed job (fast — never touches the model)."""
    from app.tuner.service import job_status

    return job_status(job_id)


@router.delete("/tuner/embeddings/{tmdb_id}")
def tuner_embedding_clear_one(tmdb_id: int) -> dict[str, object]:
    """Clear one title's vector (advanced). The dossier/title stay, so the
    next radar fetch lists it as pending again. Votes (Convex) are untouched —
    demand signal is independent of vectors."""
    from app.db import SessionLocal, TunerTitle

    with SessionLocal() as session:
        row = session.get(TunerTitle, tmdb_id)
        if row is None or not row.embedding_json:
            return {"tmdb_id": tmdb_id, "cleared": False, "reason": "no vector stored"}
        row.embedding_json = None
        row.embedded_at = None
        row.updated_at = utc_now()
        session.commit()
    return {"tmdb_id": tmdb_id, "cleared": True}


@router.delete("/tuner/pool")
def tuner_pool_purge() -> dict[str, object]:
    """Full pool purge: delete ALL tuner_titles rows (vectors + dossiers).

    Nuclear reset for rebuilding the pool from a new exploration feed.
    Votes live in Convex and are purged separately. Model is NOT loaded."""
    from app.db import SessionLocal, TunerTitle

    from sqlalchemy import delete as _delete
    from sqlalchemy import func, select

    with SessionLocal() as session:
        count = session.execute(select(func.count()).select_from(TunerTitle)).scalar() or 0
        session.execute(_delete(TunerTitle))
        session.commit()
    return {"deleted": int(count)}


@router.delete("/tuner/embeddings")
def tuner_embeddings_wipe_all() -> dict[str, object]:
    """Complete wipe: NULL every stored vector. Dossiers/titles stay, so ALL
    voted titles return to Pending on next radar fetch. Votes (Convex)
    untouched. Model is NOT loaded by this call."""
    from sqlalchemy import func, select, update

    from app.db import SessionLocal, TunerTitle

    with SessionLocal() as session:
        cleared = session.execute(
            select(func.count()).select_from(TunerTitle).where(TunerTitle.embedding_json.is_not(None))
        ).scalar() or 0
        session.execute(
            update(TunerTitle)
            .where(TunerTitle.embedding_json.is_not(None))
            .values(embedding_json=None, embedded_at=None, updated_at=utc_now())
        )
        session.commit()
    return {"cleared": int(cleared)}


@router.post("/tuner/embed/kill")
def tuner_embed_kill() -> dict[str, object]:
    """Hard kill: stop any embed run after the current title, unload the model now.

    Frees the ~1.4G weights + GPU cache immediately. Next embed run reloads lazily.
    """
    from app.tuner.service import kill_embeddings

    return kill_embeddings()


@router.post("/tuner/rank")
def tuner_rank(req: TunerRankRequest) -> dict[str, object]:
    """Rank the isolated Tuner pool for one viewer with Rocchio relevance feedback.

    score = sim(like_centroid) − sim(not_centroid), computed live from the
    viewer's own votes (Convex tuner_feedback ids passed in). Explore fraction
    = 1/sqrt(1+votes): exploit top-score, explore near-zero (decision boundary).
    Returns ordered tmdb_ids + scores + embedded/pending counts. Never touches catalog.
    """
    import json as _json

    from sqlalchemy import select

    from app.db import Asset, SessionLocal, TunerTitle
    from app.tuner.service import explore_split, pool_vectors, rocchio_scores

    liked = [int(t) for t in (req.liked or []) if int(t) > 0][:200]
    disliked = [int(t) for t in (req.disliked or []) if int(t) > 0][:200]
    exclude = {int(t) for t in (req.exclude or []) if int(t) > 0}
    exclude |= set(liked) | set(disliked)
    limit = max(1, min(48, req.limit or 12))

    # Pool vectors (embedded only). No auto-harvest: the model loads ONLY
    # on explicit admin embed runs. Cold/empty pool returns feed order.
    vecs = pool_vectors()

    # Catalog exclusion (read-only id set — no catalog scoring).
    try:
        with SessionLocal() as session:
            catalog_ids = {
                tid for (tid,) in session.execute(select(Asset.tmdb_id).where(Asset.tmdb_id.is_not(None))).all()
            }
    except Exception:
        catalog_ids = set()
    exclude |= catalog_ids

    liked_vecs = [vecs[t] for t in liked if t in vecs]
    disliked_vecs = [vecs[t] for t in disliked if t in vecs]
    # No auto-harvest: the model loads ONLY on explicit admin embed runs.
    # Missing voted ids simply don't contribute vectors this round.

    scores = rocchio_scores(vecs, liked_vecs, disliked_vecs)
    n_votes = len(liked) + len(disliked)
    candidates = [(tid, s) for tid, s in scores.items() if tid not in exclude]

    def _apply_priority(
        items: list[dict[str, object]], pool: list[tuple[int, float]]
    ) -> list[dict[str, object]]:
        lane = [int(t) for t in (req.priority or []) if int(t) > 0][:24]
        if not lane:
            return items
        in_pool = {tid for tid, _ in pool}
        seen = {int(r["tmdb_id"]) for r in items if isinstance(r.get("tmdb_id"), int)}
        front = [
            {"tmdb_id": tid, "score": 0.0, "mode": "priority"}
            for tid in lane
            if tid in in_pool and tid not in exclude and tid not in seen
        ]
        return [*front, *items]

    if n_votes == 0:
        # No votes: pool order (insertion/popularity) — no fake scoring.
        ordered = sorted(candidates, key=lambda kv: kv[0])[: limit * 2]
        ranked = [{"tmdb_id": tid, "score": 0.0, "mode": "seed"} for tid, _ in ordered[:limit]]
        ranked = _apply_priority(ranked, candidates)[:limit]
        return {"ranked": ranked, "embedded": len(vecs), "votes": 0, "explore": limit}

    candidates.sort(key=lambda kv: kv[1], reverse=True)
    n_exploit, n_explore = explore_split(n_votes, min(limit, len(candidates)))
    exploit = [{"tmdb_id": tid, "score": round(float(s), 4), "mode": "exploit"} for tid, s in candidates[:n_exploit]]
    # Explore: closest to decision boundary (score nearest 0) among the rest.
    rest = candidates[n_exploit:]
    rest.sort(key=lambda kv: abs(kv[1]))
    explore = [{"tmdb_id": tid, "score": round(float(s), 4), "mode": "explore"} for tid, s in rest[:n_explore]]
    ranked = _apply_priority((exploit + explore)[:limit], candidates)[:limit]
    return {"ranked": ranked, "embedded": len(vecs), "votes": n_votes, "explore": n_explore}


@router.post("/radar/tuner")
def radar_tuner(req: RadarVotesRequest) -> dict[str, object]:
    """Acquisition Radar v2 — Tuner votes ONLY. No catalog seeds, no fixed weights.

    Per-user Rocchio affinity averaged across voting users (dynamic), direct
    evidence (likes−nots) with Wilson lower-bound confidence (dynamic median
    credibility), novelty = max cosine distance to catalog (dynamic nearest
    neighbor). Returns sortable columns, never one blended hardcoded score.

    Rows carry status ranked|pending (vector or not). Voted titles that have
    since been ingested are dropped and counted as acquired. The response
    carries the catalog fingerprint so the panel can detect ingest landings
    and re-evaluate without any model rerun.
    """
    import hashlib
    import json as _json

    from sqlalchemy import func, select

    from app.db import Asset, SessionLocal, TunerTitle
    from app.tuner.service import _cos, _centroid, catalog_vectors, pool_vectors, wilson_lower

    users = req.users or {}
    # Collect all voted ids across users.
    all_ids: set[int] = set()
    per_user: dict[str, tuple[list[int], list[int]]] = {}
    for uid, v in users.items():
        liked = [int(t) for t in (v.get("liked") or []) if int(t) > 0][:200]
        disliked = [int(t) for t in (v.get("disliked") or []) if int(t) > 0][:200]
        per_user[uid] = (liked, disliked)
        all_ids |= set(liked) | set(disliked)

    with SessionLocal() as session:
        catalog_mark = session.execute(
            select(func.count(Asset.id), func.max(Asset.updated_at)).where(Asset.state == "READY")
        ).one()
        catalog_ids = {
            int(tid)
            for (tid,) in session.execute(select(Asset.tmdb_id).where(Asset.tmdb_id.is_not(None))).all()
            if tid
        }
    catalog_version = {
        "count": int(catalog_mark[0] or 0),
        "max_updated_at": catalog_mark[1].isoformat() if catalog_mark[1] else None,
    }
    catalog_version["etag"] = hashlib.sha256(
        f"{catalog_version['count']}|{catalog_version['max_updated_at']}".encode()
    ).hexdigest()[:16]

    acquired = sorted(all_ids & catalog_ids)
    open_ids = all_ids - catalog_ids
    if not open_ids:
        return {"rows": [], "acquired": len(acquired), "catalog_version": catalog_version}

    vecs = pool_vectors(sorted(open_ids))
    # Never block radar on model load: unembedded voted ids get counts-only
    # rows below. Vectors land via explicit admin embed runs only.

    # Per-user preference vectors (Rocchio centroids).
    pref: dict[str, list[float] | None] = {}
    for uid, (liked, disliked) in per_user.items():
        lv = [vecs[t] for t in liked if t in vecs]
        dv = [vecs[t] for t in disliked if t in vecs]
        lc, nc = _centroid(lv), _centroid(dv)
        if lc is not None and nc is not None:
            # preference direction = like − not (renorm)
            import math as _m

            d = [a - b for a, b in zip(lc, nc)]
            n = _m.sqrt(sum(x * x for x in d))
            pref[uid] = [x / n for x in d] if n > 0 else lc
        else:
            pref[uid] = lc

    # Candidate universe: every voted title (demand exists by definition).
    catalog = catalog_vectors(limit=200)
    cat_list = list(catalog.values())

    # Dynamic credibility: median total votes across candidates.
    totals = {tid: sum(1 for _, (l, d) in per_user.items() if tid in l or tid in d) for tid in open_ids}
    med = sorted(totals.values())[len(totals) // 2] if totals else 1

    # Titles/meta for candidates (dossier carries overview/date/genres for the list).
    with SessionLocal() as session:
        rows = session.execute(
            select(TunerTitle.tmdb_id, TunerTitle.title, TunerTitle.dossier_json).where(
                TunerTitle.tmdb_id.in_(sorted(open_ids))
            )
        ).all()
    meta: dict[int, dict[str, object]] = {}
    for tid, title, dossier_json in rows:
        try:
            dossier = _json.loads(dossier_json or "{}")
            if not isinstance(dossier, dict):
                dossier = {}
        except Exception:
            dossier = {}
        meta[int(tid)] = {
            "title": title,
            "overview": dossier.get("overview") if isinstance(dossier.get("overview"), str) else None,
            "release_date": dossier.get("release_date") if isinstance(dossier.get("release_date"), str) else None,
            "release_year": dossier.get("year") or None,
            "genres": [str(g) for g in (dossier.get("genres") or []) if g][:6]
            if isinstance(dossier.get("genres"), list)
            else [],
        }

    # Client-known titles for pool-missing ids (counts-only rows stay informative).
    client_titles = {int(k): str(v) for k, v in (req.titles or {}).items()}

    out: list[dict[str, object]] = []
    for tid in sorted(open_ids):
        likes = sum(1 for _, (l, _) in per_user.items() if tid in l)
        nots = sum(1 for _, (_, d) in per_user.items() if tid in d)
        total = likes + nots
        ranked = tid in vecs
        if ranked:
            # Predicted affinity: mean cosine to each voting user's preference vector.
            sims = [_cos(vecs[tid], p) for p in pref.values() if p is not None]
            affinity = sum(sims) / len(sims) if sims else 0.0
            # Novelty: max distance to catalog + nearest catalog id unknown here (title-level only).
            nov = 1.0 - max([_cos(vecs[tid], c) for c in cat_list] or [0.0])
        else:
            affinity, nov = 0.0, 0.0
        demand = likes - nots
        conf = wilson_lower(likes, total)
        credibility = total / (total + med) if (total + med) > 0 else 0.0
        info = meta.get(tid)
        title = info["title"] if info else (client_titles.get(tid) or f"TMDB {tid}")
        out.append(
            {
                "tmdb_id": tid,
                "title": title,
                "overview": (info["overview"] if info else None),
                "release_date": (info["release_date"] if info else None),
                "release_year": (info["release_year"] if info else None),
                "genres": (info["genres"] if info else []),
                "status": "ranked" if ranked else "pending",
                "likes": likes,
                "nots": nots,
                "demand": demand,
                "wilson": round(conf, 4),
                "affinity": round(float(affinity), 4),
                "credibility": round(float(credibility), 4),
                "novelty": round(float(nov), 4),
                "voters": total,
            }
        )
    # Default order: demand desc, then wilson, then affinity — UI columns re-sort freely.
    out.sort(key=lambda r: (r["demand"], r["wilson"], r["affinity"]), reverse=True)
    return {"rows": out, "acquired": len(acquired), "catalog_version": catalog_version}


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
