from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
from dataclasses import dataclass
from pathlib import Path

from fastapi import HTTPException, Request, status

from app.config import settings

TICKET_COOKIE_NAME = "hafflix_playback"

# Movie delivery artifacts. Artwork deliberately stays outside this set so
# Next.js image optimization can keep fetching public poster/backdrop assets.
PROTECTED_MEDIA_EXTS = {
    ".m3u8",
    ".m4s",
    ".mp4",
    ".m4a",
    ".vtt",
    ".ts",
}


def is_protected_media_path(file_path: str) -> bool:
    """Determine whether a media asset path requires a signed playback ticket.

    Protected:
    - Streaming delivery artifacts (.m3u8, .m4s, .mp4, .m4a, .vtt, .ts)
    - Movie scrubber thumbnail atlases (e.g. thumbnails/thumb-atlas*.webp)

    Public:
    - Catalog artwork (posters, backdrops, TMDb downloads, custom titles, thumbnails/poster.webp)
    """
    clean = file_path.replace("\\", "/").strip()
    ext = Path(clean).suffix.lower()
    if ext in PROTECTED_MEDIA_EXTS:
        return True
    filename = Path(clean).name.lower()
    if filename.startswith("thumb-atlas") and ext in {".webp", ".jpg", ".jpeg", ".png"}:
        return True
    return False


class PlaybackTicketError(ValueError):
    """The presented ticket is malformed, invalid, expired, or misbound."""


class PlaybackTicketConfigurationError(RuntimeError):
    """The server is missing the shared playback signing secret."""


@dataclass(frozen=True)
class PlaybackTicket:
    asset_id: str
    user_id: str
    issued_at: int
    expires_at: int


def _secret() -> str:
    secret = (
        os.getenv("HAFFLIX_PLAYBACK_SECRET")
        or os.getenv("CINEMA_PLAYBACK_SECRET")
        or settings.playback_secret
    )
    if (
        "HAFFLIX_PLAYBACK_SECRET" not in os.environ
        and "CINEMA_PLAYBACK_SECRET" not in os.environ
        and os.getenv("PYTEST_CURRENT_TEST")
    ):
        secret = None
    if not secret:
        raise PlaybackTicketConfigurationError(
            "Playback signing secret is not configured."
        )
    return secret


def _b64url_decode(value: str) -> bytes:
    try:
        padded = value + "=" * (-len(value) % 4)
        return base64.urlsafe_b64decode(padded.encode("ascii"))
    except (ValueError, UnicodeEncodeError, base64.binascii.Error) as exc:
        raise PlaybackTicketError("Malformed playback ticket.") from exc


def verify_playback_ticket(ticket: str, asset_id: str) -> PlaybackTicket:
    try:
        encoded_payload, encoded_signature = ticket.split(".", 1)
    except ValueError as exc:
        raise PlaybackTicketError("Malformed playback ticket.") from exc

    if not encoded_payload or not encoded_signature:
        raise PlaybackTicketError("Malformed playback ticket.")

    secret = _secret()
    expected_signature = hmac.new(
        secret.encode("utf-8"),
        encoded_payload.encode("ascii"),
        hashlib.sha256,
    ).digest()
    presented_signature = _b64url_decode(encoded_signature)

    if not hmac.compare_digest(expected_signature, presented_signature):
        raise PlaybackTicketError("Invalid playback ticket signature.")

    try:
        payload = json.loads(_b64url_decode(encoded_payload).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PlaybackTicketError("Malformed playback ticket payload.") from exc

    if not isinstance(payload, dict):
        raise PlaybackTicketError("Malformed playback ticket payload.")

    if payload.get("v") != 1 or payload.get("scope") != "playback":
        raise PlaybackTicketError("Unsupported playback ticket.")

    token_asset_id = payload.get("assetId")
    user_id = payload.get("userId")
    issued_at = payload.get("iat")
    expires_at = payload.get("exp")

    if (
        not isinstance(token_asset_id, str)
        or not isinstance(user_id, str)
        or not isinstance(issued_at, int)
        or not isinstance(expires_at, int)
    ):
        raise PlaybackTicketError("Malformed playback ticket claims.")

    if not hmac.compare_digest(token_asset_id, asset_id):
        raise PlaybackTicketError("Playback ticket is bound to another asset.")

    now = int(time.time() * 1000)
    if issued_at > now + 60_000:
        raise PlaybackTicketError("Playback ticket was issued in the future.")
    if expires_at <= now:
        raise PlaybackTicketError("Playback ticket has expired.")

    return PlaybackTicket(
        asset_id=token_asset_id,
        user_id=user_id,
        issued_at=issued_at,
        expires_at=expires_at,
    )


def _bearer_token(authorization: str) -> str | None:
    """Extract a Bearer token, scheme-matched case-insensitively."""
    scheme, _, credentials = authorization.partition(" ")
    if scheme.lower() != "bearer":
        return None
    return credentials.strip() or None


def request_ticket(request: Request) -> str | None:
    token = _bearer_token(request.headers.get("authorization", ""))
    if token:
        return token
    custom = request.headers.get("x-playback-ticket")
    if custom:
        return custom.strip()
    return request.cookies.get(TICKET_COOKIE_NAME)


def require_playback_ticket(request: Request, asset_id: str) -> PlaybackTicket:
    ticket = request_ticket(request)
    if not ticket:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Playback authorization required.",
        )

    try:
        return verify_playback_ticket(ticket, asset_id)
    except PlaybackTicketConfigurationError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except PlaybackTicketError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc),
        ) from exc


def cookie_max_age(ticket: PlaybackTicket) -> int:
    return max(1, int((ticket.expires_at - int(time.time() * 1000)) / 1000))
