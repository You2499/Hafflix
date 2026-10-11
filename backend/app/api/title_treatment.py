from __future__ import annotations

import io
import json
import shutil
import time
from contextlib import suppress
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.analysis.title_treatment import TitleBand, detect_title_bands, extract_title
from app.config import settings
from app.db import Asset, SessionLocal, utc_now
from app.storage.filesystem import media_file_url

router = APIRouter(prefix="/api/v3/assets", tags=["title-treatment"])

TITLE_FILENAME = "title-treatment.png"
TITLE_META_FILENAME = "title-treatment.json"
TITLE_SOURCE_STEM = "title-treatment-source"
SOURCE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp"}
TMP_ROOT_NAME = "tmp"
TMP_TTL_SECONDS = 3600


class TitleBandPayload(BaseModel):
    x: float
    y: float
    w: float
    h: float
    score: float
    method: str


class DetectResponse(BaseModel):
    token: str
    width: int
    height: int
    bands: list[TitleBandPayload]
    source_url: str | None = None
    params: dict[str, object] | None = None


class TitleParams(BaseModel):
    token: str = Field(min_length=8, max_length=64)
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    w: float = Field(gt=0.0, le=1.0)
    h: float = Field(gt=0.0, le=1.0)
    mode: str = Field(default="ai", pattern="^(ai|color_match|keyed|flat)$")
    feather: int = Field(default=1, ge=0, le=8)
    threshold: int | None = Field(default=None, ge=0, le=1000)
    match_color: str | None = Field(default=None, max_length=16)
    tolerance: int | None = Field(default=None, ge=1, le=150)
    # Overlay display scale (fraction of the designed width) applied by
    # every render site. Lets admins shrink oversized legacy treatments
    # with a live preview instead of re-cutting the PNG.
    display_scale: float = Field(default=1.0, ge=0.4, le=1.0)
    # Overlay placement overrides (percent): left offset, bottom offset,
    # overlay width. Saved alongside the overlay and honored by every
    # render site; null = site defaults. Negative x/y bleed off-card.
    display_x: float | None = Field(default=None, ge=-25.0, le=100.0)
    display_y: float | None = Field(default=None, ge=-25.0, le=100.0)
    display_w: float | None = Field(default=None, ge=10.0, le=100.0)
    display_rot: float | None = Field(default=None, ge=-180.0, le=180.0)
    # Remnant declutter (0-3): higher levels judge large background
    # remnants by letterform shape instead of exempting giants, and raise
    # the noise floor. 0 preserves the legacy output exactly.
    declutter: int = Field(default=0, ge=0, le=3)


class SaveResponse(BaseModel):
    url: str
    width: int
    height: int


class DisplayUpdate(BaseModel):
    scale: float = Field(ge=0.4, le=1.0)
    # Placement may bleed off-card (negative = overflow past the edge).
    # Every render surface clips overflow, so this can't break layouts.
    x: float | None = Field(default=None, ge=-25.0, le=100.0)
    y: float | None = Field(default=None, ge=-25.0, le=100.0)
    w: float | None = Field(default=None, ge=10.0, le=100.0)
    rot: float | None = Field(default=None, ge=-180.0, le=180.0)


class CurrentResponse(BaseModel):
    url: str | None = None
    params: dict[str, object] | None = None
    # Versioned source-poster URL (?v=mtime) when a stored source exists.
    # The only on-demand fresh truth for PROCESSING titles, which never
    # appear in the READY-only library payload: unversioned inline
    # `/media/{id}/title-treatment-source.*` URLs get stuck in Next's
    # server-side optimizer cache for up to an hour after a swap.
    source_url: str | None = None


def _tmp_root() -> Path:
    root = Path(settings.library_root) / TMP_ROOT_NAME / "title-treatment"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _sweep_tmp() -> None:
    now = time.time()
    try:
        for child in _tmp_root().iterdir():
            try:
                if child.is_dir() and now - child.stat().st_mtime > TMP_TTL_SECONDS:
                    shutil.rmtree(child, ignore_errors=True)
            except OSError:
                continue
    except OSError:
        pass


def _token_dir(token: str) -> Path:
    if not token or any(part in token for part in ("/", "\\", "..")) or len(token) > 64:
        raise HTTPException(status_code=400, detail="invalid token")
    return _tmp_root() / token


def _token_source(token: str) -> Path:
    directory = _token_dir(token)
    if not directory.is_dir():
        raise HTTPException(status_code=404, detail="unknown or expired token")
    for candidate in sorted(directory.iterdir()):
        if candidate.is_file() and candidate.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}:
            return candidate
    raise HTTPException(status_code=404, detail="token has no source image")


def _asset_or_404(session, asset_id: str) -> Asset:
    asset = session.get(Asset, asset_id)
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    return asset


def _touch_asset(asset_id: str) -> None:
    """Bump the asset row so list-level ETags notice artwork-only changes.

    Overlays/posters/sources live on disk, not in the row — without this,
    a re-cut would keep the old ETag and polling clients would never
    re-fetch the new `?v=` URLs.
    """
    try:
        with SessionLocal() as session:
            asset = session.get(Asset, asset_id)
            if asset is not None:
                asset.updated_at = utc_now()
                session.commit()
    except Exception:
        pass


def _band_payload(band: TitleBand) -> TitleBandPayload:
    return TitleBandPayload(
        x=band.x, y=band.y, w=band.w, h=band.h, score=band.score, method=band.method
    )


def _stored_source(asset_dir: Path) -> Path | None:
    """Editable source poster persisted by a previous save, if any.

    Legacy overlays (saved before source persistence existed) have no
    source and can only be rebuilt by re-uploading the poster.
    """
    for suffix in (".png", ".jpg", ".jpeg", ".webp"):
        candidate = asset_dir / f"{TITLE_SOURCE_STEM}{suffix}"
        if candidate.is_file():
            return candidate
    return None


@router.post("/{asset_id}/title-treatment/detect", response_model=DetectResponse)
def detect(asset_id: str, image: UploadFile = File(...)) -> DetectResponse:
    with SessionLocal() as session:
        _asset_or_404(session, asset_id)
    _sweep_tmp()
    token = uuid4().hex
    directory = _token_dir(token)
    directory.mkdir(parents=True, exist_ok=True)
    from PIL import Image as PilImage
    from PIL import UnidentifiedImageError

    try:
        raw = image.file.read()
    finally:
        image.file.close()
    if not raw or len(raw) > 20 * 1024 * 1024:
        raise HTTPException(status_code=422, detail="image must be non-empty and under 20 MB")

    try:
        parsed = PilImage.open(io.BytesIO(raw))
        parsed.load()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="image must be a valid image file") from exc

    suffix = Path(image.filename or "artwork.png").suffix.lower()
    if suffix not in SOURCE_SUFFIXES:
        suffix = ".png"
    target = directory / f"source{suffix}"
    if suffix in SOURCE_SUFFIXES and parsed.format in ("PNG", "JPEG", "WEBP"):
        target.write_bytes(raw)
    else:
        parsed.save(target, format="PNG")

    try:
        bands = detect_title_bands(target)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    width, height = parsed.size
    return DetectResponse(
        token=token,
        width=width,
        height=height,
        bands=[_band_payload(band) for band in bands],
    )


@router.post("/{asset_id}/title-treatment/preview")
def preview(asset_id: str, params: TitleParams) -> Response:
    with SessionLocal() as session:
        _asset_or_404(session, asset_id)
    _sweep_tmp()
    source = _token_source(params.token)
    try:
        image = extract_title(
            source,
            (params.x, params.y, params.w, params.h),
            mode=params.mode,
            feather=params.feather,
            threshold=params.threshold,
            declutter=params.declutter,
            match_color=params.match_color,
            tolerance=params.tolerance,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return Response(
        content=buffer.getvalue(),
        media_type="image/png",
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )


@router.post("/{asset_id}/title-treatment/save", response_model=SaveResponse)
def save(asset_id: str, params: TitleParams) -> SaveResponse:
    with SessionLocal() as session:
        asset = _asset_or_404(session, asset_id)
        asset_id_val = asset.id

    source = _token_source(params.token)
    try:
        image = extract_title(
            source,
            (params.x, params.y, params.w, params.h),
            mode=params.mode,
            feather=params.feather,
            threshold=params.threshold,
            declutter=params.declutter,
            match_color=params.match_color,
            tolerance=params.tolerance,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    asset_dir = Path(settings.library_root) / "assets" / asset_id_val
    asset_dir.mkdir(parents=True, exist_ok=True)
    # Cap served pixels: treatments render at most ~700px wide, so a
    # 4K cutout would only burn bandwidth. Optimize the PNG bytes too.
    if image.width > 1200:
        from PIL import Image as PilImage

        ratio = 1200 / image.width
        image = image.resize(
            (1200, max(1, round(image.height * ratio))), PilImage.LANCZOS
        )
    if image.height > 800:
        from PIL import Image as PilImage

        ratio = 800 / image.height
        image = image.resize(
            (max(1, round(image.width * ratio)), 800), PilImage.LANCZOS
        )
    target = asset_dir / TITLE_FILENAME
    image.save(target, format="PNG", optimize=True, compress_level=9)
    try:
        target.chmod(0o644)
    except OSError:
        pass
    for stray in asset_dir.glob("title-treatment*.tmp*"):
        with suppress(OSError):
            stray.unlink()
    # Persist the source poster alongside the overlay so the Metadata
    # tab can re-open this exact treatment for editing later.
    source_ext = source.suffix.lower()
    if source_ext not in SOURCE_SUFFIXES:
        source_ext = ".png"
    for stale in asset_dir.glob(f"{TITLE_SOURCE_STEM}.*"):
        if stale.name != f"{TITLE_SOURCE_STEM}{source_ext}":
            with suppress(OSError):
                stale.unlink()
    with suppress(OSError):
        shutil.copy2(source, asset_dir / f"{TITLE_SOURCE_STEM}{source_ext}")
    meta = {
        "x": params.x,
        "y": params.y,
        "w": params.w,
        "h": params.h,
        "mode": params.mode,
        "feather": params.feather,
        "threshold": params.threshold,
        "declutter": params.declutter,
        "match_color": params.match_color,
        "tolerance": params.tolerance,
        "display": {
            k: v
            for k, v in {
                "scale": params.display_scale,
                "x": params.display_x,
                "y": params.display_y,
                "w": params.display_w,
                "rot": params.display_rot,
            }.items()
            if v is not None
        },
        "width": image.width,
        "height": image.height,
    }
    (asset_dir / TITLE_META_FILENAME).write_text(
        json.dumps(meta, indent=2), encoding="utf-8"
    )
    shutil.rmtree(_token_dir(params.token), ignore_errors=True)
    treatment_url = media_file_url(asset_id, TITLE_FILENAME, target)
    _touch_asset(asset_id)
    _sync_treatment_to_convex_if_ready(asset_id, treatment_url)
    return SaveResponse(
        url=treatment_url,
        width=image.width,
        height=image.height,
    )


def _sync_treatment_to_convex_if_ready(asset_id: str, treatment_url: str | None = None) -> None:
    try:
        with SessionLocal() as session:
            asset = session.get(Asset, asset_id)
            if not asset or asset.state != "READY":
                return
            from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
            from app.analysis.tint_extractor import extract_tint_from_image_path
            from app.storage.filesystem import LibraryStorage
            storage = LibraryStorage(settings.library_root)
            asset_dir = storage.library_root / "assets" / asset_id

            # Best available poster on disk for tint
            poster_path = None
            for candidate in [
                asset_dir / "title-treatment-source.webp",
                asset_dir / "title-treatment-source.png",
                asset_dir / "poster_custom.webp",
                asset_dir / "poster_custom.png",
                asset_dir / "thumbnails" / "poster.webp",
            ]:
                if candidate.is_file():
                    poster_path = candidate
                    break

            poster_tint = extract_tint_from_image_path(poster_path)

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
            source_url = (
                media_file_url(asset_id, poster_path.name, poster_path)
                if (poster_path and "title-treatment-source" in poster_path.name)
                else None
            )
            badges = json.loads(asset.quality_badges_json or "{}")
            try:
                genres = json.loads(asset.genres_json or "[]")
            except (ValueError, TypeError):
                genres = []
            from app.api.library import _treatment_display
            disp = _treatment_display(asset_dir)
            sync_payload = build_sync_payload(
                asset_id=asset.id,
                title=asset.title,
                synopsis=asset.synopsis,
                release_year=asset.release_year,
                runtime_min=asset.runtime_min if hasattr(asset, "runtime_min") else None,
                genres=genres,
                poster_url=asset.poster_url,
                backdrop_url=asset.backdrop_url if hasattr(asset, "backdrop_url") else None,
                duration_seconds=asset.duration_seconds or 0.0,
                quality_badges=badges,
                tint_color=poster_tint,
                poster_tint=poster_tint,
                backdrop_tint=backdrop_tint,
                title_treatment_url=treatment_url if treatment_url else None,
                title_treatment_source_url=source_url,
                title_treatment_display=disp.model_dump() if disp else None,
            )
            sync_movie_to_convex(sync_payload)
    except Exception:
        pass


@router.post("/{asset_id}/title-treatment/save-png", response_model=SaveResponse)
def save_png(
    asset_id: str,
    image: UploadFile = File(...),
    display_scale: float = Form(default=1.0, ge=0.4, le=1.0),
    display_x: float | None = Form(default=None, ge=-25.0, le=100.0),
    display_y: float | None = Form(default=None, ge=-25.0, le=100.0),
    display_w: float | None = Form(default=None, ge=10.0, le=100.0),
    display_rot: float | None = Form(default=None, ge=-180.0, le=180.0),
    x: float | None = Form(default=None, ge=0.0, le=1.0),
    y: float | None = Form(default=None, ge=0.0, le=1.0),
    w: float | None = Form(default=None, ge=0.0, le=1.0),
    h: float | None = Form(default=None, ge=0.0, le=1.0),
    feather: int | None = Form(default=None, ge=0, le=8),
    threshold: int | None = Form(default=None, ge=0, le=1000),
    match_color: str | None = Form(default=None),
    tolerance: int | None = Form(default=None, ge=1, le=150),
    declutter: int | None = Form(default=None, ge=0, le=3),
    mode: str | None = Form(default=None),
    token: str | None = Form(default=None),
) -> SaveResponse:
    """Persist a manually refined or direct overlay PNG.

    The pixels are admin-approved, so no keying runs here — validate,
    cap, optimize, and store with manual/direct mode + display geometry.
    """
    with SessionLocal() as session:
        asset = _asset_or_404(session, asset_id)
        asset_id_val = asset.id

    from PIL import Image as PilImage
    from PIL import UnidentifiedImageError

    try:
        raw = image.file.read()
    finally:
        image.file.close()
    if not raw or len(raw) > 20 * 1024 * 1024:
        raise HTTPException(status_code=422, detail="image must be a non-empty image under 20 MB")
    try:
        parsed = PilImage.open(io.BytesIO(raw))
        parsed.load()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="image must be a valid image file") from exc
    overlay = parsed.convert("RGBA")
    if overlay.width > 1200:
        ratio = 1200 / overlay.width
        overlay = overlay.resize(
            (1200, max(1, round(overlay.height * ratio))), PilImage.LANCZOS
        )
    if overlay.height > 800:
        ratio = 800 / overlay.height
        overlay = overlay.resize(
            (max(1, round(overlay.width * ratio)), 800), PilImage.LANCZOS
        )
    asset_dir = Path(settings.library_root) / "assets" / asset_id_val
    asset_dir.mkdir(parents=True, exist_ok=True)
    target = asset_dir / TITLE_FILENAME
    overlay.save(target, format="PNG", optimize=True, compress_level=9)
    try:
        target.chmod(0o644)
    except OSError:
        pass
    for stray in asset_dir.glob("title-treatment*.tmp*"):
        with suppress(OSError):
            stray.unlink()
    if token:
        with suppress(Exception):
            shutil.rmtree(_token_dir(token), ignore_errors=True)

    def _num(val: object) -> float | None:
        if hasattr(val, "default"):
            val = getattr(val, "default")
        if isinstance(val, (int, float)):
            return float(val)
        return None

    disp_meta: dict[str, float] = {}
    scale_val = _num(display_scale) or 1.0
    disp_meta["scale"] = scale_val
    for k, raw_v in [("x", display_x), ("y", display_y), ("w", display_w), ("rot", display_rot)]:
        v_num = _num(raw_v)
        if v_num is not None:
            disp_meta[k] = v_num

    meta_path = asset_dir / TITLE_META_FILENAME
    existing_meta: dict[str, object] = {}
    if meta_path.is_file():
        try:
            loaded = json.loads(meta_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                existing_meta = loaded
        except (OSError, ValueError):
            pass

    dec_val = _num(declutter)
    target_mode = (
        getattr(mode, "default", mode) if hasattr(mode, "default") else mode
    ) or "manual"
    meta: dict[str, object] = {
        "mode": target_mode,
        "declutter": int(dec_val) if dec_val is not None else (existing_meta.get("declutter") if target_mode != "direct" else None),
        "display": disp_meta,
        "width": overlay.width,
        "height": overlay.height,
    }
    # Preserve or update cut box & keying dials if present (skip inheriting old extraction for direct uploads)
    if target_mode != "direct":
        for k, val in [
            ("x", x),
            ("y", y),
            ("w", w),
            ("h", h),
            ("feather", feather),
            ("threshold", threshold),
            ("tolerance", tolerance),
        ]:
            val_num = _num(val)
            if val_num is not None:
                meta[k] = int(val_num) if k in ("feather", "threshold", "tolerance") else val_num
            elif k in existing_meta and existing_meta[k] is not None:
                meta[k] = existing_meta[k]

        match_color_val = (
            getattr(match_color, "default", match_color)
            if hasattr(match_color, "default")
            else match_color
        )
        if match_color_val:
            meta["match_color"] = match_color_val
        elif "match_color" in existing_meta and existing_meta["match_color"]:
            meta["match_color"] = existing_meta["match_color"]

    meta_path.write_text(
        json.dumps(meta, indent=2), encoding="utf-8"
    )
    treatment_url = media_file_url(asset_id, TITLE_FILENAME, target)
    _touch_asset(asset_id)
    _sync_treatment_to_convex_if_ready(asset_id, treatment_url)
    return SaveResponse(
        url=treatment_url,
        width=overlay.width,
        height=overlay.height,
    )


@router.post("/{asset_id}/title-treatment/source", response_model=SaveResponse)
def replace_source(
    asset_id: str,
    image: UploadFile = File(...),
    set_as_poster: bool = Form(default=False),
) -> SaveResponse:
    """Swap the stored source poster without touching the saved overlay.

    Admins often cut the title band from a clean, clutter-free poster that
    is not the artwork they actually want displayed. This replaces the
    persisted ``title-treatment-source.*`` (used for future re-edits, the
    studio tint, and the Convex source URL) while leaving
    ``title-treatment.png`` and its meta (band box, mode, display geometry)
    exactly as they are.

    With ``set_as_poster`` (defaults to False) the same upload also becomes
    ``poster_custom``: every poster-driven surface (Processing modal,
    Watchlist, History, Published hero, Convex ``posterUrl``) renders
    ``posterUrl`` first. Leaving it False updates only the extractor's source
    poster without altering the movie's main cover across the app.
    """
    with SessionLocal() as session:
        asset = _asset_or_404(session, asset_id)
        asset_id_val = asset.id

    from PIL import Image as PilImage
    from PIL import UnidentifiedImageError

    try:
        raw = image.file.read()
    finally:
        image.file.close()
    if not raw or len(raw) > 20 * 1024 * 1024:
        raise HTTPException(status_code=422, detail="image must be non-empty and under 20 MB")
    suffix = Path(image.filename or "").suffix.lower()
    if suffix not in SOURCE_SUFFIXES:
        # Fall back to content sniffing: some uploads arrive without a
        # usable filename. Whatever PIL decodes, we store as PNG.
        suffix = ".png"
    try:
        parsed = PilImage.open(io.BytesIO(raw))
        parsed.load()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="image must be a valid image file") from exc
    width, height = parsed.size
    if width > 2000 or height > 3000:
        ratio = min(2000 / width, 3000 / height)
        opt_w, opt_h = max(1, round(width * ratio)), max(1, round(height * ratio))
        parsed = parsed.resize((opt_w, opt_h), PilImage.LANCZOS)
        width, height = opt_w, opt_h
        opt_buf = io.BytesIO()
        if suffix in (".jpg", ".jpeg"):
            parsed.convert("RGB").save(opt_buf, format="JPEG", quality=92, optimize=True)
        elif suffix == ".webp":
            parsed.save(opt_buf, format="WEBP", quality=92, method=6)
        else:
            parsed.save(opt_buf, format="PNG", optimize=True)
        raw = opt_buf.getvalue()

    asset_dir = Path(settings.library_root) / "assets" / asset_id_val
    if not (asset_dir / TITLE_FILENAME).is_file() and _stored_source(asset_dir) is None:
        raise HTTPException(
            status_code=404,
            detail="no title treatment saved for this title — upload a poster and cut one first",
        )
    asset_dir.mkdir(parents=True, exist_ok=True)
    for stale in asset_dir.glob(f"{TITLE_SOURCE_STEM}.*"):
        if stale.name != f"{TITLE_SOURCE_STEM}{suffix}":
            with suppress(OSError):
                stale.unlink()
    target = asset_dir / f"{TITLE_SOURCE_STEM}{suffix}"
    try:
        target.write_bytes(raw)
        target.chmod(0o644)
    except OSError as exc:
        raise HTTPException(status_code=500, detail="unable to store source poster") from exc

    if hasattr(set_as_poster, "default"):
        as_poster = bool(getattr(set_as_poster, "default"))
    else:
        as_poster = bool(set_as_poster)

    if as_poster:
        from app.storage.filesystem import LibraryStorage

        storage = LibraryStorage(settings.library_root)
        dest = storage.replace_custom_poster(asset_id_val, suffix)
        try:
            dest.write_bytes(raw)
            dest.chmod(0o644)
        except OSError as exc:
            raise HTTPException(status_code=500, detail="unable to store poster") from exc
        poster_url = media_file_url(asset_id, dest.name, dest)
        with SessionLocal() as session:
            asset_row = session.get(Asset, asset_id_val)
            if asset_row is None:
                raise HTTPException(status_code=404, detail="Asset not found")
            asset_row.poster_url = poster_url
            session.commit()
    source_url = media_file_url(asset_id, target.name, target)
    _touch_asset(asset_id_val)
    overlay_target = asset_dir / TITLE_FILENAME
    if overlay_target.is_file():
        _sync_treatment_to_convex_if_ready(
            asset_id, media_file_url(asset_id, TITLE_FILENAME, overlay_target)
        )
    return SaveResponse(url=source_url, width=width, height=height)


@router.post("/{asset_id}/title-treatment/edit-token", response_model=DetectResponse)
def edit_token(asset_id: str) -> DetectResponse:
    """Re-open a saved treatment for editing.

    Copies the persisted source poster into a fresh token workspace and
    re-runs band detection, so the studio can restore sliders/mode from the
    saved params and preview + save exactly like a fresh upload. Legacy
    overlays without a stored source get a 404 — those need a re-upload.
    """
    with SessionLocal() as session:
        asset = _asset_or_404(session, asset_id)
        asset_id_val = asset.id

    asset_dir = Path(settings.library_root) / "assets" / asset_id_val
    stored = _stored_source(asset_dir)
    if stored is None:
        raise HTTPException(
            status_code=404,
            detail="no editable source stored for this title — re-upload the poster",
        )
    _sweep_tmp()
    token = uuid4().hex
    directory = _token_dir(token)
    directory.mkdir(parents=True, exist_ok=True)
    workspace_source = directory / f"source{stored.suffix.lower()}"
    shutil.copy2(stored, workspace_source)
    try:
        bands = detect_title_bands(workspace_source)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    from PIL import Image as PilImage

    with PilImage.open(workspace_source) as handle:
        width, height = handle.size
    source_url = media_file_url(asset_id, stored.name, stored)
    meta_path = asset_dir / TITLE_META_FILENAME
    params: dict[str, object] | None = None
    if meta_path.is_file():
        try:
            params = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            params = None
    return DetectResponse(
        token=token,
        width=width,
        height=height,
        bands=[_band_payload(band) for band in bands],
        source_url=source_url,
        params=params,
    )


@router.get("/{asset_id}/title-treatment", response_model=CurrentResponse)
def current(asset_id: str) -> CurrentResponse:
    with SessionLocal() as session:
        asset = _asset_or_404(session, asset_id)
        asset_id_val = asset.id

    asset_dir = Path(settings.library_root) / "assets" / asset_id_val
    target = asset_dir / TITLE_FILENAME
    stored = _stored_source(asset_dir)
    source_url = media_file_url(asset_id, stored.name, stored) if stored else None
    if not target.is_file():
        return CurrentResponse(url=None, params=None, source_url=source_url)
    params: dict[str, object] | None = None
    meta_path = asset_dir / TITLE_META_FILENAME
    if meta_path.is_file():
        try:
            params = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            params = None
    return CurrentResponse(
        url=media_file_url(asset_id, TITLE_FILENAME, target),
        params=params,
        source_url=source_url,
    )


@router.patch("/{asset_id}/title-treatment/display", response_model=CurrentResponse)
def update_display(asset_id: str, body: DisplayUpdate) -> CurrentResponse:
    """Retune an existing overlay's display geometry without re-cutting it.

    Works for legacy overlays too (no source poster needed) — merges
    ``display`` (scale + optional x/y/w placement) into the saved meta,
    which every render site applies. Null placement fields leave the
    stored values untouched; omitted-on-first-write means site defaults.
    """
    with SessionLocal() as session:
        asset = _asset_or_404(session, asset_id)
        asset_id_val = asset.id

    asset_dir = Path(settings.library_root) / "assets" / asset_id_val
    if not (asset_dir / TITLE_FILENAME).is_file():
        raise HTTPException(status_code=404, detail="no overlay saved for this title")
    meta_path = asset_dir / TITLE_META_FILENAME
    meta: dict[str, object] = {}
    if meta_path.is_file():
        try:
            loaded = json.loads(meta_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                meta = loaded
        except (OSError, ValueError):
            meta = {}
    display = meta.get("display") if isinstance(meta.get("display"), dict) else {}
    assert isinstance(display, dict)
    display["scale"] = body.scale
    # Placement: explicit null clears back to site defaults.
    display["x"] = body.x
    display["y"] = body.y
    display["w"] = body.w
    display["rot"] = body.rot
    meta["display"] = {k: v for k, v in display.items() if v is not None or k == "scale"}
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    _touch_asset(asset_id_val)
    _sync_treatment_to_convex_if_ready(
        asset_id, media_file_url(asset_id, TITLE_FILENAME, asset_dir / TITLE_FILENAME)
    )
    return CurrentResponse(
        url=media_file_url(asset_id, TITLE_FILENAME, asset_dir / TITLE_FILENAME),
        params=meta,
        source_url=media_file_url(asset_id, stored.name, stored) if (stored := _stored_source(asset_dir)) else None,
    )


@router.delete("/{asset_id}/title-treatment", status_code=204)
def remove(asset_id: str) -> None:
    with SessionLocal() as session:
        asset = _asset_or_404(session, asset_id)
        asset_id_val = asset.id

    asset_dir = Path(settings.library_root) / "assets" / asset_id_val
    for name in (TITLE_FILENAME, TITLE_META_FILENAME):
        try:
            (asset_dir / name).unlink(missing_ok=True)
        except OSError:
            pass
    for stale in asset_dir.glob(f"{TITLE_SOURCE_STEM}.*"):
        with suppress(OSError):
            stale.unlink(missing_ok=True)
    _touch_asset(asset_id_val)
    _sync_treatment_to_convex_if_ready(asset_id_val, None)
    return None
