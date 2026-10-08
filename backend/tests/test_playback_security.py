from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time

import pytest

from app.security.playback import (
    PlaybackTicketError,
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
        (lambda token: token[:-1] + ("A" if token[-1] != "A" else "B"), "asset-123"),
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
    monkeypatch.delenv("CONVEX_SYNC_SECRET", raising=False)

    with pytest.raises(RuntimeError, match="not configured"):
        verify_playback_ticket(
            _ticket(secret="test-secret"),
            "asset-123",
        )
