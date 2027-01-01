from __future__ import annotations

from dataclasses import dataclass

from app.domain.models import JobStatus


@dataclass(frozen=True)
class RecoveryDecision:
    status: JobStatus
    retryable: bool
    reason: str
    repair_from: str | None = None
    delay_seconds: int = 0


RETRYABLE_ERRORS = (
    "timeout", "timed out", "stopped reporting progress", "database is locked",
    "no space left on device", "disk quota exceeded", "session invalidated",
    "temporarily unavailable",
    "resource busy",
    "broken pipe",
    "connection reset",
    "try again",
)


def classify_failure(message: str, attempt_count: int, max_attempts: int, stage: str | None = None) -> RecoveryDecision:
    if attempt_count < 1:
        raise ValueError("attempt_count must be positive")
    if max_attempts < 1:
        raise ValueError("max_attempts must be positive")

    normalized = message.strip().lower()
    repair = None
    if stage in {"PACKAGE", "HLS", "MANIFESTS", "QC", "BROWSER_QUALIFICATION"} and any(
        token in normalized for token in (
            "truncated cmaf", "truncated packaged", "missing moof", "missing independent",
            "no video segments", "invalid fragment", "reused package tree", "missing sample flags",
            "missing segment", "package resume self-heal failed", "invalid header in", "missing init", "missing playlist",
            "cmaf payload differs", "missing media payload", "video changed after remux verification",
            "missing verified packaging input",
        )
    ):
        repair = "PACKAGE"
    if stage == "AUDIO_DELIVERY" and "invalid delivered audio" in normalized:
        repair = stage
    if stage == "THUMBNAILS" and "thumbnail extraction failed" in normalized:
        repair = stage
    retryable = bool(repair) or any(token in normalized for token in RETRYABLE_ERRORS)
    if retryable and attempt_count < max_attempts:
        disk = "no space left" in normalized or "disk quota" in normalized
        delay = 300 if disk else (min(120, 5 * 2 ** min(5, attempt_count - 2)) if attempt_count > 1 else 0)
        return RecoveryDecision(JobStatus.QUEUED, True,
                                f"rebuild from {repair}" if repair else "retryable worker failure",
                                repair, delay)
    if retryable:
        return RecoveryDecision(JobStatus.FAILED, False, "retry limit exhausted")
    return RecoveryDecision(JobStatus.FAILED, False, "terminal worker failure")
