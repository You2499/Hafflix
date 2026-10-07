from __future__ import annotations

import json
import os
import shutil
import stat
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, HTTPException, UploadFile, status

from sqlalchemy import delete, select

from app.config import settings
from app.db import (
    Asset,
    AssetVersion,
    AudioRendition,
    CastMember,
    IFrameSet,
    JobLog,
    JobStage,
    PlaybackQualification,
    PlaybackTelemetry,
    ProcessingJob,
    QCReport,
    Scene,
    SessionLocal,
    SourceFile,
    SubtitleTrack,
    ThumbnailEntry,
    ThumbnailSet,
    VideoRendition,
    WatchProgress,
    utc_now,
)
from app.domain.models import AssetMetadataUpdate
from app.storage.filesystem import LibraryStorage, media_file_url

router = APIRouter(prefix="/api/v3/assets", tags=["assets"])


def _force_rmtree(path: Path) -> None:
    if not path.exists():
        return

    def _remove_readonly(func, target_path, exc_info):
        try:
            os.chmod(target_path, stat.S_IWRITE | stat.S_IREAD | stat.S_IEXEC)
            func(target_path)
        except OSError:
            pass

    if path.is_file() or path.is_symlink():
        try:
            path.chmod(0o777)
            path.unlink()
        except OSError:
            pass
    elif path.is_dir():
        for root, dirs, files in os.walk(str(path)):
            for d in dirs:
                try:
                    os.chmod(os.path.join(root, d), 0o777)
                except OSError:
                    pass
            for f in files:
                try:
                    os.chmod(os.path.join(root, f), 0o777)
                except OSError:
                    pass
        shutil.rmtree(path, onerror=_remove_readonly)


def _analyze_tail(
    scenes: list[tuple[float, float, float]],
) -> dict[str, Any] | None:
    """Shared core: credits region + inner stinger spans.

    Walks the timeline backwards from the end. Low-complexity scenes extend
    the credits region; each high burst is tolerated only while stinger-
    sized (<=180s) and recorded as a span — the first longer burst is the
    film proper and stops the walk (its content is NOT a span). Only
    bursts at or after the final credits_start survive, so a long film
    tail can never masquerade as a stinger. Requires >=60s of dead air
    including a near-dead member.
    """
    if len(scenes) < 3:
        return None
    ordered = sorted(scenes, key=lambda item: item[0])
    ranked = sorted(item[2] for item in ordered)
    # Capped adaptive threshold: the 10th percentile adapts to generally
    # quiet films, but anything above 0.12 reads as content — an uncapped
    # percentile once swallowed half of Insidious (p10 = 0.19) as "dead".
    threshold = min(max(0.08, ranked[max(0, int(0.10 * (len(ranked) - 1)))]), 0.12)
    run_start: float | None = None
    dead_total = 0.0
    run_min = float("inf")
    burst: list[float] | None = None
    bursts: list[list[float]] = []
    for start, end, complexity in reversed(ordered):
        duration = max(0.0, end - start)
        if complexity <= threshold:
            run_start = start
            dead_total += duration
            run_min = min(run_min, complexity)
            if burst is not None:
                if burst[1] - burst[0] >= 3.0:
                    bursts.append(burst)
                burst = None
        else:
            if burst is None:
                burst = [start, end]
            else:
                burst[0] = start
            if burst[1] - burst[0] > 180.0:
                burst = None
                break
    if run_start is None or dead_total < 60.0 or run_min > 0.10:
        return None
    # Cliff guard: the boundary into the run must be a real drop into dead
    # air, not a gentle slope. A uniformly quiet film walks the whole
    # timeline (run reaches scene zero) or slopes in — both reject, which
    # is the safe direction (no suggestion beats a wrong one).
    first_start = ordered[0][0]
    if run_start <= first_start:
        return None
    prev_complexity: float | None = None
    for start, end, complexity in ordered:
        if start >= run_start:
            break
        prev_complexity = complexity
    if prev_complexity is None or not (
        prev_complexity > threshold and prev_complexity > 3.0 * max(run_min, 1e-6)
    ):
        return None
    spans = [
        {"start_seconds": round(b[0], 2), "end_seconds": round(b[1], 2)}
        for b in bursts
        if b[0] >= run_start
    ]
    return {
        "threshold": threshold,
        "run_start": run_start,
        "run_duration": round(dead_total, 2),
        "run_min": run_min,
        "spans": spans,
    }


def _suggest_credits_start(
    scenes: list[tuple[float, float, float]],
) -> dict[str, Any]:
    """Suggest a credit-roll start from analyzed scene complexity.

    Pure analysis over existing COMPLEXITY-stage rows — no worker, no source
    file needed (sources are pruned after publish). Credit rolls read as a
    long uncut trailing run at collapsed complexity (Insidious: one 491s
    scene at 0.0003 vs 0.12–0.68 elsewhere). Transparent and tunable:
    threshold is the 10th percentile floored at 0.08 and capped at 0.12,
    a valid run needs >=60s with a near-dead (<=0.10) member plus a real
    cliff into it (gentle slopes and whole-film runs reject).
    """
    if len(scenes) < 3:
        return {
            "suggested_start_seconds": None,
            "confidence": "none",
            "reason": "fewer than 3 analyzed scenes",
            "tail_run_seconds": 0.0,
            "scenes_analyzed": len(scenes),
            "post_credit_candidate_seconds": None,
            "stinger_spans": [],
        }
    ordered = sorted(scenes, key=lambda item: item[0])
    analysis = _analyze_tail(scenes)
    if analysis is None:
        return {
            "suggested_start_seconds": None,
            "confidence": "none",
            "reason": "no sustained low-complexity tail run found",
            "tail_run_seconds": 0.0,
            "scenes_analyzed": len(ordered),
            "post_credit_candidate_seconds": None,
            "stinger_spans": [],
        }
    run_start = analysis["run_start"]
    run_duration = analysis["run_duration"]
    run_min = analysis["run_min"]
    threshold = analysis["threshold"]
    spans = analysis["spans"]
    confidence = "high" if (run_duration >= 180.0 or run_min <= 0.02) else "medium"
    post_credit_candidate: float | None = spans[0]["start_seconds"] if spans else None
    return {
        "suggested_start_seconds": round(run_start, 2),
        "confidence": confidence,
        "reason": (
            f"trailing {run_duration:.0f}s at min complexity {run_min:.4f} "
            f"(threshold {threshold:.3f})"
        ),
        "tail_run_seconds": round(run_duration, 2),
        "scenes_analyzed": len(ordered),
        "post_credit_candidate_seconds": post_credit_candidate,
        "stinger_spans": spans,
    }


def _match_span_ends(
    scenes: list[tuple[float, float, float]],
    starts: list[dict[str, float | None]],
) -> list[dict[str, float | None]]:
    """Resolve each admin-marked stinger start to its end.

    A manually provided end always wins; only starts without one fall
    through to span derivation (open-ended when no span covers them).
    """
    analysis = _analyze_tail(scenes)
    spans = analysis["spans"] if analysis else []
    resolved: list[dict[str, float | None]] = []
    for row in starts:
        start = row["start_seconds"]
        end = row["end_seconds"]
        if end is None:
            for span in spans:
                if span["start_seconds"] <= start <= span["end_seconds"]:
                    end = span["end_seconds"]
                    break
        resolved.append({"start_seconds": start, "end_seconds": end})
    return resolved


def _stingers_of(asset: Asset) -> list[dict[str, float | None]]:
    """Canonical stinger list as [{start_seconds, end_seconds|null}].

    Reads post_credit_stingers_json in object or legacy-number form; when
    empty, a legacy single post_credits_at_seconds value is surfaced once
    (open-ended) so early markings are preserved into the next save.
    """
    import json

    def _coerce(item: Any) -> dict[str, float | None] | None:
        if isinstance(item, (int, float)) and float(item) >= 0:
            return {"start_seconds": float(item), "end_seconds": None}
        if isinstance(item, dict) and isinstance(item.get("start_seconds"), (int, float)):
            start = float(item["start_seconds"])
            end = item.get("end_seconds")
            if start < 0:
                return None
            return {
                "start_seconds": start,
                "end_seconds": float(end) if isinstance(end, (int, float)) and float(end) >= 0 else None,
            }
        return None

    try:
        raw = json.loads(asset.post_credit_stingers_json or "[]")
        if isinstance(raw, list):
            values = [row for row in (_coerce(item) for item in raw) if row is not None]
            if values:
                return sorted(values, key=lambda row: row["start_seconds"])
    except (ValueError, TypeError):
        pass
    if asset.post_credits_at_seconds is not None and asset.post_credits_at_seconds >= 0:
        return [{"start_seconds": float(asset.post_credits_at_seconds), "end_seconds": None}]
    return []


def _analyzed_scenes(
    session, asset_id: str
) -> tuple[dict[str, Any], list[tuple[float, float, float]]]:
    """Latest version's scenes plus suggestion (single loader for GET/PUT)."""
    versions = list(
        session.scalars(
            select(AssetVersion)
            .where(AssetVersion.asset_id == asset_id)
            .order_by(AssetVersion.version.desc())
        )
    )
    suggestion: dict[str, Any] = {
        "suggested_start_seconds": None,
        "confidence": "none",
        "reason": "no analyzed scenes on any version",
        "tail_run_seconds": 0.0,
        "scenes_analyzed": 0,
        "post_credit_candidate_seconds": None,
        "stinger_spans": [],
    }
    for version in versions:
        rows = list(
            session.scalars(
                select(Scene)
                .where(Scene.asset_version_id == version.id)
                .order_by(Scene.ordinal)
            )
        )
        if not rows:
            continue
        triples = [(row.start_seconds, row.end_seconds, row.complexity) for row in rows]
        return _suggest_credits_start(triples), triples
    return suggestion, []


def _credits_payload(
    session, asset: Asset, suggestion: dict[str, Any]
) -> dict[str, Any]:
    """Full credits state shape shared by GET and PUT (PUT must return the
    suggestion too — the admin UI reads state.suggestion off every response
    and a missing key crashes the panel)."""
    return {
        "asset_id": asset.id,
        "credits_start_seconds": asset.credits_start_seconds,
        "has_post_credits": bool(asset.has_post_credits),
        "post_credit_stingers": _stingers_of(asset),
        "suggestion": suggestion,
    }


@router.get("/{asset_id}/credits")
def get_asset_credits(asset_id: str) -> dict[str, Any]:
    """Current credit marking plus the analysis suggestion for the admin UI."""
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )
        suggestion, _ = _analyzed_scenes(session, asset_id)
        return _credits_payload(session, asset, suggestion)


@router.put("/{asset_id}/credits")
def set_asset_credits(asset_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Admin credit-roll marking: timestamp + post-credits flag.

    Persists to SQLite and mirrors to Convex (movies row, which drives the
    smart completion rules). Passing null credits_start_seconds clears the
    marking; has_post_credits without a timestamp is stored but inert.
    """
    raw_start = payload.get("credits_start_seconds", None)
    raw_flag = payload.get("has_post_credits", False)
    raw_stingers = payload.get("post_credit_stingers", None)

    def _parse_second(value: Any, name: str) -> float | None:
        if value is None:
            return None
        try:
            parsed = float(value)
        except (TypeError, ValueError):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"{name} must be a number or null",
            )
        if parsed < 0:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"{name} must be non-negative",
            )
        return parsed

    def _parse_stingers(value: Any) -> list[dict[str, float | None]]:
        # Accepts numbers (bare starts) or {start_seconds, end_seconds?}
        # objects. Manual ends are preserved verbatim; only starts without
        # one fall through to span derivation.
        if value is None:
            return []
        if not isinstance(value, list):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="post_credit_stingers must be an array",
            )
        parsed: list[dict[str, float | None]] = []
        for item in value:
            if isinstance(item, dict):
                start = _parse_second(item.get("start_seconds"), "post_credit_stingers[]")
                raw_end = item.get("end_seconds")
                end = _parse_second(raw_end, "post_credit_stingers[].end_seconds") if raw_end not in (None, "") else None
            else:
                start = _parse_second(item, "post_credit_stingers[]")
                end = None
            if start is None:
                continue
            parsed.append({"start_seconds": start, "end_seconds": end})
        parsed.sort(key=lambda row: row["start_seconds"])
        return parsed

    credits_start = _parse_second(raw_start, "credits_start_seconds")
    stingers = _parse_stingers(raw_stingers)
    has_post_credits = bool(raw_flag)

    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )
        if credits_start is not None and asset.duration_seconds:
            if credits_start > asset.duration_seconds:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="credits_start_seconds exceeds asset duration",
                )
        if asset.duration_seconds:
            for row in stingers:
                for key in ("start_seconds", "end_seconds"):
                    value = row.get(key)
                    if isinstance(value, (int, float)) and value > asset.duration_seconds:
                        raise HTTPException(
                            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                            detail="post_credit_stingers exceeds asset duration",
                        )
        # Resolve each marked start to its derived span end (open-ended when
        # the start sits in no detected span).
        _, triples = _analyzed_scenes(session, asset_id)
        resolved = _match_span_ends(triples, stingers)
        asset.credits_start_seconds = credits_start
        asset.has_post_credits = has_post_credits
        asset.post_credit_stingers_json = json.dumps(resolved)
        # Legacy single column is write-dead: always cleared so its
        # fallback in _stingers_of can never resurrect stale marks.
        asset.post_credits_at_seconds = None
        asset.updated_at = utc_now()
        session.commit()

    try:
        from app.storage.convex_sync import set_credits_in_convex

        set_credits_in_convex(asset_id, credits_start, has_post_credits, resolved or None)
    except Exception:
        pass

    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )
        suggestion, _ = _analyzed_scenes(session, asset_id)
        return _credits_payload(session, asset, suggestion)


@router.delete("/{asset_id}")
def delete_asset(asset_id: str) -> dict[str, str]:
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )

        storage = LibraryStorage(settings.library_root)

        # Remove published directories for this asset
        asset_published_dir = storage.library_root / "assets" / asset_id
        _force_rmtree(asset_published_dir)

        # Remove staging directories for this asset
        asset_staging_dir = storage.library_root / ".staging" / asset_id
        _force_rmtree(asset_staging_dir)
        alt_staging_dir = storage.library_root / "staging" / asset_id
        _force_rmtree(alt_staging_dir)

        # Remove state/publication intents for this asset
        intent_dir = storage.library_root / "state" / "publication-intents" / asset_id
        _force_rmtree(intent_dir)

        # Collect version IDs and job IDs for explicit cascade deletion in SQLite
        versions = session.scalars(select(AssetVersion).where(AssetVersion.asset_id == asset_id)).all()
        version_ids = [v.id for v in versions]
        jobs = session.scalars(select(ProcessingJob).where(ProcessingJob.asset_id == asset_id)).all()
        job_ids = [j.id for j in jobs]

        if job_ids:
            session.execute(delete(JobLog).where(JobLog.job_id.in_(job_ids)))
            session.execute(delete(JobStage).where(JobStage.job_id.in_(job_ids)))
            session.execute(delete(ProcessingJob).where(ProcessingJob.id.in_(job_ids)))

        if version_ids:
            thumb_sets = session.scalars(select(ThumbnailSet).where(ThumbnailSet.asset_version_id.in_(version_ids))).all()
            thumb_set_ids = [t.id for t in thumb_sets]
            if thumb_set_ids:
                session.execute(delete(ThumbnailEntry).where(ThumbnailEntry.thumbnail_set_id.in_(thumb_set_ids)))
                session.execute(delete(ThumbnailSet).where(ThumbnailSet.id.in_(thumb_set_ids)))

            session.execute(delete(SourceFile).where(SourceFile.asset_version_id.in_(version_ids)))
            session.execute(delete(VideoRendition).where(VideoRendition.asset_version_id.in_(version_ids)))
            session.execute(delete(AudioRendition).where(AudioRendition.asset_version_id.in_(version_ids)))
            session.execute(delete(SubtitleTrack).where(SubtitleTrack.asset_version_id.in_(version_ids)))
            session.execute(delete(Scene).where(Scene.asset_version_id.in_(version_ids)))
            session.execute(delete(IFrameSet).where(IFrameSet.asset_version_id.in_(version_ids)))
            session.execute(delete(QCReport).where(QCReport.asset_version_id.in_(version_ids)))
            session.execute(delete(PlaybackQualification).where(PlaybackQualification.asset_version_id.in_(version_ids)))
            session.execute(delete(AssetVersion).where(AssetVersion.id.in_(version_ids)))

        session.execute(delete(CastMember).where(CastMember.asset_id == asset_id))
        session.execute(delete(WatchProgress).where(WatchProgress.asset_id == asset_id))
        session.execute(delete(PlaybackTelemetry).where(PlaybackTelemetry.asset_id == asset_id))

        # Delete parent asset
        session.delete(asset)
        session.commit()

        # Delete from Convex in background (fire-and-forget)
        try:
            from app.storage.convex_sync import delete_movie_from_convex
            delete_movie_from_convex(asset_id)
        except Exception:
            pass

    return {"status": "deleted", "asset_id": asset_id}


@router.get("")
def list_assets() -> list[dict[str, Any]]:
    storage = LibraryStorage(settings.library_root)
    with SessionLocal() as session:
        rows = session.scalars(select(Asset).order_by(Asset.created_at.desc())).all()
        result: list[dict[str, Any]] = []
        healed = False
        for row in rows:
            # Custom poster upload is an explicit user choice and always takes priority
            custom_url = storage.custom_poster_url(row.id)
            if custom_url is not None:
                poster = custom_url
                if row.poster_url != custom_url:
                    row.poster_url = custom_url
                    healed = True
            else:
                poster = row.poster_url
                asset_dir = storage.library_root / "assets" / row.id
                if not poster:
                    if asset_dir.is_dir():
                        for candidate in asset_dir.glob("**/thumbnails/poster.webp"):
                            if candidate.is_file():
                                poster = media_file_url(row.id, str(candidate.relative_to(asset_dir)), candidate)
                                break
                    if not poster:
                        for v in range(10, 0, -1):
                            cand = storage.staged_version_dir(row.id, v) / "thumbnails" / "poster.webp"
                            if cand.is_file():
                                poster = media_file_url(row.id, "thumbnails/poster.webp", cand)
                                break
                elif poster:
                    prefix = f"/media/{row.id}/"
                    rel = poster.split("?")[0][len(prefix):] if poster.startswith(prefix) else None
                    poster_file = asset_dir / rel if rel else None
                    if poster_file is not None and poster_file.is_file():
                        poster = media_file_url(row.id, rel, poster_file)

            result.append(
                {
                    "id": row.id,
                    "title": row.title,
                    "state": row.state,
                    "durationSeconds": row.duration_seconds,
                    "posterUrl": poster,
                    "releaseYear": row.release_year,
                    "synopsis": row.synopsis,
                    "masterManifestUrl": row.master_manifest_url or "",
                    "quality": json.loads(row.quality_badges_json or "{}"),
                }
            )
        if healed:
            session.commit()
        return result


@router.patch("/{asset_id}/metadata")
def update_asset_metadata(asset_id: str, payload: AssetMetadataUpdate) -> dict[str, Any]:
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )

        if payload.title is not None:
            clean_title = payload.title.strip()
            if clean_title:
                asset.title = clean_title
                jobs = session.scalars(select(ProcessingJob).where(ProcessingJob.asset_id == asset_id)).all()
                for j in jobs:
                    j.title = clean_title

        if payload.release_year is not None:
            asset.release_year = payload.release_year

        if payload.synopsis is not None:
            asset.synopsis = payload.synopsis.strip()

        if payload.poster_url is not None:
            asset.poster_url = payload.poster_url.strip() or None

        asset.updated_at = utc_now()
        session.commit()

        # ── Convex sync for published assets (best-effort) ───────────
        if asset.state == "READY":
            try:
                from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
                from app.analysis.tint_extractor import extract_tint_from_image_path
                import json as _json

                storage = LibraryStorage(settings.library_root)
                badges = _json.loads(asset.quality_badges_json or "{}")

                # Resolve best available poster on disk for tint extraction
                poster_path = None
                asset_dir = storage.library_root / "assets" / asset.id
                for candidate in [
                    asset_dir / "title-treatment-source.webp",
                    asset_dir / "title-treatment-source.png",
                    storage.library_root / "assets" / asset.id / "poster_custom.webp",
                    storage.library_root / "assets" / asset.id / "poster_custom.png",
                    asset_dir / "thumbnails" / "poster.webp",
                ]:
                    if candidate.is_file():
                        poster_path = candidate
                        break

                backdrop_path = None
                if getattr(asset, "backdrop_url", None):
                    b_url = asset.backdrop_url.split("?")[0]
                    prefix = f"/media/{asset.id}/"
                    if b_url.startswith(prefix):
                        cand = asset_dir / b_url[len(prefix):]
                        if cand.is_file():
                            backdrop_path = cand

                if not backdrop_path:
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

                sync_payload = build_sync_payload(
                    asset_id=asset.id,
                    title=asset.title,
                    synopsis=asset.synopsis,
                    release_year=asset.release_year,
                    runtime_min=asset.runtime_min if hasattr(asset, "runtime_min") else None,
                    genres=[],
                    poster_url=asset.poster_url,
                    backdrop_url=asset.backdrop_url if hasattr(asset, "backdrop_url") else None,
                    duration_seconds=asset.duration_seconds or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    poster_tint=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                )
                sync_movie_to_convex(sync_payload)
            except Exception:
                pass

        return {
            "success": True,
            "id": asset.id,
            "title": asset.title,
            "releaseYear": asset.release_year,
            "synopsis": asset.synopsis,
            "posterUrl": asset.poster_url,
        }


@router.post("/{asset_id}/poster")
async def upload_asset_poster(asset_id: str, file: UploadFile = File(...)) -> dict[str, Any]:
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )

        filename = file.filename or "poster.webp"
        ext = Path(filename).suffix.lower()
        if ext not in [".webp", ".jpg", ".jpeg", ".png"]:
            ext = ".webp"

        storage = LibraryStorage(settings.library_root)
        # Store strictly in the asset's folder so deleting the movie removes all files.
        # replace_custom_poster also clears other-extension leftovers first.
        target_file = storage.replace_custom_poster(asset_id, ext)
        content = await file.read()
        target_file.write_bytes(content)

        poster_url = media_file_url(asset_id, f"poster_custom{ext}", target_file)
        asset.poster_url = poster_url
        asset.updated_at = utc_now()
        session.commit()

        # Extract dominant tint from the newly uploaded poster
        from app.analysis.tint_extractor import extract_tint_from_image_path
        poster_tint = extract_tint_from_image_path(target_file)

        # Resolve backdrop tint if available
        asset_dir = storage.library_root / "assets" / asset_id
        backdrop_path = None
        if getattr(asset, "backdrop_url", None):
            b_url = asset.backdrop_url.split("?")[0]
            prefix = f"/media/{asset_id}/"
            if b_url.startswith(prefix):
                cand = asset_dir / b_url[len(prefix):]
                if cand.is_file():
                    backdrop_path = cand

        if not backdrop_path:
            for candidate in [
                storage.library_root / "assets" / asset_id / "backdrop_custom.webp",
                storage.library_root / "assets" / asset_id / "backdrop_custom.png",
                asset_dir / "tmdb" / "backdrop.jpg",
                asset_dir / "thumbnails" / "backdrop.webp",
            ]:
                if candidate.is_file():
                    backdrop_path = candidate
                    break

        backdrop_tint = extract_tint_from_image_path(backdrop_path)

        # If already published, sync updated poster & tints to Convex immediately
        if asset.state == "READY":
            try:
                from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
                badges = json.loads(asset.quality_badges_json or "{}")
                treatment_path = storage.library_root / "assets" / asset_id / "title-treatment.png"
                treatment_url = (
                    media_file_url(asset_id, "title-treatment.png", treatment_path)
                    if treatment_path.is_file()
                    else None
                )
                sync_payload = build_sync_payload(
                    asset_id=asset.id,
                    title=asset.title,
                    synopsis=asset.synopsis,
                    release_year=asset.release_year,
                    runtime_min=asset.runtime_min if hasattr(asset, "runtime_min") else None,
                    genres=[],
                    poster_url=poster_url,
                    backdrop_url=asset.backdrop_url if hasattr(asset, "backdrop_url") else None,
                    duration_seconds=asset.duration_seconds or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    poster_tint=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                )
                sync_movie_to_convex(sync_payload)
            except Exception:
                pass

        return {
            "success": True,
            "posterUrl": poster_url,
            "assetId": asset_id,
            "tintColor": poster_tint,
            "posterTint": poster_tint,
            "backdropTint": backdrop_tint,
        }


@router.post("/{asset_id}/backdrop")
async def upload_asset_backdrop(asset_id: str, file: UploadFile = File(...)) -> dict[str, Any]:
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )

        filename = file.filename or "backdrop.webp"
        ext = Path(filename).suffix.lower()
        if ext not in [".webp", ".jpg", ".jpeg", ".png"]:
            ext = ".webp"

        storage = LibraryStorage(settings.library_root)
        target_file = storage.replace_custom_backdrop(asset_id, ext)
        content = await file.read()
        target_file.write_bytes(content)

        backdrop_url = media_file_url(asset_id, f"backdrop_custom{ext}", target_file)
        asset.backdrop_url = backdrop_url
        asset.updated_at = utc_now()
        session.commit()

        # Extract dominant tint from the newly uploaded backdrop
        from app.analysis.tint_extractor import extract_tint_from_image_path
        backdrop_tint = extract_tint_from_image_path(target_file)

        # Resolve poster tint if available
        asset_dir = storage.library_root / "assets" / asset_id
        poster_path = None
        for candidate in [
            asset_dir / "title-treatment-source.webp",
            asset_dir / "title-treatment-source.png",
            storage.library_root / "assets" / asset_id / "poster_custom.webp",
            storage.library_root / "assets" / asset_id / "poster_custom.png",
            asset_dir / "thumbnails" / "poster.webp",
        ]:
            if candidate.is_file():
                poster_path = candidate
                break

        poster_tint = extract_tint_from_image_path(poster_path)

        # If already published, sync updated backdrop & tints to Convex immediately
        if asset.state == "READY":
            try:
                from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
                badges = json.loads(asset.quality_badges_json or "{}")
                treatment_path = storage.library_root / "assets" / asset_id / "title-treatment.png"
                treatment_url = (
                    media_file_url(asset_id, "title-treatment.png", treatment_path)
                    if treatment_path.is_file()
                    else None
                )
                sync_payload = build_sync_payload(
                    asset_id=asset.id,
                    title=asset.title,
                    synopsis=asset.synopsis,
                    release_year=asset.release_year,
                    runtime_min=asset.runtime_min if hasattr(asset, "runtime_min") else None,
                    genres=[],
                    poster_url=asset.poster_url,
                    backdrop_url=backdrop_url,
                    duration_seconds=asset.duration_seconds or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    poster_tint=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                )
                sync_movie_to_convex(sync_payload)
            except Exception:
                pass

        return {
            "success": True,
            "backdropUrl": backdrop_url,
            "assetId": asset_id,
            "backdropTint": backdrop_tint,
            "posterTint": poster_tint,
        }

