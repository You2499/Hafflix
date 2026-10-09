"""Convex movie metadata sync — best-effort, fire-and-forget.

After publication (or admin metadata edit), this module pushes a snapshot
of the movie's metadata to the Convex `/api/sync-movie` HTTP action.
It uses stdlib ``urllib`` so there is zero new production dependency.
The sync runs on a daemon thread and never blocks the pipeline or API.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import urllib.request
import urllib.error
from typing import Any

log = logging.getLogger(__name__)

# ── Configuration ────────────────────────────────────────────────────────────

_CONVEX_SITE_URL = os.getenv(
    "CONVEX_SITE_URL",
    # Default: derive .site URL from the cloud URL
    "https://sensible-lark-802.convex.site",
)
_CONVEX_SYNC_SECRET = os.getenv(
    "CONVEX_SYNC_SECRET",
    "hafflix-cinema-convex-sync-secret-2026",
)
_ENDPOINT = f"{_CONVEX_SITE_URL.rstrip('/')}/api/sync-movie"
_DELETE_ENDPOINT = f"{_CONVEX_SITE_URL.rstrip('/')}/api/delete-movie"
_SET_CREDITS_ENDPOINT = f"{_CONVEX_SITE_URL.rstrip('/')}/api/set-credits"
_UPDATE_TINTS_ENDPOINT = f"{_CONVEX_SITE_URL.rstrip('/')}/api/update-movie-tints"
_TIMEOUT_SECONDS = 10


# ── Public API ───────────────────────────────────────────────────────────────

def sync_movie_to_convex(payload: dict[str, Any]) -> None:
    """Fire-and-forget push of movie metadata to Convex.

    Runs in a daemon thread so the caller is never blocked.
    Failures are logged but never raised to the pipeline.
    """
    thread = threading.Thread(
        target=_do_sync,
        args=(payload,),
        daemon=True,
        name="convex-sync",
    )
    thread.start()


def delete_movie_from_convex(asset_id: str) -> None:
    """Fire-and-forget deletion of a movie from Convex when removed from the library.

    Runs in a daemon thread so the caller is never blocked.
    """
    thread = threading.Thread(
        target=_do_delete,
        args=(asset_id,),
        daemon=True,
        name="convex-delete",
    )
    thread.start()


def set_credits_in_convex(
    asset_id: str,
    credits_start_seconds: float | None,
    has_post_credits: bool,
    post_credit_stingers: list[dict[str, Any]] | None = None,
) -> None:
    """Fire-and-forget push of admin credit-roll marking to Convex.

    Runs in a daemon thread so the caller is never blocked.
    """
    thread = threading.Thread(
        target=_do_set_credits,
        args=(asset_id, credits_start_seconds, has_post_credits, post_credit_stingers),
        daemon=True,
        name="convex-credits",
    )
    thread.start()


def update_movie_tints_in_convex(
    asset_id: str,
    *,
    poster_tint: str | None = None,
    backdrop_tint: str | None = None,
) -> None:
    """Fire-and-forget push of pre-calculated tints to Convex.

    Runs in a daemon thread so the caller is never blocked.
    """
    thread = threading.Thread(
        target=_do_update_tints,
        args=(asset_id, poster_tint, backdrop_tint),
        daemon=True,
        name="convex-tints-sync",
    )
    thread.start()


from app.config import settings
from app.storage.filesystem import media_file_url, version_artwork_url


def _versioned_url(asset_id: str, url: str | None) -> str | None:
    # Thin alias over the canonical helper (kept so existing call sites
    # read unchanged); see version_artwork_url for the contract.
    return version_artwork_url(asset_id, url, settings.library_root)


def build_sync_payload(
    asset_id: str,
    title: str,
    *,
    synopsis: str | None = None,
    release_year: int | None = None,
    runtime_min: int | None = None,
    genres: list[str] | None = None,
    poster_url: str | None = None,
    backdrop_url: str | None = None,
    duration_seconds: float = 0.0,
    quality_badges: dict[str, Any] | None = None,
    tint_color: str | None = None,
    poster_tint: str | None = None,
    backdrop_tint: str | None = None,
    title_treatment_url: str | None = None,
    title_treatment_source_url: str | None = None,
) -> dict[str, Any]:
    """Build a Convex-compatible upsertMovie payload from Asset fields."""
    badges = quality_badges or {}
    effective_poster_tint = poster_tint or tint_color
    return {
        "assetId": asset_id,
        "title": title,
        "synopsis": synopsis,
        "releaseYear": release_year,
        "runtimeMin": runtime_min,
        "genres": genres or [],
        "posterUrl": _versioned_url(asset_id, poster_url),
        "backdropUrl": _versioned_url(asset_id, backdrop_url),
        "durationSeconds": round(duration_seconds, 2),
        "tintColor": tint_color or effective_poster_tint,
        "posterTint": effective_poster_tint,
        "backdropTint": backdrop_tint,
        "titleTreatmentUrl": _versioned_url(asset_id, title_treatment_url),
        "titleTreatmentSourceUrl": _versioned_url(asset_id, title_treatment_source_url),
        "qualityBadges": {
            "resolution": badges.get("resolution"),
            "tierKey": badges.get("tier_key"),
            "hdr": badges.get("hdr"),
            "dolbyVision": bool(badges.get("dolby_vision", False)),
            "audioLabel": badges.get("audio_label"),
            "audioChannels": badges.get("audio_channels"),
            "fps": badges.get("fps"),
            "languages": badges.get("languages", []),
        },
    }


# ── Internal ─────────────────────────────────────────────────────────────────

def _do_sync(payload: dict[str, Any]) -> None:
    """Blocking POST to Convex — called from a daemon thread."""
    try:
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            _ENDPOINT,
            data=data,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {_CONVEX_SYNC_SECRET}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=_TIMEOUT_SECONDS) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            log.info(
                "[CONVEX_SYNC] Synced movie '%s' → %s %s",
                payload.get("title", "?"),
                resp.status,
                body[:200],
            )
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:300]
        log.warning(
            "[CONVEX_SYNC] HTTP %d syncing '%s': %s",
            exc.code,
            payload.get("title", "?"),
            body,
        )
    except Exception:
        log.warning(
            "[CONVEX_SYNC] Failed to sync '%s' to Convex (network/timeout)",
            payload.get("title", "?"),
            exc_info=True,
        )


def _do_delete(asset_id: str) -> None:
    """Blocking POST to Convex delete endpoint — called from a daemon thread."""
    try:
        data = json.dumps({"assetId": asset_id}).encode("utf-8")
        req = urllib.request.Request(
            _DELETE_ENDPOINT,
            data=data,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {_CONVEX_SYNC_SECRET}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=_TIMEOUT_SECONDS) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            log.info(
                "[CONVEX_SYNC] Deleted movie '%s' from Convex → %s %s",
                asset_id,
                resp.status,
                body[:200],
            )
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:300]
        log.warning(
            "[CONVEX_SYNC] HTTP %d deleting '%s' from Convex: %s",
            exc.code,
            asset_id,
            body,
        )
    except Exception:
        log.warning(
            "[CONVEX_SYNC] Failed to delete '%s' from Convex (network/timeout)",
            asset_id,
            exc_info=True,
        )


def _do_set_credits(
    asset_id: str,
    credits_start_seconds: float | None,
    has_post_credits: bool,
    post_credit_stingers: list[dict[str, Any]] | None = None,
) -> None:
    """Blocking POST to Convex set-credits endpoint — called from a daemon thread."""
    try:
        payload: dict[str, Any] = {
            "assetId": asset_id,
            "hasPostCredits": bool(has_post_credits),
        }
        if credits_start_seconds is not None:
            payload["creditsStart"] = float(credits_start_seconds)
        if post_credit_stingers:
            payload["postCreditStingers"] = [
                {
                    "start": float(item["start_seconds"]),
                    **(
                        {"end": float(item["end_seconds"])}
                        if isinstance(item.get("end_seconds"), (int, float))
                        else {}
                    ),
                }
                for item in post_credit_stingers
                if isinstance(item, dict)
            ]
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            _SET_CREDITS_ENDPOINT,
            data=data,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {_CONVEX_SYNC_SECRET}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=_TIMEOUT_SECONDS) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            log.info(
                "[CONVEX_SYNC] Set credits for '%s' → %s %s",
                asset_id,
                resp.status,
                body[:200],
            )
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:300]
        log.warning(
            "[CONVEX_SYNC] HTTP %d setting credits for '%s': %s",
            exc.code,
            asset_id,
            body,
        )
    except Exception:
        log.warning(
            "[CONVEX_SYNC] Failed to set credits for '%s' (network/timeout)",
            asset_id,
            exc_info=True,
        )


def _do_update_tints(    asset_id: str,
    poster_tint: str | None,
    backdrop_tint: str | None,
) -> None:
    """Blocking POST to Convex update-movie-tints endpoint — called from a daemon thread."""
    try:
        payload: dict[str, Any] = {"assetId": asset_id}
        if poster_tint:
            payload["posterTint"] = poster_tint
            payload["tintColor"] = poster_tint
        if backdrop_tint:
            payload["backdropTint"] = backdrop_tint
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            _UPDATE_TINTS_ENDPOINT,
            data=data,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {_CONVEX_SYNC_SECRET}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=_TIMEOUT_SECONDS) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            log.info(
                "[CONVEX_SYNC] Updated tints for movie '%s' in Convex → %s %s",
                asset_id,
                resp.status,
                body[:200],
            )
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:300]
        log.warning(
            "[CONVEX_SYNC] HTTP %d updating tints for '%s' in Convex: %s",
            exc.code,
            asset_id,
            body,
        )
    except Exception:
        log.warning(
            "[CONVEX_SYNC] Failed to update tints for '%s' in Convex (network/timeout)",
            asset_id,
            exc_info=True,
        )
