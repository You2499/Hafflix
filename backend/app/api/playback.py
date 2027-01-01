from __future__ import annotations

import json
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response
from sqlalchemy import select

from app.config import settings
from app.db import (
    Asset,
    AssetVersion,
    IFrameSet,
    SessionLocal,
    SubtitleTrack,
    ThumbnailSet,
    VideoRendition,
)
from app.domain.models import PlaybackSource, QualityBadges, SubtitleTrackPayload
from app.security.playback import (
    TICKET_COOKIE_NAME,
    cookie_max_age,
    request_ticket,
    require_playback_ticket,
)
from app.storage.filesystem import version_artwork_url

router = APIRouter(prefix="/api/v3/playback", tags=["playback"])


def _versioned_artwork(asset_id: str, url: str | None) -> str | None:
    return version_artwork_url(asset_id, url, settings.library_root)


def _media_root(asset_id: str, version: AssetVersion) -> str:
    if not version.published_path:
        return f"/media/{asset_id}"
    return f"/media/{asset_id}/v/{version.version}"


def _subtitle_url(asset_id: str, version: AssetVersion, track: SubtitleTrack) -> str:
    track_path = Path(track.webvtt_path)
    roots = (
        Path(version.published_path) if version.published_path else None,
        Path(version.staging_path),
    )
    for root in roots:
        if root is None:
            continue
        try:
            relative_path = track_path.relative_to(root)
        except ValueError:
            continue
        return f"{_media_root(asset_id, version)}/{relative_path.as_posix()}"
    raise HTTPException(
        status_code=500,
        detail="Subtitle track path is outside its asset version",
    )


def _subtitle_urls(
    asset_id: str,
    version: AssetVersion | None,
    tracks: list[SubtitleTrack],
) -> list[str]:
    if version is None:
        return []
    return [_subtitle_url(asset_id, version, track) for track in tracks if track.valid]


def _subtitle_tracks(
    asset_id: str,
    version: AssetVersion | None,
    tracks: list[SubtitleTrack],
) -> list[SubtitleTrackPayload]:
    if version is None:
        return []
    res = []
    for track in tracks:
        if track.valid:
            try:
                url = _subtitle_url(asset_id, version, track)
                res.append(
                    SubtitleTrackPayload(
                        id=track.id,
                        language=track.language,
                        label=track.label,
                        url=url,
                        default=track.default_track,
                    )
                )
            except Exception:
                continue
    return res


def _thumbnail_vtt_url(
    asset_id: str,
    version: AssetVersion | None,
    thumbnail_set: ThumbnailSet | None,
) -> str | None:
    """Versioned thumbs.vtt URL (`?v=<mtime>`).

    Sheets are immutable-year cached; without a version token a re-process
    that rewrites the same filenames serves stale previews for up to a
    year. One stat call per playback request.
    """
    if version is None or not isinstance(thumbnail_set, ThumbnailSet):
        return None
    url = f"{_media_root(asset_id, version)}/thumbnails/thumbs.vtt"
    roots = (
        Path(version.published_path) if version.published_path else None,
        Path(version.staging_path) if version.staging_path else None,
    )
    for root in roots:
        if root is None:
            continue
        try:
            candidate = root / "thumbnails" / "thumbs.vtt"
            if candidate.is_file():
                return f"{url}?v={int(candidate.stat().st_mtime)}"
        except OSError:
            continue
    return url


def _iframe_url(
    asset_id: str,
    version: AssetVersion | None,
    playlist_path: str | None,
) -> str | None:
    """Resolve the trickplay playlist to a servable /media URL.

    Falls back to the legacy iframe path only when the stored playlist
    cannot be relativized (legacy rows); the pipeline writes
    ``trickplay/iframe.m3u8``.
    """
    legacy = f"/media/assets/{asset_id}/iframe/index.vtt"
    if version is None or not playlist_path:
        return legacy
    track_path = Path(playlist_path)
    roots = (
        Path(version.published_path) if version.published_path else None,
        Path(version.staging_path),
    )
    for root in roots:
        if root is None:
            continue
        try:
            relative_path = track_path.relative_to(root)
        except ValueError:
            continue
        url = f"{_media_root(asset_id, version)}/{relative_path.as_posix()}"
        try:
            if track_path.is_file():
                url += f"?v={int(track_path.stat().st_mtime)}"
        except OSError:
            pass
        return url
    return legacy


def _media_family(codec: str, hdr_format: str | None, dolby_vision_profile: str | None) -> str:
    # DV profiles are stored as "5"/"8" or "8.x" (e.g. "8.4") — match by
    # prefix so real P8 rows don't fall through to hevc-hdr10.
    profile = (dolby_vision_profile or "").strip()
    if profile == "5" or profile.startswith("5."):
        return "dolby-vision-p5"
    if profile == "8" or profile.startswith("8."):
        return "dolby-vision-p8"
    if codec == "av1":
        return "av1-hdr10" if hdr_format else "av1-sdr"
    if codec == "hevc" and hdr_format == "HLG":
        return "hevc-hlg"
    if codec == "hevc" and hdr_format:
        return "hevc-hdr10"
    if codec == "hevc":
        return "hevc-sdr"
    return "h264-sdr"


def _media_family_manifests(
    asset_id: str,
    version: AssetVersion | None,
    renditions: list[VideoRendition],
    master_manifest_url: str,
) -> dict[str, str]:
    if version is None:
        return {}
    families = {
        _media_family(row.codec, row.hdr_format, row.dolby_vision_profile)
        for row in renditions
        if row.ready
    }
    manifests: dict[str, str] = {}
    base_dirs = (
        Path(version.published_path) if version.published_path else None,
        Path(version.staging_path) if version.staging_path else None,
    )
    for family in sorted(families):
        found_path = False
        for base in base_dirs:
            if base and (base / f"master-{family}.m3u8").is_file():
                manifests[family] = f"{_media_root(asset_id, version)}/master-{family}.m3u8"
                found_path = True
                break
        if not found_path:
            manifests[family] = master_manifest_url
    return manifests


@router.get("/{asset_id}", response_model=PlaybackSource)
def playback(asset_id: str, request: Request = None, response: Response = None) -> PlaybackSource:
    if request is not None and response is not None:
        ticket = require_playback_ticket(request, asset_id)
        presented = request_ticket(request) or ""
        is_secure = (
            request.url.scheme == "https"
            or request.headers.get("x-forwarded-proto", "").lower() == "https"
            or request.headers.get("x-forwarded-ssl", "").lower() == "on"
        )
        response.set_cookie(
            key=TICKET_COOKIE_NAME,
            value=presented,
            max_age=cookie_max_age(ticket),
            httponly=True,
            secure=is_secure,
            samesite="lax",
            path="/media",
        )
    with SessionLocal() as session:
        asset = session.scalar(select(Asset).where(Asset.id == asset_id))
        if asset is None:
            raise HTTPException(status_code=404, detail="Asset not found")
        if asset.state != "READY" or not asset.master_manifest_url:
            raise HTTPException(status_code=409, detail="Asset is not yet playable")

        version = session.scalar(
            select(AssetVersion)
            .where(
                AssetVersion.asset_id == asset.id,
                AssetVersion.status == "PUBLISHED",
            )
            .order_by(AssetVersion.version.desc())
            .limit(1)
        )
        subtitle_tracks = list(
            session.scalars(
                select(SubtitleTrack)
                .where(
                    SubtitleTrack.asset_version_id == (version.id if version else ""),
                    SubtitleTrack.valid.is_(True),
                )
                .order_by(
                    SubtitleTrack.default_track.desc(),
                    SubtitleTrack.language.asc(),
                    SubtitleTrack.label.asc(),
                )
            )
        )
        video_renditions = list(
            session.scalars(
                select(VideoRendition).where(
                    VideoRendition.asset_version_id == (version.id if version else ""),
                    VideoRendition.ready.is_(True),
                )
            )
        )
        thumbnail_set = session.scalar(
            select(ThumbnailSet).where(
                ThumbnailSet.asset_version_id == (version.id if version else ""),
                ThumbnailSet.ready.is_(True),
            )
        )
        thumbnail_vtt_url = _thumbnail_vtt_url(asset.id, version, thumbnail_set)
        iframe_set = session.scalar(
            select(IFrameSet).where(
                IFrameSet.asset_version_id == (version.id if version else ""),
                IFrameSet.ready.is_(True),
            )
        )
        master = (f"{_media_root(asset.id, version)}/master.m3u8"
                  if version and version.published_path else asset.master_manifest_url)
        widths: dict[str, list[int]] = {}
        for row in video_renditions:
            family = _media_family(row.codec, row.hdr_format, row.dolby_vision_profile)
            widths.setdefault(family, []).append(row.width)
        return PlaybackSource(
            family_widths={key: sorted(set(values)) for key, values in widths.items()},
            asset_id=asset.id,
            title=asset.title,
            master_manifest_url=master,
            media_family_manifests=_media_family_manifests(
                asset.id,
                version,
                video_renditions,
                master,
            ),
            subtitle_urls=_subtitle_urls(asset.id, version, subtitle_tracks),
            subtitles=_subtitle_tracks(asset.id, version, subtitle_tracks),
            iframe_index_url=_iframe_url(
                asset.id,
                version,
                getattr(iframe_set, "playlist_path", None) if iframe_set is not None else None,
            ),
            thumbnail_vtt_url=thumbnail_vtt_url,
            quality=QualityBadges.model_validate(
                json.loads(asset.quality_badges_json or "{}")
            ),
            poster_url=_versioned_artwork(asset.id, asset.poster_url),
            backdrop_url=_versioned_artwork(asset.id, asset.backdrop_url),
            release_year=asset.release_year,
            runtime_min=asset.runtime_min,
            synopsis=asset.synopsis,
            credits_start_seconds=getattr(asset, "credits_start_seconds", None),
            has_post_credits=bool(getattr(asset, "has_post_credits", False)),
            post_credit_stingers=(
                json.loads(asset.post_credit_stingers_json)
                if getattr(asset, "post_credit_stingers_json", None)
                else []
            ),
        )
