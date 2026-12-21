from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal, Protocol

from app.services.storage import StorageService


StopRequest = Literal["cancel", "pause"]


@dataclass(frozen=True)
class ClaimedJob:
    job_id: str
    attempts: int
    input_relpath: str | None
    options: dict[str, Any]
    existing_warnings: list[dict[str, Any]]


class JobQueue(Protocol):
    def claim_next(self, worker_id: str) -> ClaimedJob | None: ...

    def renew_lease(self, job_id: str, worker_id: str) -> None: ...

    def update_progress(
        self,
        job_id: str,
        stage: str,
        progress_pct: int,
        media_type: str | None = None,
        duration_seconds: float | None = None,
    ) -> None: ...

    def complete_job(
        self,
        job_id: str,
        result_relpath: str,
        detected_language: str,
        language_probability: float,
        duration_seconds: float,
        media_type: str,
        engine: dict[str, Any],
        metrics: dict[str, Any],
        warnings: list[dict[str, Any]],
        playback_relpath: str | None = None,
        options_update: dict[str, Any] | None = None,
    ) -> None: ...

    def fail_job(
        self,
        job_id: str,
        error_code: str,
        error_message: str,
        warnings: list[dict[str, Any]] | None = None,
    ) -> None: ...

    def mark_cancelled(self, job_id: str) -> None: ...

    def end_translation(self, job_id: str, warning: dict[str, Any] | None) -> None: ...

    def stop_requested(self, job_id: str) -> StopRequest | None: ...

    def requeue_paused(self, job_id: str, worker_id: str) -> None: ...

    def reap_expired_leases(self, storage: StorageService) -> int: ...

    def queue_length(self) -> int: ...

    def ready_length(self) -> int: ...

    def queue_position(self, job_id: str) -> int | None: ...
