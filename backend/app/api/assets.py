from __future__ import annotations

import json
import os
import re
import shutil
import stat
import subprocess
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, HTTPException, UploadFile, status

from sqlalchemy import delete, select

from app.config import settings
from app.media.videotoolbox import VT_INPUT, download_filter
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
from app.domain.models import AssetMetadataUpdate, UpdateChipsPayload
from app.storage.filesystem import LibraryStorage, media_file_url
from app.storage.paths import published_root

import logging
log = logging.getLogger(__name__)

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
    fallback_spans: list[dict[str, float | None]] | None = None,
) -> list[dict[str, float | None]]:
    """Resolve each admin-marked stinger start to its end.

    A manually provided end always wins; only starts without one fall
    through to span derivation (open-ended when no span covers them).
    """
    analysis = _analyze_tail(scenes)
    spans = analysis["spans"] if analysis else (fallback_spans or [])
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


_FADE_CREDITS_CACHE: dict[Any, dict[str, Any]] = {}


def _resolve_published_dir(asset_id: str, version: int) -> Path | None:
    candidate = published_root(settings.library_root, asset_id, version)
    if candidate.is_dir():
        return candidate
    f = Path(__file__).resolve()
    alt = f.parent.parent.parent / "cinema" / "library" / "assets" / asset_id / "versions" / f"v{version:03d}" / "published"
    if alt.is_dir():
        return alt
    alt2 = f.parent.parent.parent.parent / "backend" / "cinema" / "library" / "assets" / asset_id / "versions" / f"v{version:03d}" / "published"
    if alt2.is_dir():
        return alt2
    return None


def _probe_trickplay_luminance(
    published_dir: Path,
    total_duration: float,
    ffmpeg_binary: str = "ffmpeg",
) -> list[tuple[float, float]]:
    iframe_m3u8 = published_dir / "trickplay" / "iframe.m3u8"
    if not iframe_m3u8.is_file():
        return []

    tail_start = max(0.0, total_duration - 900.0)
    tail_start = max(tail_start, total_duration * 0.75)
    cmd = [
        ffmpeg_binary or shutil.which("ffmpeg") or "ffmpeg",
        "-hide_banner",
        "-ss",
        str(tail_start),
        *VT_INPUT,
        "-i",
        str(iframe_m3u8),
        "-vf",
        f"fps=1/2,scale_vt=160:90,{download_filter(False)},signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
        "-f",
        "null",
        "-",
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=12.0)
        pts_re = re.compile(r"pts_time:([0-9.]+)")
        yavg_re = re.compile(r"lavfi\.signalstats\.YAVG=([0-9.]+)")
        cur_time: float | None = None
        samples: list[tuple[float, float]] = []
        for line in proc.stdout.splitlines():
            m_pts = pts_re.search(line)
            if m_pts:
                cur_time = tail_start + float(m_pts.group(1))
            m_yavg = yavg_re.search(line)
            if m_yavg and cur_time is not None:
                samples.append((cur_time, float(m_yavg.group(1))))
                cur_time = None
        return samples
    except Exception:
        return []


def _probe_vtt_atlas(
    published_dir: Path,
    total_duration: float,
) -> list[tuple[float, float]]:
    vtt_path = published_dir / "thumbnails" / "thumbs.vtt"
    if not vtt_path.is_file():
        return []
    try:
        from PIL import Image
        import numpy as np
    except ImportError:
        return []

    thumbs_dir = vtt_path.parent
    tail_start = max(0.0, total_duration - 900.0)
    tail_start = max(tail_start, total_duration * 0.75)

    cue_re = re.compile(r"(\d+:\d+:\d+(?:\.\d+)?)\s*-->\s*(\d+:\d+:\d+(?:\.\d+)?)")
    img_re = re.compile(r"([^?#]+)\S*#xywh=(\d+),(\d+),(\d+),(\d+)")

    def _parse_time(ts_str: str) -> float:
        parts = ts_str.strip().split(":")
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
        elif len(parts) == 2:
            return int(parts[0]) * 60 + float(parts[1])
        return float(ts_str)

    cues: list[dict[str, Any]] = []
    try:
        with open(vtt_path, "r", encoding="utf-8") as f:
            lines = f.readlines()
        i = 0
        while i < len(lines):
            m = cue_re.match(lines[i].strip())
            if m:
                start_t = _parse_time(m.group(1))
                end_t = _parse_time(m.group(2))
                i += 1
                if i < len(lines):
                    img_m = img_re.search(lines[i].strip())
                    if img_m and start_t >= tail_start:
                        cues.append({
                            "start": start_t,
                            "end": end_t,
                            "file": img_m.group(1),
                            "x": int(img_m.group(2)),
                            "y": int(img_m.group(3)),
                            "w": int(img_m.group(4)),
                            "h": int(img_m.group(5)),
                        })
            i += 1
        atlas_cache: dict[str, Any] = {}
        samples: list[tuple[float, float]] = []
        for c in cues:
            fn = c["file"]
            atlas_file = thumbs_dir / fn
            if not atlas_file.is_file():
                continue
            if fn not in atlas_cache:
                atlas_cache[fn] = Image.open(atlas_file).convert("L")
            img = atlas_cache[fn]
            crop = img.crop((c["x"], c["y"], c["x"] + c["w"], c["y"] + c["h"]))
            arr = np.array(crop)
            samples.append((c["start"], float(np.mean(arr))))
        return samples
    except Exception:
        return []


def _detect_tail_fade_credits(
    published_dir: Path | None,
    total_duration: float,
    ffmpeg_binary: str = "ffmpeg",
) -> dict[str, Any] | None:
    if published_dir is None or not published_dir.is_dir() or total_duration < 120.0:
        return None

    cache_key: Any = (str(published_dir), round(total_duration, 2))
    try:
        cache_key = (str(published_dir), round(total_duration, 2), published_dir.stat().st_mtime)
    except OSError:
        pass
    if cache_key in _FADE_CREDITS_CACHE:
        return _FADE_CREDITS_CACHE[cache_key]

    # Attempt trickplay iframe keyframe probe first (highest resolution, very fast)
    samples = _probe_trickplay_luminance(published_dir, total_duration, ffmpeg_binary)
    if not samples:
        # Fallback to thumbnail atlas
        samples = _probe_vtt_atlas(published_dir, total_duration)

    if not samples:
        return None

    threshold = 32.0
    run_start: float | None = None
    dead_total = 0.0
    stinger_bursts: list[list[float]] = []
    current_burst: list[float] | None = None

    for i in range(len(samples) - 1, -1, -1):
        t, y = samples[i]
        prev_t = samples[i - 1][0] if i > 0 else t
        dt = max(t - prev_t, 2.0)

        if y <= threshold:
            run_start = t
            dead_total += dt
            if current_burst is not None:
                b_dur = current_burst[1] - current_burst[0]
                if b_dur >= 20.0 and current_burst[1] <= total_duration - 20.0:
                    stinger_bursts.append(current_burst)
                current_burst = None
        else:
            if current_burst is None:
                current_burst = [t, t]
            else:
                current_burst[0] = t
            if (current_burst[1] - current_burst[0]) > 180.0:
                current_burst = None
                break

    if run_start is None or dead_total < 60.0:
        return None

    # Refine transition timestamp if previous sample was a fade into darkness
    refined_start = run_start
    prev_samples = [s for s in samples if s[0] < run_start]
    if prev_samples:
        last_prev_t, last_prev_y = prev_samples[-1]
        if last_prev_y > threshold:
            next_sample = next((s for s in samples if s[0] >= run_start), None)
            if next_sample:
                y0, y1 = last_prev_y, next_sample[1]
                t0, t1 = last_prev_t, next_sample[0]
                if y0 != y1:
                    interp_t = t0 + (t1 - t0) * ((y0 - threshold) / (y0 - y1))
                    refined_start = max(t0, min(t1, interp_t))

    confidence = (
        "high"
        if (dead_total >= 180.0 or (dead_total / max(total_duration - run_start, 1e-6)) >= 0.70)
        else "medium"
    )
    stinger_spans = [
        {"start_seconds": round(b[0], 2), "end_seconds": round(b[1], 2)}
        for b in reversed(stinger_bursts)
        if b[0] >= refined_start
    ]
    post_candidate = stinger_spans[0]["start_seconds"] if stinger_spans else None

    result = {
        "suggested_start_seconds": round(refined_start, 2),
        "confidence": confidence,
        "reason": f"detected {dead_total:.0f}s sustained dark credits roll from tail luminance analysis",
        "tail_run_seconds": round(dead_total, 2),
        "scenes_analyzed": 0,
        "post_credit_candidate_seconds": post_candidate,
        "stinger_spans": stinger_spans,
    }
    _FADE_CREDITS_CACHE[cache_key] = result
    return result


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
    asset = session.get(Asset, asset_id)
    duration = asset.duration_seconds if asset else None

    for version in versions:
        rows = list(
            session.scalars(
                select(Scene)
                .where(Scene.asset_version_id == version.id)
                .order_by(Scene.ordinal)
            )
        )
        published_dir = _resolve_published_dir(asset_id, version.version)
        if not rows:
            if published_dir and duration:
                fade_fallback = _detect_tail_fade_credits(published_dir, duration, settings.ffmpeg_binary)
                if fade_fallback:
                    return fade_fallback, []
            continue
        triples = [(row.start_seconds, row.end_seconds, row.complexity) for row in rows]
        sugg = _suggest_credits_start(triples)
        if sugg.get("suggested_start_seconds") is None:
            eff_dur = duration or (triples[-1][1] if triples else 0.0)
            fade_fallback = _detect_tail_fade_credits(published_dir, eff_dur, settings.ffmpeg_binary)
            if fade_fallback:
                fade_fallback["scenes_analyzed"] = len(triples)
                return fade_fallback, triples
        return sugg, triples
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
        suggestion, triples = _analyzed_scenes(session, asset_id)
        resolved = _match_span_ends(
            triples, stingers, fallback_spans=suggestion.get("stinger_spans", [])
        )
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

        deleted_title = asset.title

        # Delete parent asset
        session.delete(asset)
        session.commit()

        # Delete from Convex in background (fire-and-forget)
        try:
            from app.storage.convex_sync import delete_movie_from_convex
            delete_movie_from_convex(asset_id, blocking=True)
        except Exception:
            pass

        # Reconcile remaining catalog shelves strictly after title deletion
        try:
            from app.analysis.cluster_naming import reconcile_shelves_on_title_deletion
            reconcile_shelves_on_title_deletion(deleted_title=deleted_title)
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

        if payload.spotlight_chips is not None:
            asset.spotlight_chips_json = json.dumps([c.model_dump() for c in payload.spotlight_chips])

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
                from app.api.library import _treatment_display
                disp = _treatment_display(asset_dir)
                genres_list = json.loads(asset.genres_json or "[]") if getattr(asset, "genres_json", None) else []
                thematic_list = json.loads(asset.thematic_rails_json or "[]") if getattr(asset, "thematic_rails_json", None) else []
                chips_list = json.loads(asset.spotlight_chips_json or "[]") if getattr(asset, "spotlight_chips_json", None) else []

                sync_payload = build_sync_payload(
                    asset_id=asset.id,
                    title=asset.title,
                    synopsis=asset.synopsis,
                    release_year=asset.release_year,
                    runtime_min=asset.runtime_min if hasattr(asset, "runtime_min") else None,
                    genres=genres_list,
                    poster_url=asset.poster_url,
                    backdrop_url=asset.backdrop_url if hasattr(asset, "backdrop_url") else None,
                    duration_seconds=asset.duration_seconds or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    poster_tint=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                    title_treatment_display=disp.model_dump() if disp else None,
                    thematic_rails=thematic_list,
                    spotlight_chips=chips_list,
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
            "spotlightChips": json.loads(asset.spotlight_chips_json or "[]"),
        }


@router.get("/{asset_id}/chip-suggestions")
def get_chip_suggestions(asset_id: str) -> dict[str, Any]:
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )

        current_chips = json.loads(asset.spotlight_chips_json or "[]")
        suggestions: list[dict[str, str]] = []
        suggestions_chip_b: list[dict[str, str]] = []
        talent_dossier = None

        # 1. Dialogue extraction from the English VTT
        dialogue_text = None
        dialogue_keywords: list[str] = []
        storage = LibraryStorage(settings.library_root)
        asset_dir = storage.library_root / "assets" / asset.id
        vtt_candidates = list(asset_dir.glob("**/subtitles/*.vtt"))
        vtt_file = None
        try:
            from app.analysis.screenplay import pick_dialogue_vtt as _pick_vtt
            vtt_file = _pick_vtt(vtt_candidates)
        except Exception:
            vtt_file = None
        if vtt_file is not None:
            try:
                from app.analysis.screenplay import distill_screenplay, parse_vtt_dialogue
                dialogue_lines = parse_vtt_dialogue(vtt_file)
                dialogue_text, dialogue_keywords = distill_screenplay(dialogue_lines)
            except Exception:
                pass

        if asset.tmdb_id and (settings.tmdb_read_token or settings.tmdb_api_key):
            try:
                from app.tmdb.client import TmdbClient
                tmdb_client = TmdbClient.from_settings(settings)
                talent_dossier = tmdb_client.get_talent_dossier(
                    asset.tmdb_id,
                    dialogue_keywords=dialogue_keywords or None,
                    dialogue_text=dialogue_text,
                    is_documentary=any("documentar" in (g or "").lower()
                                       for g in json.loads(asset.genres_json or "[]")),
                )
            except Exception:
                pass

        if talent_dossier:
            cast = talent_dossier.get("cast", [])
            dirs = talent_dossier.get("directors", [])

            # 1. Landmark Figures (for docs or standout breakout hits)
            for c in cast[:4]:
                if c.get("known_for"):
                    kf = c["known_for"][0]
                    cand = f"Featuring {c['name']} ('{kf}')"
                    if len(cand) > 48 and ":" in kf:
                        cand = f"Featuring {c['name']} ('{kf.split(':')[0].strip()}')"
                    if len(cand) <= 48 and not any(s["text"] == cand for s in suggestions):
                        suggestions.append({
                            "text": cand,
                            "icon": "user",
                            "label": cand,
                            "category": "Landmark Subject",
                        })

            # 2. Lead Duo (Marquee Stars)
            if len(cast) >= 2:
                cand = f"Starring {cast[0]['name']} & {cast[1]['name']}"
                if len(cand) <= 48 and not any(s["text"] == cand for s in suggestions):
                    suggestions.append({
                        "text": cand,
                        "icon": "user",
                        "label": f"Starring {cast[0]['name']} & {cast[1]['name']}",
                        "category": "Lead Duo",
                    })

            # 3. Solo Lead Star
            if cast:
                cand = f"Starring {cast[0]['name']}"
                if len(cand) <= 48 and not any(s["text"] == cand for s in suggestions):
                    suggestions.append({
                        "text": cand,
                        "icon": "user",
                        "label": f"Starring {cast[0]['name']}",
                        "category": "Lead Star",
                    })

            # 4. Secondary Star
            if len(cast) > 1:
                cand = f"Starring {cast[1]['name']}"
                if len(cand) <= 48 and not any(s["text"] == cand for s in suggestions):
                    suggestions.append({
                        "text": cand,
                        "icon": "user",
                        "label": f"Starring {cast[1]['name']}",
                        "category": "Lead Star",
                    })

            # 5. Director with Breakout Hit
            for d in dirs:
                if d.get("known_for"):
                    kf = d["known_for"][0]
                    cand1 = f"From {d['name']}, director of {kf}"
                    if len(cand1) <= 48 and not any(s["text"] == cand1 for s in suggestions):
                        suggestions.append({
                            "text": cand1,
                            "icon": "clapperboard",
                            "label": f"From {d['name']} ({kf})",
                            "category": "Director Pedigree",
                        })
                    cand2 = f"From the Director of {kf}"
                    if len(cand2) <= 48 and not any(s["text"] == cand2 for s in suggestions):
                        suggestions.append({
                            "text": cand2,
                            "icon": "clapperboard",
                            "label": f"From the Director of {kf}",
                            "category": "Director Pedigree",
                        })

                # Pure director credit
                cand3 = f"Directed by {d['name']}"
                if len(cand3) <= 48 and not any(s["text"] == cand3 for s in suggestions):
                    suggestions.append({
                        "text": cand3,
                        "icon": "clapperboard",
                        "label": f"Directed by {d['name']}",
                        "category": "Director Credit",
                    })

        # Multi-pillar synthesis for Chip B suggestions
        try:
            from app.analysis.cluster_naming import generate_editorial_chips

            badges = json.loads(asset.quality_badges_json or "{}")
            audio_ch = badges.get("audio_channels") or 2
            if audio_ch >= 8:
                audio_layout = "7.1 Studio Surround"
            elif audio_ch >= 6:
                audio_layout = "5.1 Cinema Surround"
            else:
                audio_layout = "Stereo"
            audio_info = {
                "channels": audio_ch,
                "audio_label": badges.get("audio_label", "Cinema Audio"),
                "layout": audio_layout,
            }
            v_w = badges.get("primary_width", 1920)
            v_h = badges.get("primary_height", 1080)
            v_ratio = round(v_w / v_h, 2) if v_h > 0 else 1.78
            aspect_ratio_str = "2.40:1 Anamorphic Scope" if v_ratio >= 2.30 else ("2.00:1 Univisium" if v_ratio >= 1.95 else ("1.85:1 Flat" if v_ratio >= 1.80 else "16:9 Widescreen"))
            video_info = {
                "width": v_w,
                "height": v_h,
                "aspect_ratio": aspect_ratio_str,
                "pacing": "Kinetic High-Paced Cuts" if v_ratio >= 2.30 else "Atmospheric Vistas",
            }

            genres_list = json.loads(asset.genres_json or "[]") if getattr(asset, "genres_json", None) else []
            cast_rows = list(
                session.scalars(
                    select(CastMember.name)
                    .where(CastMember.asset_id == asset.id)
                    .order_by(CastMember.cast_order)
                    .limit(6)
                )
            )
            thematic_rails = json.loads(asset.thematic_rails_json or "[]")
            primary_shelf = thematic_rails[0] if thematic_rails else None

            directors = []
            if talent_dossier:
                directors = [d["name"] for d in talent_dossier.get("directors", []) if d.get("name")]

            generated_chips, chip_b_alts = generate_editorial_chips(
                title=asset.title,
                synopsis=asset.synopsis,
                genres=genres_list,
                primary_shelf=primary_shelf,
                directors=directors,
                cast=cast_rows,
                tagline=getattr(asset, "tagline", None),
                talent_dossier=talent_dossier,
                dialogue_text=dialogue_text,
                dialogue_keywords=dialogue_keywords,
                audio_info=audio_info,
                video_info=video_info,
                return_alternatives=True,
            )

            if len(generated_chips) >= 2:
                rec_chip_b = generated_chips[1]
                suggestions_chip_b.append({
                    "text": rec_chip_b["text"],
                    "icon": rec_chip_b["icon"],
                    "label": rec_chip_b["text"],
                    "category": "Recommended Hook",
                })

            for alt in chip_b_alts:
                alt_text = alt.get("text", "").strip()
                if alt_text and not any(s["text"] == alt_text for s in suggestions_chip_b):
                    suggestions_chip_b.append({
                        "text": alt_text,
                        "icon": alt.get("icon", "sparkles"),
                        "label": alt_text,
                        "category": alt.get("category", "Screenplay Alternative"),
                    })
        except Exception:
            pass

        return {
            "assetId": asset.id,
            "title": asset.title,
            "currentChips": current_chips,
            "suggestionsChipA": suggestions,
            "suggestionsChipB": suggestions_chip_b,
        }


@router.put("/{asset_id}/chips")
def update_asset_chips(asset_id: str, payload: UpdateChipsPayload) -> dict[str, Any]:
    with SessionLocal() as session:
        asset = session.get(Asset, asset_id)
        if asset is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Asset {asset_id} not found",
            )

        cleaned_chips = []
        for i, c in enumerate(payload.chips):
            text = c.text.strip()
            max_len = 48 if i == 0 else 60
            if len(text) > max_len:
                text = text[:max_len].rsplit(" ", 1)[0]
            cleaned_chips.append({
                "text": text,
                "icon": c.icon.strip().lower() or ("user" if i == 0 else "sparkles"),
            })

        asset.spotlight_chips_json = json.dumps(cleaned_chips)
        asset.updated_at = utc_now()
        session.commit()

        # Convex sync for published assets (best-effort)
        if asset.state == "READY":
            try:
                from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
                from app.analysis.tint_extractor import extract_tint_from_image_path

                storage = LibraryStorage(settings.library_root)
                badges = json.loads(asset.quality_badges_json or "{}")
                asset_dir = storage.library_root / "assets" / asset.id
                poster_path = asset_dir / "tmdb" / "poster.jpg"
                backdrop_path = asset_dir / "tmdb" / "backdrop.jpg"
                poster_tint = extract_tint_from_image_path(poster_path)
                backdrop_tint = extract_tint_from_image_path(backdrop_path)

                treatment_path = asset_dir / "title-treatment.png"
                treatment_url = (
                    media_file_url(asset.id, "title-treatment.png", treatment_path)
                    if treatment_path.is_file()
                    else None
                )
                from app.api.library import _treatment_display
                disp = _treatment_display(asset_dir)
                genres_list = json.loads(asset.genres_json or "[]") if getattr(asset, "genres_json", None) else []
                thematic_list = json.loads(asset.thematic_rails_json or "[]") if getattr(asset, "thematic_rails_json", None) else []
                emb = json.loads(asset.embedding_json or "[]") if getattr(asset, "embedding_json", None) else None

                sync_payload = build_sync_payload(
                    asset_id=asset.id,
                    title=asset.title,
                    synopsis=asset.synopsis,
                    release_year=asset.release_year,
                    runtime_min=getattr(asset, "runtime_min", None),
                    genres=genres_list,
                    poster_url=asset.poster_url,
                    backdrop_url=getattr(asset, "backdrop_url", None),
                    duration_seconds=asset.duration_seconds or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    poster_tint=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                    title_treatment_display=disp.model_dump() if disp else None,
                    embedding=emb,
                    thematic_rails=thematic_list,
                    spotlight_chips=cleaned_chips,
                )
                sync_movie_to_convex(sync_payload, blocking=True)
            except Exception as exc:
                log.warning("[ASSETS_API] Convex sync on chips update failed: %s", exc)

        return {
            "success": True,
            "id": asset.id,
            "spotlightChips": cleaned_chips,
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
                from app.api.library import _treatment_display
                disp = _treatment_display(asset_dir)
                badges = json.loads(asset.quality_badges_json or "{}")
                genres_list = json.loads(asset.genres_json or "[]") if getattr(asset, "genres_json", None) else []
                thematic_list = json.loads(asset.thematic_rails_json or "[]") if getattr(asset, "thematic_rails_json", None) else []
                chips_list = json.loads(asset.spotlight_chips_json or "[]") if getattr(asset, "spotlight_chips_json", None) else []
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
                    genres=genres_list,
                    poster_url=poster_url,
                    backdrop_url=asset.backdrop_url if hasattr(asset, "backdrop_url") else None,
                    duration_seconds=asset.duration_seconds or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    poster_tint=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                    title_treatment_display=disp.model_dump() if disp else None,
                    thematic_rails=thematic_list,
                    spotlight_chips=chips_list,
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
                from app.api.library import _treatment_display
                disp = _treatment_display(asset_dir)
                badges = json.loads(asset.quality_badges_json or "{}")
                genres_list = json.loads(asset.genres_json or "[]") if getattr(asset, "genres_json", None) else []
                thematic_list = json.loads(asset.thematic_rails_json or "[]") if getattr(asset, "thematic_rails_json", None) else []
                chips_list = json.loads(asset.spotlight_chips_json or "[]") if getattr(asset, "spotlight_chips_json", None) else []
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
                    genres=genres_list,
                    poster_url=asset.poster_url,
                    backdrop_url=backdrop_url,
                    duration_seconds=asset.duration_seconds or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    poster_tint=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                    title_treatment_display=disp.model_dump() if disp else None,
                    thematic_rails=thematic_list,
                    spotlight_chips=chips_list,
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

