from __future__ import annotations

import math
import threading
import time
from collections import deque

from fastapi import Request

WINDOW_SECONDS = 60.0


def classify_rate_limit_bucket(method: str, path: str) -> str | None:
    """Map an HTTP request to a rate-limit bucket, or None if exempt (§4.1 E2)."""
    upper = method.upper()
    if upper == "POST" and path == "/api/v1/auth/verify":
        return "auth"
    if upper == "PATCH" and path.startswith("/api/v1/uploads/"):
        return "chunk"
    if upper in {"POST", "PATCH", "PUT", "DELETE"} and path.startswith("/api/v1/"):
        return "write"
    return None


def extract_client_ip(request: Request, trust_proxy_headers: bool) -> str:
    """Resolve client IP address, honoring forwarded headers only when explicitly trusted."""
    if trust_proxy_headers:
        xff = request.headers.get("x-forwarded-for")
        if xff:
            first = xff.split(",")[0].strip()
            if first:
                return first
        x_real = request.headers.get("x-real-ip")
        if x_real and x_real.strip():
            return x_real.strip()
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


class SlidingWindowRateLimiter:
    """Thread-safe in-memory per-(bucket, client_ip) 60-second sliding-window rate limiter."""

    def __init__(
        self,
        limits_per_minute: dict[str, int],
        window_seconds: float = WINDOW_SECONDS,
    ) -> None:
        self.limits = dict(limits_per_minute)
        self.window_seconds = window_seconds
        self._lock = threading.Lock()
        self._hits: dict[tuple[str, str], deque[float]] = {}
        self._calls = 0

    def _prune_stale_keys(self, cutoff: float) -> None:
        stale = [k for k, dq in self._hits.items() if not dq or dq[-1] <= cutoff]
        for k in stale:
            del self._hits[k]

    def allow(self, bucket: str, client_ip: str) -> tuple[bool, int]:
        """Return (allowed, retry_after_seconds)."""
        limit = self.limits.get(bucket)
        if limit is None or limit <= 0:
            return True, 0

        now = time.monotonic()
        cutoff = now - self.window_seconds
        key = (bucket, client_ip)

        with self._lock:
            self._calls += 1
            if self._calls % 512 == 0 or len(self._hits) > 2048:
                self._prune_stale_keys(cutoff)

            dq = self._hits.setdefault(key, deque())
            while dq and dq[0] <= cutoff:
                dq.popleft()

            if len(dq) >= limit:
                wait_sec = max(1, int(math.ceil(self.window_seconds - (now - dq[0]))))
                return False, wait_sec

            dq.append(now)
            return True, 0
