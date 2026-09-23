from __future__ import annotations

from dataclasses import dataclass

from app.domain.models import JobStatus


@dataclass(frozen=True)
class RecoveryDecision:
    status: JobStatus
    retryable: bool
    reason: str


RETRYABLE_ERRORS = (
    "timeout",
    "temporarily unavailable",
    "resource busy",
    "broken pipe",
    "connection reset",
    "try again",
)


def classify_failure(message: str, attempt_count: int, max_attempts: int) -> RecoveryDecision:
    if attempt_count < 1:
        raise ValueError("attempt_count must be positive")
    if max_attempts < 1:
        raise ValueError("max_attempts must be positive")

    normalized = message.strip().lower()
    retryable = any(token in normalized for token in RETRYABLE_ERRORS)
    if retryable and attempt_count < max_attempts:
        return RecoveryDecision(JobStatus.QUEUED, True, "retryable worker failure")
    if retryable:
        return RecoveryDecision(JobStatus.FAILED, False, "retry limit exhausted")
    return RecoveryDecision(JobStatus.FAILED, False, "terminal worker failure")
