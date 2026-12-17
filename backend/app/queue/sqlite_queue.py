from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import text

from app.queue.base import ClaimedJob
from app.queue.sql_base import NOT_WAITING_SQL, BaseSQLJobQueue, build_claimed_job


class SQLiteJobQueue(BaseSQLJobQueue):
    """SQLite WAL-backed JobQueue using BEGIN IMMEDIATE for atomic single-row claiming."""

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
                        f"""
                        UPDATE jobs
                        SET status = 'running',
                            worker_id = :worker_id,
                            depends_on_job_id = NULL,
                            lease_expires_at = :lease_until,
                            attempts = attempts + 1,
                            started_at = COALESCE(started_at, :now_iso),
                            updated_at = :now_iso
                        WHERE id = (
                            SELECT id FROM jobs
                            WHERE status = 'queued' AND {NOT_WAITING_SQL}
                              AND NOT is_paused
                              AND NOT EXISTS (
                                  SELECT 1 FROM app_settings WHERE key = 'queue_paused' AND value = 'true'
                              )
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
        return build_claimed_job(row)
