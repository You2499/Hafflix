"""Vertex AI (GCP billing) generation backend for Hafflix Intelligence.

Primary route for all Gemini calls so usage burns GCP credits instead of
the AI Studio prepayment wallet. Auth is a Cloud API key + explicit project
(no gcloud/ADC needed):

    GOOGLE_CLOUD_PROJECT  - GCP project holding the credits
    GOOGLE_CLOUD_LOCATION - region, default "global"
    GOOGLE_API_KEY        - Cloud API key with Vertex AI API access

Callers use vertex_generate() first and fall back to the AI Studio REST key
only when Vertex is unconfigured or fails non-transiently.
"""

from __future__ import annotations

import logging
import os
import random
import time
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

log = logging.getLogger(__name__)

# Ensure backend/.env is loaded (mirrors cluster_naming).
_ENV_FILE = Path(__file__).resolve().parent.parent.parent / ".env"
if _ENV_FILE.exists():
    load_dotenv(_ENV_FILE)

# Single-model policy (bake-off winner, Oct 2026): gemini-3.8-flash had the
# strongest editorial voice of the flash family with healthy latency.
# One model everywhere = one consistent voice, no failover lottery.
# Retries below are same-model retries for transient 503/429s.
VERTEX_MODEL_ORDER: list[str] = [
    "gemini-3.8-flash",
]
VERTEX_TIMEOUT_MS = 10_000
VERTEX_MAX_ATTEMPTS = 2
VERTEX_DISABLED_COOLDOWN_SECONDS = 600.0
# 402/400/403/404 are billing/request problems: never retry, fail over tier.
VERTEX_RETRYABLE_CODES: set[int] = {408, 429, 500, 502, 503, 504}


def vertex_configured() -> bool:
    if time.monotonic() < _vertex_disabled_until:
        return False
    return bool(os.getenv("GOOGLE_CLOUD_PROJECT") and os.getenv("GOOGLE_API_KEY"))


_cached_client: Any | None = None
_client_init_failed = False
_vertex_disabled_until: float = 0.0


def _client() -> Any | None:
    """Build the Gen AI SDK Vertex client once. None when misconfigured."""
    global _cached_client, _client_init_failed
    if _client_init_failed:
        return None
    if _cached_client is None:
        try:
            from google import genai
            from google.genai import types

            _cached_client = genai.Client(
                vertexai=True,
                project=os.getenv("GOOGLE_CLOUD_PROJECT"),
                location=os.getenv("GOOGLE_CLOUD_LOCATION", "global"),
                api_key=os.getenv("GOOGLE_API_KEY"),
                http_options=types.HttpOptions(timeout=VERTEX_TIMEOUT_MS),
            )
        except Exception as exc:
            log.warning("[VERTEX] Client init failed, Vertex tier disabled: %s", exc)
            _client_init_failed = True
            return None
    return _cached_client


def _error_code(exc: Exception) -> int | None:
    code = getattr(exc, "code", None)
    if isinstance(code, int):
        return code
    status = str(getattr(exc, "status", "") or "").upper()
    if "RESOURCE_EXHAUSTED" in status:
        return 429
    if "UNAVAILABLE" in status:
        return 503
    if "DEADLINE_EXCEEDED" in status:
        return 504
    return None


def _config(temperature: float, max_tokens: int, response_json: bool) -> Any:
    from google.genai import types

    kwargs: dict[str, Any] = {
        "temperature": temperature,
        "max_output_tokens": max_tokens,
    }
    if response_json:
        kwargs["response_mime_type"] = "application/json"
    try:
        kwargs["thinking_config"] = types.ThinkingConfig(thinking_budget=0)
    except Exception:
        pass
    return types.GenerateContentConfig(**kwargs)


def vertex_generate(
    prompt: str,
    temperature: float,
    max_tokens: int,
    response_json: bool = False,
) -> tuple[str | None, str | None]:
    """Generate text via Vertex AI across the failover model order.

    Returns (model_id, text) on success, (None, None) when Vertex is
    unusable. Transient errors get 1 retry + backoff per model; billing and
    request errors abort the tier immediately so callers fail over fast.
    """
    client = _client()
    if client is None:
        return None, None

    for model in VERTEX_MODEL_ORDER:
        for attempt in range(1, VERTEX_MAX_ATTEMPTS + 1):
            try:
                resp = client.models.generate_content(
                    model=model,
                    contents=prompt,
                    config=_config(temperature, max_tokens, response_json),
                )
                text = (resp.text or "").strip()
                if text:
                    log.info("[VERTEX] Generated via %s (%d chars)", model, len(text))
                    return model, text
                log.warning("[VERTEX] Model %s returned empty text, trying next.", model)
                break
            except Exception as exc:
                code = _error_code(exc)
                msg = str(exc)[:200]
                if code in VERTEX_RETRYABLE_CODES or (code is None and attempt < VERTEX_MAX_ATTEMPTS):
                    # Unknown SDK errors (timeouts surface without codes):
                    # retry once, then move to the next model.
                    if attempt < VERTEX_MAX_ATTEMPTS:
                        log.warning("[VERTEX] Transient error on %s (attempt %d/%d), backing off: %s",
                                    model, attempt, VERTEX_MAX_ATTEMPTS, msg)
                        time.sleep(2.0 * attempt + random.uniform(0, 1.0))
                        continue
                if code is not None and code not in VERTEX_RETRYABLE_CODES:
                    global _vertex_disabled_until
                    _vertex_disabled_until = time.monotonic() + VERTEX_DISABLED_COOLDOWN_SECONDS
                    log.warning("[VERTEX] Non-retryable error (HTTP %d), abandoning Vertex tier for %.0fs: %s", code, VERTEX_DISABLED_COOLDOWN_SECONDS, msg)
                    return None, None
                log.warning("[VERTEX] Model %s failed (%s), trying next.", model, msg)
                break
    return None, None
