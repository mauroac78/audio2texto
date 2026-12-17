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


def _alembic_config(url: str):
    from pathlib import Path

    from alembic.config import Config

    backend_root = Path(__file__).resolve().parents[2]
    cfg = Config()  # no ini file: env.py would reconfigure logging for the whole test run
    cfg.set_main_option("script_location", str(backend_root / "alembic"))
    cfg.set_main_option("sqlalchemy.url", url)
    return cfg


def _seed_first_release_database(url: str):
    """A database as the first release created it, with one key and one job."""
    from alembic import command

    command.upgrade(_alembic_config(url), "0001_initial")
    engine = create_db_engine(url)
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO api_keys (id, label, key_hash, key_prefix, is_active, created_at) "
            "VALUES ('key-old', 'vieja', 'hash', 'a2t_abcd', 1, '2026-12-01 10:00:00')"
        )
        conn.exec_driver_sql(
            "INSERT INTO jobs (id, status, progress_pct, cancel_requested, attempts, owner_key_id, upload_source, "
            "original_filename, file_size_bytes, options, warnings, reuse_mode, created_at, updated_at) "
            "VALUES ('job-old', 'completed', 100, 0, 1, 'key-old', 'direct', 'vieja.wav', 100, '{}', '[]', 'auto', "
            "'2026-12-01 10:00:00', '2026-12-01 10:00:00')"
        )
    return engine


def _assert_matches_models_and_kept_rows(engine) -> None:
    from app.db.base import Base
    from app.db.models import AppSetting

    inspector = inspect(engine)
    for table in Base.metadata.sorted_tables:
        existing = {c["name"] for c in inspector.get_columns(table.name)}
        missing = {c.name for c in table.columns} - existing
        assert not missing, f"{table.name} lacks {missing}"
    with create_session_factory(engine)() as session:
        job = session.get(Job, "job-old")
        assert job.original_filename == "vieja.wav"
        assert job.is_paused is False
        assert job.owner_key_id == "key-old"
        # Nobody becomes an administrator by upgrading
        assert session.get(ApiKey, "key-old").role == "user"
        assert session.query(AppSetting).count() == 0


def test_init_db_brings_a_first_release_database_up_to_the_models(tmp_path):
    engine = _seed_first_release_database(f"sqlite:///{(tmp_path / 'v1.db').as_posix()}")
    init_db(engine)
    init_db(engine)  # idempotent on restart
    _assert_matches_models_and_kept_rows(engine)
    engine.dispose()


def test_alembic_brings_a_first_release_database_up_to_the_models(tmp_path):
    from alembic import command

    url = f"sqlite:///{(tmp_path / 'v1.db').as_posix()}"
    engine = _seed_first_release_database(url)
    command.upgrade(_alembic_config(url), "head")
    _assert_matches_models_and_kept_rows(engine)
    engine.dispose()
