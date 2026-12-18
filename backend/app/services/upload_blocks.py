"""Blocks of an upload that arrive out of order, over several connections at once.

The database keeps only how many bytes are there from the start of the file without a gap. What
arrived further ahead is remembered here, in memory: if the process restarts, the browser is told
that those blocks are missing and sends them again. It needs a single web process (as on Modal).
"""

from __future__ import annotations

import threading
import time
import uuid
from pathlib import Path


class ReceivedRanges:
    """Byte ranges already on disk: ``[0, prefix)`` plus separate ranges further ahead."""

    def __init__(self, prefix: int = 0) -> None:
        self.prefix = prefix
        self.ahead: list[tuple[int, int]] = []

    def add(self, start: int, end: int) -> None:
        merged: list[tuple[int, int]] = []
        for s, e in self.ahead:
            if e < start or end < s:
                merged.append((s, e))
            else:
                start, end = min(s, start), max(e, end)
        if start <= self.prefix:
            self.prefix = max(self.prefix, end)
        else:
            merged.append((start, end))
        self.ahead = sorted(r for r in merged if r[1] > self.prefix)

    def missing(self, total: int) -> list[tuple[int, int]]:
        gaps: list[tuple[int, int]] = []
        at = self.prefix
        for s, e in self.ahead:
            if s > at:
                gaps.append((at, s))
            at = max(at, e)
        if at < total:
            gaps.append((at, total))
        return gaps


class ParallelUpload:
    """What this process knows about one upload. Use it only while holding the upload's lock."""

    def __init__(self, *, upload_id: str, part_path: Path, total: int, received: int) -> None:
        self.upload_id = upload_id
        # Tells the browser whether it still talks to the same memory, or what it sent was forgotten
        self.state_id = uuid.uuid4().hex
        self.part_path = part_path
        self.total = total
        self.ranges = ReceivedRanges(received)
        self.saved_prefix = received
        self.saved_at = time.monotonic()
        self.closed = False


_GUARD = threading.Lock()
_ACTIVE: dict[str, ParallelUpload] = {}


def get_active(upload_id: str) -> ParallelUpload | None:
    with _GUARD:
        return _ACTIVE.get(upload_id)


def register(state: ParallelUpload, forget_after_seconds: float) -> None:
    """Keep the state, and forget the uploads nobody came back to."""
    now = time.monotonic()
    with _GUARD:
        for old in [s for s in _ACTIVE.values() if now - s.saved_at > forget_after_seconds]:
            old.closed = True
            del _ACTIVE[old.upload_id]
        _ACTIVE[state.upload_id] = state


def discard(upload_id: str) -> ParallelUpload | None:
    """Forget the state; connections still open on it can write no more."""
    with _GUARD:
        state = _ACTIVE.pop(upload_id, None)
    if state is not None:
        state.closed = True
    return state
