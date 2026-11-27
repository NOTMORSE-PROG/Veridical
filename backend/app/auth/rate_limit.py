"""In-process failed-login throttle (F9.1: "wrong password... rate
limited"). Sliding window per key (email); resets on process restart —
an honest, documented v1 limitation (config.py), not a hidden gap.

Keys come from whoever is calling (an email typed at sign-in, a client
address), so the table of keys is kept bounded: a key is forgotten once
its attempts have left the window, and `max_keys` caps how many are
remembered at once.
"""

import time
from collections import deque
from collections.abc import Callable


class LoginRateLimiter:
    def __init__(
        self,
        *,
        max_attempts: int,
        window_seconds: float,
        clock: Callable[[], float] | None = None,
        max_keys: int | None = None,
    ) -> None:
        self._max_attempts = max_attempts
        self._window_seconds = window_seconds
        self._clock = clock or time.monotonic
        # None = no cap (the callers in the app always pass the configured one).
        self._max_keys = max_keys
        self._attempts: dict[str, deque[float]] = {}

    def is_blocked(self, key: str) -> bool:
        return len(self._live(key)) >= self._max_attempts

    def record_failure(self, key: str) -> None:
        bucket = self._live(key)
        if not bucket and key not in self._attempts:
            self._make_room()
            self._attempts[key] = bucket
        bucket.append(self._clock())

    def record_attempt(self, key: str) -> None:
        """Same counter as `record_failure` — an alias for callers with no
        pass/fail notion (BUG-004/D-020's per-action limiter just counts
        "one more request happened," not login failures specifically)."""
        self.record_failure(key)

    def reset(self, key: str) -> None:
        self._attempts.pop(key, None)

    def tracked_keys(self) -> int:
        return len(self._attempts)

    def _live(self, key: str) -> deque[float]:
        """The key's attempts still inside the window. A key with none left
        is dropped, and asking about an unknown key stores nothing."""
        bucket = self._attempts.get(key)
        if bucket is None:
            return deque()
        self._prune(bucket)
        if not bucket:
            del self._attempts[key]
        return bucket

    def _prune(self, bucket: deque[float]) -> None:
        window_start = self._clock() - self._window_seconds
        while bucket and bucket[0] < window_start:
            bucket.popleft()

    def _make_room(self) -> None:
        """Called before a new key is stored. At the cap, first forget every
        key whose attempts have expired; if all are still live, forget the
        one that has been quiet longest."""
        if self._max_keys is None or len(self._attempts) < self._max_keys:
            return
        for key in list(self._attempts):
            self._live(key)
        while len(self._attempts) >= self._max_keys:
            quietest = min(self._attempts, key=lambda key: self._attempts[key][-1])
            del self._attempts[quietest]
