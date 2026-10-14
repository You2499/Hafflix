"""Isolated Tuner pool: supercharged TMDB docs + 256d vectors + Rocchio ranking.

Never touches Asset / catalog taste / spotlight. Powers Tuner deck ranking
+ Acquisition Radar v2 only.
"""
from __future__ import annotations

import io
import json
import logging
import math
import threading
import time
import urllib.request
from typing import Any

log = logging.getLogger(__name__)

_EMBED_LOCK = threading.Lock()
_HARVEST_LOCK = threading.Lock()
_HARVEST_THREAD: threading.Thread | None = None
_HARVEST_RUNNING = False
_HARVEST_STOP = threading.Event()
_LAST_EMBED_USE = 0.0


def _touch_embed_use() -> None:
    global _LAST_EMBED_USE
    _LAST_EMBED_USE = time.monotonic()


def model_loaded() -> bool:
    """True while the 1.4G model sits in RAM (API process)."""
    try:
        from app.analysis.embedding import embedding_engine

        return embedding_engine._model is not None
    except Exception:
        return False


def kill_embeddings() -> dict[str, object]:
    """Hard kill: stop any harvest after the current title, unload the model now.

    Frees the ~1.4G weights + GPU cache immediately. Safe to call anytime;
    the next explicit embed run reloads lazily.
    """
    _HARVEST_STOP.set()
    with _EMBED_JOBS_LOCK:
        for job in _EMBED_JOBS.values():
            if job["state"] == "running":
                job["state"] = "stopping"
    try:
        from app.analysis.embedding import embedding_engine

        embedding_engine.unload()
    except Exception as exc:
        log.warning("[TUNER] kill unload failed: %s", exc)
    import gc

    gc.collect()
    try:
        import torch

        if torch.backends.mps.is_available():
            torch.mps.empty_cache()
        elif torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
    # Leave _HARVEST_STOP set so a mid-encode job still exits after the
    # current title; the next explicit run clears it.
    return {"loaded": False, "harvest_running": False}


def maybe_unload_idle(idle_seconds: float = 600.0) -> bool:
    try:
        from app.analysis.embedding import embedding_engine
    except Exception:
        return False
    if time.monotonic() - _LAST_EMBED_USE < idle_seconds:
        return False
    return embedding_engine.maybe_unload_idle(idle_seconds)


def _cos(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    s = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na <= 0 or nb <= 0:
        return 0.0
    return max(-1.0, min(1.0, s / (na * nb)))


def _centroid(vecs: list[list[float]]) -> list[float] | None:
    if not vecs:
        return None
    dim = len(vecs[0])
    if any(len(v) != dim for v in vecs):
        return None
    mean = [sum(v[i] for v in vecs) / len(vecs) for i in range(dim)]
    n = math.sqrt(sum(x * x for x in mean))
    if n <= 0:
        return None
    return [x / n for x in mean]


def rocchio_scores(
    pool_vecs: dict[int, list[float]],
    liked_vecs: list[list[float]],
    disliked_vecs: list[list[float]],
) -> dict[int, float]:
    """score = sim(like_centroid) − sim(not_centroid). No hardcoded weights."""
    like_c = _centroid(liked_vecs)
    not_c = _centroid(disliked_vecs)
    out: dict[int, float] = {}
    for tid, vec in pool_vecs.items():
        s = 0.0
        if like_c is not None:
            s += _cos(vec, like_c)
        if not_c is not None:
            s -= _cos(vec, not_c)
        out[tid] = s
    return out


def explore_split(n_votes: int, n_cards: int) -> tuple[int, int]:
    """Explore/exploit counts from vote volume only: explore = 1/sqrt(1+votes)."""
    if n_cards <= 0:
        return (0, 0)
    if n_votes <= 0:
        return (n_cards, 0)
    frac = 1.0 / math.sqrt(1.0 + n_votes)
    n_explore = min(n_cards, max(1, round(n_cards * frac)))
    return (n_cards - n_explore, n_explore)


def wilson_lower(likes: int, total: int, z: float = 1.96) -> float:
    """Wilson score lower bound for like-rate confidence (no priors)."""
    if total <= 0:
        return 0.0
    p = likes / total
    denom = 1.0 + z * z / total
    center = p + z * z / (2 * total)
    margin = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total))
    return max(0.0, (center - margin) / denom)


def fetch_poster_images(poster_path: str | None, backdrop_paths: list[str]) -> list[Any]:
    """Download poster + up to 2 backdrops to PIL RGB (keyframe substitutes)."""
    from PIL import Image

    from app.tmdb.client import TMDB_IMAGE_BASE

    paths = [p for p in [poster_path, *backdrop_paths[:2]] if p]
    images: list[Any] = []
    for p in paths[:3]:
        try:
            url = f"{TMDB_IMAGE_BASE}/w500{p}"
            req = urllib.request.Request(url, headers={"Accept": "image/*"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = resp.read()
            if len(data) < 1024:
                continue
            img = Image.open(io.BytesIO(data)).convert("RGB")
            img.load()
            images.append(img)
            if len(images) >= 3:
                break
        except Exception:
            continue
    return images


def ensure_tuner_title(tmdb_id: int) -> dict[str, Any] | None:
    """Enrich + embed one TMDB id into tuner_titles (idempotent, cached)."""
    import json as _json

    from app.analysis.embedding import build_tuner_document, embedding_engine
    from app.config import settings
    from app.db import SessionLocal, TunerTitle, utc_now
    from app.tmdb.client import TmdbClient

    with SessionLocal() as session:
        existing = session.get(TunerTitle, tmdb_id)
        if existing is not None and existing.embedding_json:
            try:
                return {
                    "tmdb_id": tmdb_id,
                    "title": existing.title,
                    "doc_text": existing.doc_text,
                    "dossier": _json.loads(existing.dossier_json or "{}"),
                    "embedding": _json.loads(existing.embedding_json),
                    "popularity": existing.popularity,
                }
            except Exception:
                pass

    try:
        client = TmdbClient(settings.tmdb_read_token)
        enriched = client.tuner_enriched(tmdb_id)
    except Exception as exc:
        log.warning("[TUNER] enrich %s failed: %s", tmdb_id, exc)
        return None
    if not enriched or not enriched.get("title"):
        return None

    from app.analysis.embedding import build_tuner_document as _build

    doc, dossier = _build(enriched)
    poster_path = dossier.get("poster_path") if isinstance(dossier, dict) else None
    backdrops = dossier.get("backdrop_paths") if isinstance(dossier, dict) else []
    images = fetch_poster_images(
        poster_path if isinstance(poster_path, str) else None,
        backdrops if isinstance(backdrops, list) else [],
    )
    with _EMBED_LOCK:
        try:
            vec = embedding_engine.embed_tuner_title(doc, images)
            _touch_embed_use()
        except Exception as exc:
            log.warning("[TUNER] embed %s failed: %s", tmdb_id, exc)
            return None
        finally:
            for im in images:
                try:
                    im.close()
                except Exception:
                    pass

    with SessionLocal() as session:
        row = session.get(TunerTitle, tmdb_id)
        payload = {
            "title": str(enriched.get("title") or ""),
            "doc_text": doc,
            "dossier_json": _json.dumps(dossier),
            "embedding_json": _json.dumps(vec),
            "model_id": embedding_engine.model_id,
            "sources_json": _json.dumps([]),
            "popularity": float(enriched.get("popularity") or 0.0) if isinstance(enriched.get("popularity"), (int, float)) else None,
            "embedded_at": utc_now(),
            "updated_at": utc_now(),
        }
        if row is None:
            session.add(TunerTitle(tmdb_id=tmdb_id, **payload))
        else:
            for k, v in payload.items():
                setattr(row, k, v)
        session.commit()

    maybe_unload_idle()
    return {"tmdb_id": tmdb_id, "title": str(enriched.get("title") or ""), "doc_text": doc, "dossier": dossier, "embedding": vec}


def harvest_pool(limit: int = 60, page: int = 1) -> int:
    """Grow the pool from the 6 TMDB lists (daemon, best-effort, idempotent)."""
    from app.db import SessionLocal, TunerTitle

    try:
        from app.config import settings
        from app.tmdb.client import TmdbClient

        client = TmdbClient(settings.tmdb_read_token)
    except Exception:
        return 0

    try:
        from sqlalchemy import select

        with SessionLocal() as session:
            have = {int(tid) for (tid,) in session.execute(select(TunerTitle.tmdb_id)).all()}
    except Exception as exc:
        log.warning("[TUNER] harvest pool read failed: %s", exc)
        have = set()

    candidates: list[int] = []
    for source in ("trending", "popular", "top_rated", "now_playing", "upcoming", "acclaimed"):
        try:
            for hit in client.tuner_feed_source(source, page):
                tid = int(hit.get("tmdb_id") or 0)
                if tid > 0 and tid not in have and tid not in candidates:
                    candidates.append(tid)
                if len(candidates) >= limit:
                    break
        except Exception:
            continue
        if len(candidates) >= limit:
            break

    done = 0
    failed = 0
    for tid in candidates[:limit]:
        if _HARVEST_STOP.is_set():
            break
        try:
            if ensure_tuner_title(tid):
                done += 1
                have.add(tid)
            else:
                failed += 1
        except Exception as exc:
            failed += 1
            log.warning("[TUNER] harvest title %s failed: %s", tid, exc)
            continue
    if done == 0 and failed > 0:
        log.warning("[TUNER] harvest embedded 0/%s (all failed — check TMDB/model)", len(candidates[:limit]))
    return done


def embed_missing(tmdb_ids: list[int], limit: int = 24) -> dict[str, object]:
    """Explicit admin-triggered embed: enrich + vector the given ids, sync.

    Bounded per call so the admin panel stays responsive; call repeatedly
    until pending hits 0. Returns per-call counts + failing ids.
    """
    from sqlalchemy import select

    from app.db import SessionLocal, TunerTitle

    wanted = [int(t) for t in (tmdb_ids or []) if int(t) > 0][: max(1, min(200, limit))]
    if not wanted:
        return {"embedded": 0, "failed": 0, "pending": 0, "failed_ids": []}
    with SessionLocal() as session:
        have_rows = session.execute(
            select(TunerTitle.tmdb_id).where(
                TunerTitle.tmdb_id.in_(wanted), TunerTitle.embedding_json.is_not(None)
            )
        ).all()
    have = {int(r[0]) for r in have_rows}
    missing = [t for t in wanted if t not in have]
    done = 0
    failed_ids: list[int] = []
    for tid in missing:
        if _HARVEST_STOP.is_set():
            break
        try:
            if ensure_tuner_title(tid):
                done += 1
            else:
                failed_ids.append(tid)
        except Exception as exc:
            log.warning("[TUNER] embed-run title %s failed: %s", tid, exc)
            failed_ids.append(tid)
    return {
        "embedded": done,
        "failed": len(failed_ids),
        "pending": max(0, len(missing) - done - len(failed_ids)),
        "failed_ids": failed_ids,
    }


def ensure_harvest_async(limit: int = 60) -> None:
    """Start one daemon harvest thread (single-flight). Never blocks requests."""
    global _HARVEST_THREAD, _HARVEST_RUNNING
    with _HARVEST_LOCK:
        if _HARVEST_RUNNING and _HARVEST_THREAD is not None and _HARVEST_THREAD.is_alive():
            return
        _HARVEST_RUNNING = True

        def _run() -> None:
            global _HARVEST_RUNNING
            try:
                harvest_pool(limit=limit)
            except Exception as exc:
                log.warning("[TUNER] harvest failed: %s", exc)
            finally:
                with _HARVEST_LOCK:
                    _HARVEST_RUNNING = False
                maybe_unload_idle(idle_seconds=60.0)

        _HARVEST_THREAD = threading.Thread(target=_run, name="tuner-harvest", daemon=True)
        _HARVEST_THREAD.start()


# Explicit admin embed jobs: POST returns instantly with a job id; the model
# (1.4G first load + per-title enrich/encode) runs in a daemon thread while
# the panel polls for progress. Kill stops after the current title.
_EMBED_JOBS: dict[str, dict[str, Any]] = {}
_EMBED_JOBS_LOCK = threading.Lock()


def start_embed_job(tmdb_ids: list[int]) -> dict[str, Any]:
    """Start one embed job (single-flight — a running job is returned as-is)."""
    import uuid

    _HARVEST_STOP.clear()
    wanted = [int(t) for t in (tmdb_ids or []) if int(t) > 0]
    # Preserve order, dedupe.
    seen: set[int] = set()
    queue = [t for t in wanted if not (t in seen or seen.add(t))]
    with _EMBED_JOBS_LOCK:
        for job_id, job in _EMBED_JOBS.items():
            if job["state"] == "running":
                return {"job_id": job_id, **job_status(job_id)}
        job_id = uuid.uuid4().hex[:12]
        _EMBED_JOBS[job_id] = {
            "state": "running",
            "queue": queue,
            "done": 0,
            "failed": 0,
            "failed_ids": [],
            "current": None,
            "error": None,
        }

    def _run() -> None:
        job = _EMBED_JOBS[job_id]
        try:
            for tid in queue:
                if _HARVEST_STOP.is_set():
                    job["state"] = "stopped"
                    break
                job["current"] = tid
                try:
                    if ensure_tuner_title(tid):
                        job["done"] += 1
                    else:
                        job["failed"] += 1
                        job["failed_ids"].append(tid)
                except Exception as exc:
                    log.warning("[TUNER] embed job %s title %s failed: %s", job_id, tid, exc)
                    job["failed"] += 1
                    job["failed_ids"].append(tid)
            else:
                job["state"] = "done"
        except Exception as exc:
            job["state"] = "error"
            job["error"] = str(exc)
        finally:
            job["current"] = None

    threading.Thread(target=_run, name=f"tuner-embed-{job_id}", daemon=True).start()
    return {"job_id": job_id, **job_status(job_id)}


def job_status(job_id: str) -> dict[str, Any]:
    job = _EMBED_JOBS.get(job_id)
    if job is None:
        return {"state": "unknown", "done": 0, "failed": 0, "total": 0, "pending": 0}
    total = len(job["queue"])
    finished = job["done"] + job["failed"]
    return {
        "state": job["state"],
        "done": job["done"],
        "failed": job["failed"],
        "failed_ids": list(job["failed_ids"])[:12],
        "total": total,
        "pending": max(0, total - finished),
        "current": job["current"],
        "error": job["error"],
    }


def pool_vectors(tmdb_ids: list[int] | None = None) -> dict[int, list[float]]:
    """Load embedded vectors for ids (or whole pool when None)."""
    import json as _json
    from sqlalchemy import select

    from app.db import SessionLocal, TunerTitle

    out: dict[int, list[float]] = {}
    with SessionLocal() as session:
        q = select(TunerTitle.tmdb_id, TunerTitle.embedding_json)
        if tmdb_ids:
            q = q.where(TunerTitle.tmdb_id.in_(tmdb_ids))
        for tid, emb_json in session.execute(q).all():
            if not emb_json:
                continue
            try:
                vec = _json.loads(emb_json)
                if isinstance(vec, list) and len(vec) == 256:
                    out[int(tid)] = [float(x) for x in vec]
            except Exception:
                continue
    return out


def catalog_vectors(limit: int = 200) -> dict[str, list[float]]:
    """Catalog vectors for novelty (nearest-neighbor distance). Capped."""
    import json as _json
    from sqlalchemy import select

    from app.db import Asset

    out: dict[str, list[float]] = {}
    try:
        from app.db import SessionLocal

        with SessionLocal() as session:
            rows = session.execute(select(Asset.id, Asset.embedding_json).limit(limit)).all()
            for aid, emb_json in rows:
                if not emb_json:
                    continue
                try:
                    vec = _json.loads(emb_json)
                    if isinstance(vec, list) and len(vec) == 256:
                        out[str(aid)] = [float(x) for x in vec]
                except Exception:
                    continue
    except Exception:
        pass
    return out
