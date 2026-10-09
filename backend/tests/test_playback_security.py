from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time

import pytest

from app.security.playback import (
    PlaybackTicketError,
    cookie_max_age,
    request_ticket,
    verify_playback_ticket,
)


def _encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _ticket(
    *,
    secret: str,
    asset_id: str = "asset-123",
    user_id: str = "user-1",
    expires_at: int | None = None,
) -> str:
    now = int(time.time() * 1000)
    payload = {
        "v": 1,
        "scope": "playback",
        "assetId": asset_id,
        "userId": user_id,
        "iat": now,
        "exp": expires_at if expires_at is not None else now + 3600_000,
    }
    encoded_payload = _encode(json.dumps(payload, separators=(",", ":")).encode())
    signature = hmac.new(
        secret.encode(),
        encoded_payload.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{encoded_payload}.{_encode(signature)}"


def test_valid_ticket_is_asset_bound(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HAFFLIX_PLAYBACK_SECRET", "test-secret")
    ticket = _ticket(secret="test-secret")

    verified = verify_playback_ticket(ticket, "asset-123")

    assert verified.asset_id == "asset-123"
    assert verified.user_id == "user-1"


@pytest.mark.parametrize(
    ("mutator", "asset_id"),
    [
        (lambda token: token[:-2] + ("AA" if token[-2:] != "AA" else "BB"), "asset-123"),
        (lambda token: token, "another-asset"),
    ],
)
def test_tampered_or_misbinding_ticket_is_rejected(
    monkeypatch: pytest.MonkeyPatch,
    mutator,
    asset_id: str,
) -> None:
    monkeypatch.setenv("HAFFLIX_PLAYBACK_SECRET", "test-secret")
    ticket = mutator(_ticket(secret="test-secret"))

    with pytest.raises(PlaybackTicketError):
        verify_playback_ticket(ticket, asset_id)


def test_expired_ticket_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HAFFLIX_PLAYBACK_SECRET", "test-secret")
    expired = int(time.time() * 1000) - 1

    with pytest.raises(PlaybackTicketError, match="expired"):
        verify_playback_ticket(
            _ticket(secret="test-secret", expires_at=expired),
            "asset-123",
        )


def test_missing_secret_fails_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("HAFFLIX_PLAYBACK_SECRET", raising=False)
    monkeypatch.delenv("CINEMA_PLAYBACK_SECRET", raising=False)
    monkeypatch.delenv("CONVEX_SYNC_SECRET", raising=False)

    with pytest.raises(RuntimeError, match="not configured"):
        verify_playback_ticket(
            _ticket(secret="test-secret"),
            "asset-123",
        )


def test_sync_secret_fallback_is_not_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    """CONVEX_SYNC_SECRET must never be accepted as a playback signing secret."""
    monkeypatch.delenv("HAFFLIX_PLAYBACK_SECRET", raising=False)
    monkeypatch.delenv("CINEMA_PLAYBACK_SECRET", raising=False)
    monkeypatch.setenv("CONVEX_SYNC_SECRET", "legacy-sync-secret")

    with pytest.raises(RuntimeError, match="not configured"):
        verify_playback_ticket(
            _ticket(secret="legacy-sync-secret"),
            "asset-123",
        )


def test_bearer_scheme_is_case_insensitive(monkeypatch: pytest.MonkeyPatch) -> None:
    """Clients vary in Authorization casing — `bearer` must work like `Bearer`."""
    from types import SimpleNamespace

    monkeypatch.setenv("HAFFLIX_PLAYBACK_SECRET", "test-secret")
    ticket = _ticket(secret="test-secret")

    for scheme in ("Bearer", "bearer", "BEARER"):
        request = SimpleNamespace(headers={"authorization": f"{scheme} {ticket}"}, cookies={})
        assert request_ticket(request) == ticket  # type: ignore[arg-type]

    bare = SimpleNamespace(headers={}, cookies={"hafflix_playback": ticket})
    assert request_ticket(bare) == ticket  # type: ignore[arg-type]


def test_cookie_max_age_tracks_ticket_expiry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HAFFLIX_PLAYBACK_SECRET", "test-secret")
    ticket = _ticket(secret="test-secret")
    verified = verify_playback_ticket(ticket, "asset-123")
    assert 3590 <= cookie_max_age(verified) <= 3600


def test_media_endpoint_rejects_protected_ext_without_ticket() -> None:
    """GET /media/<asset>/package/.../playlist.m3u8 without auth must 401
    before touching disk or the database. Artwork (.webp) must NOT 401."""
    import asyncio
    from types import SimpleNamespace

    from fastapi import HTTPException

    from app.api import media as media_api

    anon = SimpleNamespace(headers={}, cookies={})
    with pytest.raises(HTTPException) as exc:
        asyncio.run(media_api.serve_media("asset-123", "package/x/playlist.m3u8", anon))  # type: ignore[arg-type]
    assert exc.value.status_code == 401

    # Thumbnail atlases contain movie frames and MUST 401 without auth
    with pytest.raises(HTTPException) as atlas_exc:
        asyncio.run(media_api.serve_media("asset-123", "thumbnails/thumb-atlas.webp", anon))  # type: ignore[arg-type]
    assert atlas_exc.value.status_code == 401

    with pytest.raises(HTTPException) as atlas_indexed_exc:
        asyncio.run(media_api.serve_media("asset-123", "thumbnails/thumb-atlas-0.webp", anon))  # type: ignore[arg-type]
    assert atlas_indexed_exc.value.status_code == 401

    # Public catalog artwork stays public: no 401 (falls through to 404 on this empty test env).
    with pytest.raises(HTTPException) as img_exc:
        asyncio.run(media_api.serve_media("no-such-asset", "poster.webp", anon))  # type: ignore[arg-type]
    assert img_exc.value.status_code == 404


def test_playback_cookie_secure_respects_proxy_headers(monkeypatch: pytest.MonkeyPatch) -> None:
    """Behind reverse proxies (Tailscale/Next.js rewrite), x-forwarded-proto sets Secure cookie."""
    from types import SimpleNamespace
    from unittest.mock import MagicMock
    from fastapi import Response
    from app.api.playback import playback

    monkeypatch.setenv("HAFFLIX_PLAYBACK_SECRET", "test-secret")
    ticket = _ticket(secret="test-secret")

    # Plain HTTP request with x-forwarded-proto: https
    request = SimpleNamespace(
        headers={"authorization": f"Bearer {ticket}", "x-forwarded-proto": "https"},
        cookies={},
        url=SimpleNamespace(scheme="http"),
    )
    response = MagicMock(spec=Response)

    # Mock DB query to avoid database access in this unit test
    with pytest.raises(Exception):
        # Will fail at session lookup after setting the cookie
        playback("asset-123", request, response)  # type: ignore[arg-type]

    response.set_cookie.assert_called_once()
    kwargs = response.set_cookie.call_args.kwargs
    assert kwargs["secure"] is True
    assert kwargs["httponly"] is True
    assert kwargs["samesite"] == "lax"

