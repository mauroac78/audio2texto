from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import sessionmaker

from app.db.models import Job
from app.db.session import create_session_factory
from app.queue.base import ClaimedJob
from app.services.storage import StorageService


class SQLiteJobQueue:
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

    def claim_next(self, worker_id: str) -> ClaimedJob | None:
        now = datetime.now(timezone.utc)
        lease_until = now + timedelta(seconds=self.lease_duration_seconds)
        now_iso = now.isoformat()
        lease_iso = lease_until.isoformat()

        with self.engine.connect() as conn:
            conn.exec_driver_sql("BEGIN IMMEDIATE")
            try:
                row = conn.execute(
                    text(
                        """
                        UPDATE jobs
                        SET status = 'running',
                            worker_id = :worker_id,
                            lease_expires_at = :lease_until,
                            attempts = attempts + 1,
                            started_at = COALESCE(started_at, :now_iso),
                            updated_at = :now_iso
                        WHERE id = (
                            SELECT id FROM jobs
                            WHERE status = 'queued' AND depends_on_job_id IS NULL
                            ORDER BY created_at ASC
                            LIMIT 1
                        )
                        RETURNING id, attempts, input_relpath, options, warnings
                        """
                    ),
                    {
                        "worker_id": worker_id,
                        "lease_until": lease_iso,
                        "now_iso": now_iso,
                    },
                ).fetchone()
                conn.exec_driver_sql("COMMIT")
            except Exception:
                conn.exec_driver_sql("ROLLBACK")
                raise

        if row is None:
            return None

        raw_options = row[3]
        options = json.loads(raw_options) if isinstance(raw_options, str) else (raw_options or {})
        raw_warnings = row[4]
        warnings = (
            json.loads(raw_warnings) if isinstance(raw_warnings, str) else (raw_warnings or [])
        )
        return ClaimedJob(
            job_id=str(row[0]),
            attempts=int(row[1]),
            input_relpath=row[2],
            options=options,
            existing_warnings=list(warnings),
        )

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
    ) -> None:
        now = datetime.now(timezone.utc)
        with self.Session() as session:
            job = session.get(Job, job_id)
            if job is None:
                return
            job.status = "completed"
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
            job.cancel_requested = True
            job.lease_expires_at = None
            job.completed_at = now
            job.updated_at = now
            session.commit()

    def is_cancel_requested(self, job_id: str) -> bool:
        with self.Session() as session:
            job = session.get(Job, job_id)
            return bool(job and (job.cancel_requested or job.status == "cancelling"))

    def reap_expired_leases(self, storage: StorageService) -> int:
        now = datetime.now(timezone.utc)
        reaped = 0
        with self.Session() as session:
            candidates = list(
                session.scalars(
                    select(Job).where(
                        Job.status.in_(["running", "cancelling"]),
                        Job.lease_expires_at.is_not(None),
                    )
                ).all()
            )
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
                input_exists = False
                if job.input_relpath:
                    try:
                        input_exists = storage.from_relpath(job.input_relpath).exists()
                    except ValueError:
                        input_exists = False

                if job.status == "cancelling":
                    job.status = "cancelled"
                    job.lease_expires_at = None
                    job.completed_at = now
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
                session.scalar(select(func.count(Job.id)).where(Job.status == "queued")) or 0
            )

    def queue_position(self, job_id: str) -> int | None:
        with self.Session() as session:
            job = session.get(Job, job_id)
            if job is None or job.status != "queued":
                return None
            ahead = session.scalar(
                select(func.count(Job.id)).where(
                    Job.status == "queued", Job.created_at < job.created_at
                )
            )
            return int(ahead or 0) + 1
