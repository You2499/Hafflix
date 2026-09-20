from __future__ import annotations

import io
import json
import shutil
import time
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.analysis.title_treatment import TitleBand, detect_title_bands, extract_title
from app.config import settings
from app.db import Asset, SessionLocal

router = APIRouter(prefix="/api/v3/assets", tags=["title-treatment"])

TITLE_FILENAME = "title-treatment.png"
TITLE_META_FILENAME = "title-treatment.json"
TMP_ROOT_NAME = "tmp"
TMP_TTL_SECONDS = 24 * 3600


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


class TitleParams(BaseModel):
    token: str = Field(min_length=8, max_length=64)
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    w: float = Field(gt=0.0, le=1.0)
    h: float = Field(gt=0.0, le=1.0)
    mode: str = Field(default="keyed", pattern="^(keyed|flat)$")
    feather: int = Field(default=1, ge=0, le=8)
    threshold: int | None = Field(default=None, ge=0, le=1000)


class SaveResponse(BaseModel):
    url: str
    width: int
    height: int


class CurrentResponse(BaseModel):
    url: str | None = None
    params: dict[str, object] | None = None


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


def _band_payload(band: TitleBand) -> TitleBandPayload:
    return TitleBandPayload(
        x=band.x, y=band.y, w=band.w, h=band.h, score=band.score, method=band.method
    )


@router.post("/{asset_id}/title-treatment/detect", response_model=DetectResponse)
def detect(asset_id: str, image: UploadFile = File(...)) -> DetectResponse:
    with SessionLocal() as session:
        _asset_or_404(session, asset_id)
    _sweep_tmp()
    token = uuid4().hex
    directory = _token_dir(token)
    directory.mkdir(parents=True, exist_ok=True)
    suffix = Path(image.filename or "poster.png").suffix.lower() or ".png"
    if suffix not in {".png", ".jpg", ".jpeg", ".webp"}:
        raise HTTPException(status_code=400, detail="image must be PNG, JPEG, or WebP")
    target = directory / f"source{suffix}"
    try:
        with target.open("wb") as dst:
            shutil.copyfileobj(image.file, dst)
    finally:
        image.file.close()
    try:
        bands = detect_title_bands(target)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    from PIL import Image as PilImage

    with PilImage.open(target) as handle:
        width, height = handle.size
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
    source = _token_source(params.token)
    try:
        image = extract_title(
            source,
            (params.x, params.y, params.w, params.h),
            mode=params.mode,
            feather=params.feather,
            threshold=params.threshold,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return Response(content=buffer.getvalue(), media_type="image/png")


@router.post("/{asset_id}/title-treatment/save", response_model=SaveResponse)
def save(asset_id: str, params: TitleParams) -> SaveResponse:
    with SessionLocal() as session:
        asset = _asset_or_404(session, asset_id)
        source = _token_source(params.token)
        try:
            image = extract_title(
                source,
                (params.x, params.y, params.w, params.h),
                mode=params.mode,
                feather=params.feather,
                threshold=params.threshold,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        asset_dir = Path(settings.library_root) / "assets" / asset.id
        asset_dir.mkdir(parents=True, exist_ok=True)
        target = asset_dir / TITLE_FILENAME
        image.save(target)
        try:
            target.chmod(0o644)
        except OSError:
            pass
        meta = {
            "x": params.x,
            "y": params.y,
            "w": params.w,
            "h": params.h,
            "mode": params.mode,
            "feather": params.feather,
            "threshold": params.threshold,
            "width": image.width,
            "height": image.height,
        }
        (asset_dir / TITLE_META_FILENAME).write_text(
            json.dumps(meta, indent=2), encoding="utf-8"
        )
    shutil.rmtree(_token_dir(params.token), ignore_errors=True)
    return SaveResponse(
        url=f"/media/{asset_id}/{TITLE_FILENAME}", width=image.width, height=image.height
    )


@router.get("/{asset_id}/title-treatment", response_model=CurrentResponse)
def current(asset_id: str) -> CurrentResponse:
    with SessionLocal() as session:
        asset = _asset_or_404(session, asset_id)
        asset_dir = Path(settings.library_root) / "assets" / asset.id
        target = asset_dir / TITLE_FILENAME
        if not target.is_file():
            return CurrentResponse(url=None, params=None)
        params: dict[str, object] | None = None
        meta_path = asset_dir / TITLE_META_FILENAME
        if meta_path.is_file():
            try:
                params = json.loads(meta_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                params = None
        return CurrentResponse(url=f"/media/{asset_id}/{TITLE_FILENAME}", params=params)


@router.delete("/{asset_id}/title-treatment", status_code=204)
def remove(asset_id: str) -> None:
    with SessionLocal() as session:
        asset = _asset_or_404(session, asset_id)
        asset_dir = Path(settings.library_root) / "assets" / asset.id
        for name in (TITLE_FILENAME, TITLE_META_FILENAME):
            try:
                (asset_dir / name).unlink(missing_ok=True)
            except OSError:
                pass
    return None
