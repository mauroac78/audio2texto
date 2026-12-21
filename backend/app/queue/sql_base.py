from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import Engine, case, func, select, text, update
from sqlalchemy.orm import sessionmaker

from app.db.models import Job
from app.db.session import create_session_factory
from app.queue.base import ClaimedJob, StopRequest
from app.services.app_settings import is_queue_paused
from app.services.storage import StorageService


_BACK_IN_QUEUE: dict[str, Any] = {
    "status": "queued",
    "stage": None,
    "progress_pct": 0,
    "worker_id": None,
    "lease_expires_at": None,
    "started_at": None,
}


# A job waits for a duplicate only while that one may still give it a result. However it ends
# (cancelled, failed, its worker lost), the job is free to run on its own.
NOT_WAITING_SQL = """NOT EXISTS (
    SELECT 1 FROM jobs AS awaited
    WHERE awaited.id = jobs.depends_on_job_id
      AND awaited.status IN ('queued', 'running', 'cancelling')
)"""


# In a job's options: a finished transcript to be translated, {"translate_to", "translator"}
TRANSLATE_EXISTING = "_translate_existing"


def restore_after_translation(job: Job, warning: dict[str, Any] | None, now: datetime) -> None:
    """Put a finished transcript back as completed after a translation that did not end."""
    job.options = {k: v for k, v in (job.options or {}).items() if k != TRANSLATE_EXISTING}
    job.status = "completed"
    job.stage = "finalizing"
    job.progress_pct = 100
    job.is_paused = False
    job.cancel_requested = False
    job.worker_id = None
    job.lease_expires_at = None
    job.error_code = None
    job.error_message = None
    if warning is not None:
        others = [w for w in (job.warnings or []) if not str(w.get("code", "")).startswith("TRANSLATION_")]
        job.warnings = [*others, warning]
    job.updated_at = now


def build_claimed_job(row: Any) -> ClaimedJob:
    """Convert a RETURNING row from claim_next into a ClaimedJob instance."""
    raw_options = row[3]
    options = json.loads(raw_options) if isinstance(raw_options, str) else (raw_options or {})
    raw_warnings = row[4]
    warnings = json.loads(raw_warnings) if isinstance(raw_warnings, str) else (raw_warnings or [])
    return ClaimedJob(
        job_id=str(row[0]),
        attempts=int(row[1]),
        input_relpath=row[2],
        options=options,
        existing_warnings=list(warnings),
    )


class BaseSQLJobQueue:
    """Shared SQLAlchemy ORM queue operations portable across SQLite WAL and PostgreSQL."""

    def __init__(
        self,
        engine: Engine,
        lease_duration_seconds: int = 60,
        max_attempts: int = 2,
    ) -> None:
        self.engine = engine
        self.Session: sessionmaker = create_session_factory(engine)
        self.lease_duration_seconds = lease_duration_seconds
        self.max_attempts = max_attempts

    def renew_lease(self, job_id: str, worker_id: str) -> None:
        now = datetime.now(timezone.utc)
        lease_until = now + timedelta(seconds=self.lease_duration_seconds)
        with self.Session() as session:
            job = session.get(Job, job_id)
            if job and job.status in {"running", "cancelling"} and job.worker_id == worker_id:
                job.lease_expires_at = lease_until
                job.updated_at = now
                session.commit()

    def update_progress(
        self,
        job_id: str,
        stage: str,
        progress_pct: int,
        media_type: str | None = None,
        duration_seconds: float | None = None,
    ) -> None:
        now = datetime.now(timezone.utc)
        with self.Session() as session:
            job = session.get(Job, job_id)
            if job is None or job.status not in {"running", "cancelling"}:
                return
            job.stage = stage
            job.progress_pct = max(0, min(100, int(progress_pct)))
            if media_type is not None:
                job.media_type = media_type
            if duration_seconds is not None:
                job.duration_seconds = duration_seconds
            job.updated_at = now
            session.commit()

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
    ) -> None:
        now = datetime.now(timezone.utc)
        with self.Session() as session:
            job = session.get(Job, job_id)
            if job is None:
                return
            if options_update is not None:
                options = {k: v for k, v in (job.options or {}).items() if k != TRANSLATE_EXISTING}
                job.options = {**options, **options_update}
            job.status = "completed"
            job.is_paused = False
            job.stage = "finalizing"
            job.progress_pct = 100
            job.result_relpath = result_relpath
            if playback_relpath is not None:
                job.playback_relpath = playback_relpath
            job.detected_language = detected_language
            job.language_probability = language_probability
            job.duration_seconds = duration_seconds
            job.media_type = media_type
            job.engine = engine
            job.metrics = metrics
            job.warnings = warnings
            job.lease_expires_at = None
            job.completed_at = now
            job.updated_at = now
            session.commit()

    def fail_job(
        self,
        job_id: str,
        error_code: str,
        error_message: str,
        warnings: list[dict[str, Any]] | None = None,
    ) -> None:
        now = datetime.now(timezone.utc)
        with self.Session() as session:
            job = session.get(Job, job_id)
            if job is None:
                return
            job.status = "failed"
            job.is_paused = False
            job.error_code = error_code
            job.error_message = error_message
            if warnings is not None:
                job.warnings = warnings
            job.lease_expires_at = None
            job.completed_at = now
            job.updated_at = now
            session.commit()

    def mark_cancelled(self, job_id: str) -> None:
        now = datetime.now(timezone.utc)
        with self.Session() as session:
            job = session.get(Job, job_id)
            if job is None:
                return
            job.status = "cancelled"
            job.is_paused = False
            job.cancel_requested = True
            job.lease_expires_at = None
            job.completed_at = now
            job.updated_at = now
            session.commit()

    def end_translation(self, job_id: str, warning: dict[str, Any] | None) -> None:
        """A finished transcript whose translation did not end: completed again, as it was.

        ``warning`` says why (none when it was cancelled).
        """
        now = datetime.now(timezone.utc)
        with self.Session() as session:
            job = session.get(Job, job_id)
            if job is None:
                return
            restore_after_translation(job, warning, now)
            session.commit()

    def stop_requested(self, job_id: str) -> StopRequest | None:
        with self.Session() as session:
            job = session.get(Job, job_id)
            if job is None:
                return None
            if job.cancel_requested or job.status == "cancelling":
                return "cancel"
            return "pause" if job.is_paused else None

    def requeue_paused(self, job_id: str, worker_id: str) -> None:
        """Put back in the queue a job stopped by a pause; the stopped run is not an attempt.

        is_paused is left as it is: if somebody resumed the job meanwhile, it simply runs again.
        """
        now = datetime.now(timezone.utc)
        with self.Session() as session:
            done = session.execute(
                update(Job)
                .where(Job.id == job_id, Job.status == "running", Job.worker_id == worker_id)
                .values(
                    **_BACK_IN_QUEUE,
                    attempts=case((Job.attempts > 0, Job.attempts - 1), else_=0),
                    updated_at=now,
                )
                .execution_options(synchronize_session=False)
            )
            session.commit()
            job = None if done.rowcount else session.get(Job, job_id)
        if job is not None and job.status == "cancelling":
            self.mark_cancelled(job_id)  # cancelled while it was being stopped

    def active_leases(self) -> dict[str, datetime]:
        """Until when each job being processed is reserved. Its worker keeps moving it forward."""
        with self.Session() as session:
            rows = session.execute(
                select(Job.id, Job.lease_expires_at).where(
                    Job.status.in_(["running", "cancelling"]),
                    Job.lease_expires_at.is_not(None),
                )
            ).all()
        return {job_id: d if d.tzinfo else d.replace(tzinfo=timezone.utc) for job_id, d in rows}

    def reap_expired_leases(self, storage: StorageService) -> int:
        now = datetime.now(timezone.utc)
        reaped = 0
        with self.Session() as session:
            stmt = select(Job).where(
                Job.status.in_(["running", "cancelling"]),
                Job.lease_expires_at.is_not(None),
            )
            if self.engine.dialect.name == "postgresql":
                stmt = stmt.with_for_update(skip_locked=True)

            candidates = list(session.scalars(stmt).all())
            for job in candidates:
                lease = job.lease_expires_at
                if lease is None:
                    continue
                if lease.tzinfo is None:
                    lease = lease.replace(tzinfo=timezone.utc)
                if lease > now:
                    continue

                reaped += 1
                storage.cleanup_work_dir(job.id)
                input_exists = storage.relpath_exists(job.input_relpath)

                if (job.options or {}).get(TRANSLATE_EXISTING) and (
                    job.status == "cancelling" or job.attempts >= self.max_attempts
                ):
                    # Translating a finished transcript: it goes back to completed, as it was
                    restore_after_translation(
                        job,
                        None
                        if job.status == "cancelling"
                        else {"code": "TRANSLATION_FAILED", "message": "The worker stopped while translating."},
                        now,
                    )
                elif (job.options or {}).get(TRANSLATE_EXISTING):
                    for field, value in _BACK_IN_QUEUE.items():
                        setattr(job, field, value)
                elif job.status == "cancelling":
                    job.status = "cancelled"
                    job.is_paused = False
                    job.lease_expires_at = None
                    job.completed_at = now
                elif job.is_paused and (input_exists or not job.input_relpath):
                    # It was being stopped by a pause, which is what its owner wanted
                    for field, value in _BACK_IN_QUEUE.items():
                        setattr(job, field, value)
                    job.attempts = max(0, job.attempts - 1)
                elif job.attempts < self.max_attempts and input_exists:
                    job.status = "queued"
                    job.stage = None
                    job.progress_pct = 0
                    job.worker_id = None
                    job.lease_expires_at = None
                    warnings = list(job.warnings or [])
                    warnings.append(
                        {
                            "code": "RETRIED_AFTER_INTERRUPTION",
                            "message": "Job re-queued automatically after worker interruption.",
                        }
                    )
                    job.warnings = warnings
                else:
                    job.status = "failed"
                    job.is_paused = False
                    job.error_code = "WORKER_INTERRUPTED"
                    job.error_message = "Worker lease expired and max attempts reached."
                    job.lease_expires_at = None
                    job.completed_at = now
                job.updated_at = now
            if reaped:
                session.commit()
        return reaped

    def queue_length(self) -> int:
        with self.Session() as session:
            return int(
                session.scalar(
                    select(func.count(Job.id)).where(Job.status == "queued", Job.is_paused.is_(False))
                )
                or 0
            )

    def ready_length(self) -> int:
        """The jobs that ``claim_next`` would hand out right now."""
        with self.Session() as session:
            if is_queue_paused(session):
                return 0
            return int(
                session.scalar(
                    select(func.count(Job.id)).where(
                        Job.status == "queued", Job.is_paused.is_(False), text(NOT_WAITING_SQL)
                    )
                )
                or 0
            )

    def queue_position(self, job_id: str) -> int | None:
        with self.Session() as session:
            job = session.get(Job, job_id)
            if job is None or job.status != "queued" or job.is_paused:
                return None
            ahead = session.scalar(
                select(func.count(Job.id)).where(
                    Job.status == "queued",
                    Job.is_paused.is_(False),
                    Job.created_at < job.created_at,
                )
            )
            return int(ahead or 0) + 1
