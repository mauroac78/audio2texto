"""Who may touch whose job, checked on every registered route that receives a job or an upload."""
from __future__ import annotations

import uuid
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.security import create_api_key
from app.db.models import Job, UploadSession
from app.db.models import utcnow
from app.main import create_app

# Valid bodies, so that a request reaches the ownership check instead of stopping at validation.
# A new route that takes a body must be added here: without it the test sees 422, not 404, and fails.
BODIES = {
    ("PATCH", "/favorite"): {"is_favorite": True},
    ("PATCH", "/speakers"): {"speaker_names": {}},
    ("POST", "/speakers/merge"): {"from": "a", "into": "b"},
    ("POST", "/speakers/merge/undo"): {"from": "a"},
    ("POST", "/speakers"): {"name": "Ana"},
    ("POST", "/summary"): {},
    ("POST", "/translate"): {"translate_to": "en"},
    ("PATCH", "/segments/{segment_id}"): {"text": "hola"},
    ("POST", "/segments/{segment_id}/split"): {"from_word": 0, "to_word": 0, "speaker": "a"},
}


@pytest.fixture
def world(tmp_path):
    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_admin_key_123456789012345678901234567",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny",
        scope_jobs_by_key=True,
        rate_limit_enabled=False,
    )
    app = create_app(settings)
    with TestClient(app, raise_server_exceptions=False) as client:
        with app.state.session_factory() as s:
            ana, ana_key = create_api_key(s, label="ana")
            _, beto_key = create_api_key(s, label="beto")
            ana_id = ana.id
        yield SimpleNamespace(
            app=app,
            client=client,
            settings=settings,
            ana_id=ana_id,
            admin={"X-API-Key": settings.bootstrap_api_key},
            ana={"X-API-Key": ana_key},
            beto={"X-API-Key": beto_key},
        )


def _add_job(world, status: str = "queued", owner_id: str | None = "ana", name: str = "a.wav") -> str:
    job_id = str(uuid.uuid4())
    with world.app.state.session_factory() as s:
        s.add(
            Job(
                id=job_id,
                status=status,
                original_filename=name,
                file_size_bytes=10,
                upload_source="direct",
                options={},
                reuse_mode="auto",
                owner_key_id=world.ana_id if owner_id == "ana" else owner_id,
            )
        )
        s.commit()
    return job_id


def _routes(app, param: str):
    found = [
        (method.upper(), path)
        for path, operations in app.openapi()["paths"].items()
        if param in path
        for method in operations
    ]
    assert found
    return found


def _call(world, method: str, template: str, headers: dict, **ids):
    path = template.format(**{"segment_id": 1, "speaker_id": "a", "index": 1, **ids})
    suffix = template.split("}", 1)[1]
    kwargs = {"json": BODIES[(method, suffix)]} if (method, suffix) in BODIES else {}
    if template.startswith("/api/v1/uploads") and method == "PATCH":
        headers = {**headers, "X-Chunk-Offset": "0"}
        kwargs = {"content": b"x"}
    return world.client.request(method, path, headers=headers, **kwargs)


def _hidden(resp) -> bool:
    if resp.status_code != 404:
        return False
    message = resp.json()["error"]["message"]
    return message.startswith(("Job '", "Upload session '")) and message.endswith("not found.")


def test_every_job_route_is_closed_to_other_users_and_open_to_owner_and_admin(world):
    for method, path in _routes(world.app, "{job_id}"):
        # A fresh job for each call: some routes delete or cancel it
        assert _hidden(_call(world, method, path, world.beto, job_id=_add_job(world))), (method, path)
        assert not _hidden(_call(world, method, path, world.ana, job_id=_add_job(world))), (method, path)
        assert not _hidden(_call(world, method, path, world.admin, job_id=_add_job(world))), (method, path)


def test_uploads_in_progress_belong_only_to_whoever_started_them(world):
    for method, path in _routes(world.app, "{upload_id}"):
        for headers, expected in ((world.beto, True), (world.admin, True), (world.ana, False)):
            upload_id = str(uuid.uuid4())
            with world.app.state.session_factory() as s:
                s.add(
                    UploadSession(
                        id=upload_id,
                        owner_key_id=world.ana_id,
                        filename="a.wav",
                        total_size_bytes=10,
                        chunk_size_bytes=10,
                        temp_relpath=f"uploads/{upload_id}.part",
                        expires_at=utcnow().replace(year=2099),
                    )
                )
                s.commit()
            assert _hidden(_call(world, method, path, headers, upload_id=upload_id)) is expected, (method, path)


def test_lists_show_own_jobs_to_users_and_everything_with_owner_to_admins(world):
    mine = _add_job(world)
    orphan = _add_job(world, owner_id=None, name="sin-dueno.wav")

    def listed(headers, query=""):
        body = world.client.get(f"/api/v1/jobs{query}", headers=headers).json()
        assert body["total"] == len(body["items"])
        return {j["id"]: j["owner_label"] for j in body["items"]}

    # Owner names are for the administrator only
    assert listed(world.ana) == {mine: None}
    assert listed(world.beto) == {}
    assert listed(world.admin) == {mine: "ana", orphan: None}
    assert listed(world.admin, "?mine=true") == {}
    assert listed(world.admin, f"?owner_id={world.ana_id}") == {mine: "ana"}
    assert listed(world.admin, "?owner_id=nobody") == {}
    # Naming another person does not open their jobs
    assert listed(world.beto, f"?owner_id={world.ana_id}") == {}
    # Asking for everything does not widen what a user sees
    assert listed(world.beto, "?mine=false") == {}


def test_without_private_jobs_everyone_still_sees_everything(world):
    world.settings.scope_jobs_by_key = False
    job_id = _add_job(world)
    assert world.client.get(f"/api/v1/jobs/{job_id}", headers=world.beto).status_code == 200
    assert world.client.get("/api/v1/jobs", headers=world.beto).json()["total"] == 1
    assert world.client.get("/api/v1/jobs?mine=true", headers=world.beto).json()["total"] == 0


def test_system_status_tells_the_web_who_is_asking(world):
    def who(headers):
        body = world.client.get("/api/v1/system/status", headers=headers).json()
        return body["key_label"], body["role"]

    assert who(world.ana) == ("ana", "user")
    assert who(world.admin) == ("bootstrap", "admin")
