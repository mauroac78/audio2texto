from __future__ import annotations

from pathlib import Path

from sqlalchemy import Engine, create_engine, event, inspect
from sqlalchemy.orm import Session, sessionmaker

from app.db.base import Base
import app.db.models  # noqa: F401 - register ORM metadata


def _apply_sqlite_pragmas(dbapi_connection, _connection_record) -> None:
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("PRAGMA journal_mode=WAL;")
        cursor.execute("PRAGMA busy_timeout=5000;")
        cursor.execute("PRAGMA foreign_keys=ON;")
        cursor.execute("PRAGMA synchronous=NORMAL;")
    finally:
        cursor.close()


def create_db_engine(database_url: str) -> Engine:
    is_sqlite = database_url.startswith("sqlite")
    connect_args: dict = {}
    if is_sqlite:
        connect_args["check_same_thread"] = False
        if database_url.startswith("sqlite:///"):
            raw_path = database_url[len("sqlite:///") :]
            if raw_path and raw_path != ":memory:":
                Path(raw_path).parent.mkdir(parents=True, exist_ok=True)

    if database_url.startswith("postgresql+psycopg") and "-pooler." in database_url:
        # Neon's pooler (PgBouncer, transaction mode) hands each transaction to any connection:
        # server-side prepared statements would not be found there
        connect_args["prepare_threshold"] = None

    engine = create_engine(
        database_url,
        connect_args=connect_args,
        future=True,
        pool_pre_ping=True,
    )
    if is_sqlite:
        event.listen(engine, "connect", _apply_sqlite_pragmas)
    return engine


def create_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def init_db(engine: Engine) -> None:
    if engine.dialect.name == "postgresql":
        # The schema belongs to Alembic: the API runs "alembic upgrade head" before it starts.
        # create_all() here would create the tables without an alembic_version row, and the next
        # migration would then fail with "relation already exists" on every start.
        return
    Base.metadata.create_all(bind=engine)
    _add_missing_sqlite_columns(engine)


# (table, column, SQL type): every column added to an existing table after the first release
_SQLITE_ADDED_COLUMNS = (
    ("jobs", "is_favorite", "BOOLEAN NOT NULL DEFAULT 0"),
    ("jobs", "edited_segments", "INTEGER NOT NULL DEFAULT 0"),
    ("jobs", "summary_brief", "TEXT"),
    ("jobs", "is_paused", "BOOLEAN NOT NULL DEFAULT 0"),
    ("api_keys", "role", "VARCHAR(16) NOT NULL DEFAULT 'user'"),
)


def _add_missing_sqlite_columns(engine: Engine) -> None:
    """create_all() never alters existing tables: add columns introduced after a DB was created.

    PostgreSQL deployments use Alembic migrations instead.
    """
    if engine.dialect.name != "sqlite":
        return
    inspector = inspect(engine)
    existing = {
        table: {c["name"] for c in inspector.get_columns(table)}
        for table in {t for t, _, _ in _SQLITE_ADDED_COLUMNS}
    }
    for table, column, sql_type in _SQLITE_ADDED_COLUMNS:
        if column not in existing[table]:
            with engine.begin() as conn:
                conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {column} {sql_type}")
