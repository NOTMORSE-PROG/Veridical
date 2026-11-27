"""Per-instructor rate limiting for quota-spending endpoints (BUG-004,
D-020): defense-in-depth against a single actor exhausting the shared
Gemini pool (D-001/D-014). Reuses the same sliding-window primitive as
login throttling (`app/auth/rate_limit.py`) — one algorithm, many scopes.
"""

from app.auth.rate_limit import LoginRateLimiter
from app.config import Settings
from app.errors import RateLimitedError

_limiters: dict[str, LoginRateLimiter] = {}


def _max_attempts_for(settings: Settings, scope: str) -> int:
    """V-077: a scope may carry its own budget; every other scope shares the
    D-020 default."""
    if scope == "library_submission":
        return settings.library_submission_rate_limit_max_attempts
    if scope == "docx_source_image":
        return settings.docx_source_image_rate_limit_max_attempts
    if scope == "storage_probe":
        return settings.storage_probe_rate_limit_max_attempts
    if scope == "pdf_page_text":
        return settings.pdf_page_text_rate_limit_max_attempts
    if scope == "evidence_source":
        return settings.evidence_source_rate_limit_max_attempts
    return settings.action_rate_limit_max_attempts


def _get_limiter(settings: Settings, scope: str) -> LoginRateLimiter:
    limiter = _limiters.get(scope)
    if limiter is None:
        limiter = LoginRateLimiter(
            max_attempts=_max_attempts_for(settings, scope),
            window_seconds=settings.action_rate_limit_window_seconds,
            max_keys=settings.rate_limit_max_tracked_keys,
        )
        _limiters[scope] = limiter
    return limiter


def enforce_action_rate_limit(settings: Settings, scope: str, instructor_id: int) -> None:
    """Raise `RateLimitedError` if `instructor_id` has exceeded the shared
    per-scope budget (config, D-020). Call once per request, before doing
    the expensive/quota-spending work — each `scope` (e.g. "check_run",
    "manuscript_ingest", "rubric_upload") gets its own independent bucket
    per instructor, so hammering one endpoint doesn't lock out another."""
    limiter = _get_limiter(settings, scope)
    key = str(instructor_id)
    if limiter.is_blocked(key):
        raise RateLimitedError("Too many requests, please wait a bit before trying again.")
    limiter.record_attempt(key)
