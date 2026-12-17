import pytest
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError

from app.db.models import ApiKey, IdempotencyKey, Job, JobLayer, UploadSession
from app.db.session import create_db_engine, create_session_factory, init_db


def test_sqlite_engine_enforces_wal_and_pragmas_and_creates_all_tables(tmp_path):
    db_file = tmp_path / "test.db"
    engine = create_db_engine(f"sqlite:///{db_file.as_posix()}")
    init_db(engine)

    with engine.connect() as conn:
        assert conn.execute(text("PRAGMA journal_mode")).scalar().lower() == "wal"
        assert conn.execute(text("PRAGMA foreign_keys")).scalar() == 1
        assert conn.execute(text("PRAGMA busy_timeout")).scalar() == 5000

    tables = set(inspect(engine).get_table_names())
    assert {"jobs", "job_layers", "upload_sessions", "api_keys", "idempotency_keys"}.issubset(
        tables
    )
    engine.dispose()


def test_job_status_check_constraint_rejects_invalid_status(tmp_path):
    db_file = tmp_path / "test.db"
    engine = create_db_engine(f"sqlite:///{db_file.as_posix()}")
    init_db(engine)
    Session = create_session_factory(engine)

    with Session() as session:
        job = Job(
            id="job-1",
            status="bogus_status",
            original_filename="a.wav",
            file_size_bytes=100,
            upload_source="direct",
            options={},
            reuse_mode="auto",
        )
        session.add(job)
        with pytest.raises(IntegrityError):
            session.commit()
    engine.dispose()


def test_job_layer_cascades_on_job_delete(tmp_path):
    db_file = tmp_path / "test.db"
    engine = create_db_engine(f"sqlite:///{db_file.as_posix()}")
    init_db(engine)
    Session = create_session_factory(engine)

    with Session() as session:
        job = Job(
            id="job-cascade",
            status="completed",
            original_filename="clip.wav",
            file_size_bytes=512,
            upload_source="direct",
            options={},
            reuse_mode="auto",
        )
        session.add(job)
        session.flush()
        session.add(
            JobLayer(
                job_id="job-cascade",
                layer="asr",
                cache_key="abc123",
                cache_key_components={"model_size": "tiny"},
            )
        )
        session.commit()

        session.delete(job)
        session.commit()
        assert session.query(JobLayer).filter_by(job_id="job-cascade").count() == 0
    engine.dispose()


def test_init_db_adds_is_favorite_to_legacy_sqlite_jobs_table(tmp_path):
    engine = create_db_engine(f"sqlite:///{(tmp_path / 'legacy.db').as_posix()}")
    init_db(engine)
    with engine.begin() as conn:
        conn.exec_driver_sql("ALTER TABLE jobs DROP COLUMN is_favorite")
    init_db(engine)  # must re-add it
    init_db(engine)  # idempotent on restart
    cols = {c["name"]: c for c in inspect(engine).get_columns("jobs")}
    assert "is_favorite" in cols
    assert cols["is_favorite"]["nullable"] is False


def test_init_db_adds_edited_segments_to_legacy_sqlite_jobs_table_and_keeps_its_jobs(tmp_path):
    engine = create_db_engine(f"sqlite:///{(tmp_path / 'legacy.db').as_posix()}")
    init_db(engine)
    Session = create_session_factory(engine)
    with Session() as session:
        session.add(
            Job(
                id="job-old",
                status="completed",
                original_filename="vieja.wav",
                file_size_bytes=100,
                upload_source="direct",
                options={},
                reuse_mode="auto",
            )
        )
        session.commit()
    with engine.begin() as conn:
        conn.exec_driver_sql("ALTER TABLE jobs DROP COLUMN edited_segments")

    init_db(engine)  # must re-add it
    init_db(engine)  # idempotent on restart

    with Session() as session:
        job = session.get(Job, "job-old")
        assert job.original_filename == "vieja.wav"
        assert job.edited_segments == 0
    engine.dispose()


def test_jobs_is_favorite_default_compiles_for_postgresql():
    from sqlalchemy.dialects import postgresql
    from sqlalchemy.schema import CreateTable

    ddl = str(CreateTable(Job.__table__).compile(dialect=postgresql.dialect()))
    line = next(l for l in ddl.splitlines() if "is_favorite" in l)
    assert "DEFAULT false" in line


def test_init_db_leaves_the_postgresql_schema_to_alembic():
    """On PostgreSQL the schema belongs to Alembic. create_all() there created the tables without an
    alembic_version row, and the API's "alembic upgrade head" then failed on every start."""
    from sqlalchemy import create_engine

    # Nothing listens on port 1: any attempt to connect (create_all included) raises.
    engine = create_engine("postgresql+psycopg://u:p@127.0.0.1:1/nada", connect_args={"connect_timeout": 2})
    init_db(engine)
    engine.dispose()
