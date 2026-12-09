from __future__ import annotations

from sqlalchemy import Engine

from app.queue.base import JobQueue
from app.queue.postgres_queue import PostgresJobQueue
from app.queue.sqlite_queue import SQLiteJobQueue


def create_job_queue(
    engine: Engine,
    lease_duration_seconds: int = 60,
    max_attempts: int = 2,
) -> JobQueue:
    """Instantiate the dialect-appropriate JobQueue (PostgreSQL SKIP LOCKED or SQLite WAL)."""
    if engine.dialect.name == "postgresql":
        return PostgresJobQueue(
            engine=engine,
            lease_duration_seconds=lease_duration_seconds,
            max_attempts=max_attempts,
        )
    return SQLiteJobQueue(
        engine=engine,
        lease_duration_seconds=lease_duration_seconds,
        max_attempts=max_attempts,
    )
