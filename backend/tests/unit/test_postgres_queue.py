from __future__ import annotations

import json
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

import pytest
from alembic import command
from alembic.config import Config

from app.db.session import create_db_engine
from app.queue.base import ClaimedJob
from app.queue.factory import create_job_queue
from app.queue.postgres_queue import PostgresJobQueue
from app.queue.sqlite_queue import SQLiteJobQueue


class _FakeResult:
    def __init__(self, row):
        self._row = row

    def fetchone(self):
        return self._row


class _RecordingPGConnection:
    def __init__(self, row=None, exc: Exception | None = None):
        self.row = row
        self.exc = exc
        self.executed: list[tuple[str, dict]] = []

    def execute(self, stmt, params=None):
        sql = str(stmt)
        self.executed.append((sql, dict(params or {})))
        if self.exc is not None:
            raise self.exc
        return _FakeResult(self.row)


class _RecordingPGEngine:
    def __init__(self, row=None, exc: Exception | None = None):
        self.dialect = SimpleNamespace(name="postgresql")
        self.conn = _RecordingPGConnection(row=row, exc=exc)
        self.rolled_back = False
        self.committed = False

    def _sa_engine_stub(self):
        return None

    @contextmanager
    def begin(self):
        try:
            yield self.conn
            self.committed = True
        except Exception:
            self.rolled_back = True
            raise


def test_create_job_queue_selects_backend_by_dialect(tmp_path, monkeypatch):
    sqlite_eng = create_db_engine(f"sqlite:///{(tmp_path / 'q.db').as_posix()}")
    try:
        q_sqlite = create_job_queue(sqlite_eng, lease_duration_seconds=45, max_attempts=3)
        assert isinstance(q_sqlite, SQLiteJobQueue)
        assert q_sqlite.lease_duration_seconds == 45
        assert q_sqlite.max_attempts == 3
    finally:
        sqlite_eng.dispose()

    fake_pg = _RecordingPGEngine()
    monkeypatch.setattr("app.queue.sql_base.create_session_factory", lambda _eng: lambda: None)
    q_pg = create_job_queue(fake_pg, lease_duration_seconds=90, max_attempts=4)  # type: ignore[arg-type]
    assert isinstance(q_pg, PostgresJobQueue)
    assert q_pg.lease_duration_seconds == 90
    assert q_pg.max_attempts == 4


def test_postgres_claim_next_uses_skip_locked_and_parses_json_and_empty(monkeypatch):
    monkeypatch.setattr("app.queue.sql_base.create_session_factory", lambda _eng: lambda: None)

    # Native JSON dict/list returned by psycopg
    row = (
        "job-uuid-123",
        2,
        "jobs/job-uuid-123/input/original.wav",
        {"model_size": "small", "translate_to": "en"},
        [{"code": "LOW_LANGUAGE_CONFIDENCE", "message": "low"}],
    )
    eng = _RecordingPGEngine(row=row)
    q = PostgresJobQueue(eng)  # type: ignore[arg-type]
    claimed = q.claim_next("worker-pg-1")
    assert claimed == ClaimedJob(
        job_id="job-uuid-123",
        attempts=2,
        input_relpath="jobs/job-uuid-123/input/original.wav",
        options={"model_size": "small", "translate_to": "en"},
        existing_warnings=[{"code": "LOW_LANGUAGE_CONFIDENCE", "message": "low"}],
    )
    assert eng.committed is True
    assert len(eng.conn.executed) == 1
    sql_upper = " ".join(eng.conn.executed[0][0].upper().split())
    assert "FOR UPDATE SKIP LOCKED" in sql_upper
    assert (
        "WHERE STATUS = 'QUEUED' AND NOT EXISTS ( SELECT 1 FROM JOBS AS AWAITED"
        " WHERE AWAITED.ID = JOBS.DEPENDS_ON_JOB_ID"
        " AND AWAITED.STATUS IN ('QUEUED', 'RUNNING', 'CANCELLING') )"
    ) in sql_upper
    assert "AND NOT IS_PAUSED" in sql_upper
    assert "NOT EXISTS ( SELECT 1 FROM APP_SETTINGS WHERE KEY = 'QUEUE_PAUSED' AND VALUE = 'TRUE' )" in sql_upper
    assert "ORDER BY CREATED_AT ASC" in sql_upper
    assert "LIMIT 1" in sql_upper
    assert "RETURNING" in sql_upper
    assert eng.conn.executed[0][1]["worker_id"] == "worker-pg-1"

    # Empty queue -> None
    eng_empty = _RecordingPGEngine(row=None)
    q_empty = PostgresJobQueue(eng_empty)  # type: ignore[arg-type]
    assert q_empty.claim_next("worker-pg-1") is None
    assert eng_empty.committed is True

    # Failure rolls back cleanly
    eng_err = _RecordingPGEngine(exc=RuntimeError("db error"))
    q_err = PostgresJobQueue(eng_err)  # type: ignore[arg-type]
    with pytest.raises(RuntimeError, match="db error"):
        q_err.claim_next("worker-pg-1")
    assert eng_err.rolled_back is True


def test_alembic_compiles_initial_schema_for_postgresql(capsys, monkeypatch):
    backend_root = Path(__file__).resolve().parents[2]
    cfg = Config(str(backend_root / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_root / "alembic"))
    cfg.set_main_option("sqlalchemy.url", "postgresql+psycopg://a2t:secret@localhost:5432/audio2text")

    command.upgrade(cfg, "head", sql=True)
    ddl = capsys.readouterr().out

    for table in ("api_keys", "jobs", "job_layers", "upload_sessions", "idempotency_keys"):
        assert f"CREATE TABLE {table}" in ddl
    assert "WHERE status = 'running'" in ddl

    monkeypatch.setattr("app.queue.sql_base.create_session_factory", lambda _eng: lambda: None)
    q_str_eng = _RecordingPGEngine(
        row=(
            "job-uuid-456",
            1,
            None,
            json.dumps({"model_size": "tiny"}),
            json.dumps([]),
        )
    )
    q_str = PostgresJobQueue(q_str_eng)  # type: ignore[arg-type]
    claimed_str = q_str.claim_next("worker-pg-2")
    assert claimed_str is not None and claimed_str.options == {"model_size": "tiny"}
