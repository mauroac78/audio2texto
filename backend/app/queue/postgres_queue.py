from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import text

from app.queue.base import ClaimedJob
from app.queue.sql_base import NOT_WAITING_SQL, BaseSQLJobQueue, build_claimed_job


class PostgresJobQueue(BaseSQLJobQueue):
    """PostgreSQL-backed JobQueue using FOR UPDATE SKIP LOCKED for multi-worker concurrency (§3.4)."""

    def claim_next(self, worker_id: str) -> ClaimedJob | None:
        now = datetime.now(timezone.utc)
        lease_until = now + timedelta(seconds=self.lease_duration_seconds)

        with self.engine.begin() as conn:
            row = conn.execute(
                text(
                    f"""
                    WITH next_job AS (
                        SELECT id
                        FROM jobs
                        WHERE status = 'queued' AND {NOT_WAITING_SQL}
                          AND NOT is_paused
                          AND NOT EXISTS (
                              SELECT 1 FROM app_settings WHERE key = 'queue_paused' AND value = 'true'
                          )
                        ORDER BY created_at ASC
                        FOR UPDATE SKIP LOCKED
                        LIMIT 1
                    )
                    UPDATE jobs
                    SET status = 'running',
                        worker_id = :worker_id,
                        depends_on_job_id = NULL,
                        lease_expires_at = :lease_until,
                        attempts = attempts + 1,
                        started_at = COALESCE(started_at, :now_ts),
                        updated_at = :now_ts
                    FROM next_job
                    WHERE jobs.id = next_job.id
                    RETURNING jobs.id, jobs.attempts, jobs.input_relpath, jobs.options, jobs.warnings
                    """
                ),
                {
                    "worker_id": worker_id,
                    "lease_until": lease_until,
                    "now_ts": now,
                },
            ).fetchone()

        if row is None:
            return None
        return build_claimed_job(row)
