import json
import logging

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

from app.core.config import Settings
from app.core.errors import AppError, register_error_handlers
from app.core.logging import JsonFormatter


def test_settings_defaults_enforce_commercial_safe_policy(tmp_path):
    s = Settings(data_dir=tmp_path)
    assert s.allow_noncommercial_models is False
    assert s.max_direct_upload_bytes == 209_715_200
    assert s.max_upload_size_bytes == 5_368_709_120
    assert s.upload_chunk_size_bytes == 5_242_880
    assert s.min_free_disk_bytes == 2_147_483_648
    assert s.max_media_duration_seconds == 28_800
    assert s.job_max_attempts == 2
    assert s.embedded_worker is True
    assert s.resolved_database_url.startswith("sqlite:///")


def test_error_handlers_format_app_error_and_validation_error():
    app = FastAPI()
    register_error_handlers(app)

    class Body(BaseModel):
        count: int

    @app.get("/boom")
    def boom():
        raise AppError(
            "MODEL_NOT_ALLOWED",
            "Model rejected",
            status_code=400,
            details={"model": "xl"},
        )

    @app.post("/validate")
    def validate(body: Body):
        return body

    client = TestClient(app)

    r1 = client.get("/boom")
    assert r1.status_code == 400
    assert r1.json() == {
        "error": {
            "code": "MODEL_NOT_ALLOWED",
            "message": "Model rejected",
            "details": {"model": "xl"},
        }
    }

    r2 = client.post("/validate", json={"count": "not-an-int"})
    assert r2.status_code == 422
    payload = r2.json()
    assert payload["error"]["code"] == "VALIDATION_ERROR"
    assert isinstance(payload["error"]["details"]["fields"], list)
    assert len(payload["error"]["details"]["fields"]) == 1


def test_json_formatter_includes_structured_ids():
    fmt = JsonFormatter()
    record = logging.LogRecord(
        name="app.test",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg="job started",
        args=(),
        exc_info=None,
    )
    record.job_id = "job-123"
    record.worker_id = "worker-1"
    parsed = json.loads(fmt.format(record))
    assert parsed["message"] == "job started"
    assert parsed["job_id"] == "job-123"
    assert parsed["worker_id"] == "worker-1"


def test_a_plain_postgres_url_goes_through_psycopg():
    from app.core.config import Settings

    neon = "postgresql://owner:pw@ep-x-pooler.c-1.us-east-1.aws.neon.tech/neondb?sslmode=require"
    assert Settings(database_url=neon).database_url == neon.replace("postgresql://", "postgresql+psycopg://", 1)
    assert Settings(database_url="postgres://u:p@h/db").database_url == "postgresql+psycopg://u:p@h/db"
    kept = "postgresql+psycopg://u:p@db:5432/a2t"
    assert Settings(database_url=kept).database_url == kept
    assert Settings(database_url="sqlite:///x.db").database_url == "sqlite:///x.db"


def test_neon_pooler_connections_skip_prepared_statements(monkeypatch):
    import app.db.session as session_module

    seen = {}

    def fake_create_engine(url, connect_args, **kwargs):
        seen[url] = connect_args
        return object()

    monkeypatch.setattr(session_module, "create_engine", fake_create_engine)
    pooled = "postgresql+psycopg://u:p@ep-x-pooler.c-1.aws.neon.tech/db"
    direct = "postgresql+psycopg://u:p@ep-x.c-1.aws.neon.tech/db"
    session_module.create_db_engine(pooled)
    session_module.create_db_engine(direct)
    assert seen[pooled] == {"prepare_threshold": None}
    assert seen[direct] == {}
