from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import Engine, delete, select

from app.core.config import Settings
from app.db.models import IdempotencyKey, Job, TERMINAL_JOB_STATUSES, UploadSession
from app.db.session import create_session_factory
from app.services.storage import StorageService
from app.services.transcript_search import index_missing_texts


class RetentionService:
    """Periodic maintenance: expired uploads, failed job input cleanup, idempotency & old jobs (§3.5)."""

    def __init__(self, settings: Settings, engine: Engine, storage: StorageService) -> None:
        self.settings = settings
        self.engine = engine
        self.storage = storage
        self.Session = create_session_factory(engine)

    def run_maintenance(self, now: datetime | None = None) -> dict[str, int]:
        current = now or datetime.now(timezone.utc)
        expired_uploads = 0
        purged_failed_media = 0
        purged_idempotency = 0
        purged_old_jobs = 0

        with self.Session() as session:
            # 1. Expired upload sessions
            sessions = list(
                session.scalars(
                    select(UploadSession).where(UploadSession.status == "uploading")
                ).all()
            )
            for up in sessions:
                exp = up.expires_at
                if exp.tzinfo is None:
                    exp = exp.replace(tzinfo=timezone.utc)
                if exp < current:
                    try:
                        self.storage.from_relpath(up.temp_relpath).unlink(missing_ok=True)
                    except ValueError:
                        pass
                    up.status = "expired"
                    up.hash_state = None
                    up.updated_at = current
                    expired_uploads += 1

            # 2. Failed/cancelled original media older than FAILED_MEDIA_RETENTION_HOURS
            failed_cutoff = current - timedelta(hours=self.settings.failed_media_retention_hours)
            failed_jobs = list(
                session.scalars(
                    select(Job).where(
                        Job.status.in_(["failed", "cancelled"]),
                        Job.input_relpath.is_not(None),
                    )
                ).all()
            )
            for job in failed_jobs:
                ref_ts = job.completed_at or job.created_at
                if ref_ts.tzinfo is None:
                    ref_ts = ref_ts.replace(tzinfo=timezone.utc)
                if ref_ts < failed_cutoff:
                    self.storage.cleanup_input_dir(job.id)
                    job.input_relpath = None
                    job.updated_at = current
                    purged_failed_media += 1

            # 3. Idempotency keys older than 24 hours
            idem_cutoff = current - timedelta(hours=24)
            res = session.execute(
                delete(IdempotencyKey).where(IdempotencyKey.created_at < idem_cutoff)
            )
            purged_idempotency = int(res.rowcount or 0)

            # 4. Optional terminal job retention days
            if self.settings.job_retention_days is not None:
                job_cutoff = current - timedelta(days=self.settings.job_retention_days)
                old_jobs = list(
                    session.scalars(
                        select(Job).where(Job.status.in_(TERMINAL_JOB_STATUSES))
                    ).all()
                )
                for job in old_jobs:
                    ref_ts = job.completed_at or job.created_at
                    if ref_ts.tzinfo is None:
                        ref_ts = ref_ts.replace(tzinfo=timezone.utc)
                    if ref_ts < job_cutoff:
                        self.storage.delete_job_dir(job.id)
                        session.delete(job)
                        purged_old_jobs += 1

            session.commit()

            # 5. Transcripts from before the search existed
            indexed_texts = index_missing_texts(session, self.storage)

        return {
            "expired_uploads": expired_uploads,
            "purged_failed_media": purged_failed_media,
            "purged_idempotency": purged_idempotency,
            "purged_old_jobs": purged_old_jobs,
            "indexed_texts": indexed_texts,
        }
