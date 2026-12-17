from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.security import create_api_key
from app.main import create_app

ADMIN = {"X-API-Key": "a2t_admin_key_123456789012345678901234567"}


@pytest.fixture
def client(tmp_path):
    app = create_app(
        Settings(
            data_dir=tmp_path / "data",
            bootstrap_api_key=ADMIN["X-API-Key"],
            embedded_worker=False,
            asr_backend="fake",
            default_whisper_model="tiny",
            allowed_models="tiny",
            rate_limit_enabled=False,
        )
    )
    with TestClient(app) as c:
        yield c


def _keys(client) -> dict[str, dict]:
    return {k["label"]: k for k in client.get("/api/v1/admin/keys", headers=ADMIN).json()["items"]}


def test_every_admin_route_refuses_users_and_anonymous_calls(client):
    with client.app.state.session_factory() as s:
        _, user_key = create_api_key(s, label="ana")
    routes = [
        (method.upper(), path)
        for path, operations in client.app.openapi()["paths"].items()
        if path.startswith("/api/v1/admin")
        for method in operations
    ]
    assert len(routes) >= 6
    for method, template in routes:
        path = template.replace("{key_id}", "x")
        kwargs = {} if method == "GET" else {"json": {"label": "x", "role": "admin"}}
        r = client.request(method, path, headers={"X-API-Key": user_key}, **kwargs)
        assert (r.status_code, r.json()["error"]["code"]) == (403, "FORBIDDEN"), (method, path)
        assert client.request(method, path, **kwargs).status_code == 401, (method, path)
    assert set(_keys(client)) == {"bootstrap", "ana"}


def test_admin_creates_a_key_shown_once_and_revokes_it(client):
    r = client.post("/api/v1/admin/keys", headers=ADMIN, json={"label": "  Ana  "})
    assert r.status_code == 201
    raw = r.json()["api_key"]
    assert r.json()["key"]["label"] == "Ana" and r.json()["key"]["role"] == "user"
    assert client.post("/api/v1/auth/verify", headers={"X-API-Key": raw}).status_code == 200

    listing = client.get("/api/v1/admin/keys", headers=ADMIN)
    assert raw not in listing.text and "key_hash" not in listing.text
    ana = _keys(client)["Ana"]
    assert ana["is_active"] is True and ana["is_current"] is False and ana["last_used_at"]
    assert _keys(client)["bootstrap"]["is_current"] is True

    r = client.post(f"/api/v1/admin/keys/{ana['id']}/revoke", headers=ADMIN)
    assert r.status_code == 200 and r.json()["is_active"] is False
    assert client.post("/api/v1/auth/verify", headers={"X-API-Key": raw}).status_code == 401
    assert client.post("/api/v1/admin/keys/nope/revoke", headers=ADMIN).status_code == 404


@pytest.mark.parametrize("body", [{"label": "   "}, {"label": "a" * 121}, {"label": "a", "role": "root"}, {}])
def test_bad_key_requests_are_refused(client, body):
    assert client.post("/api/v1/admin/keys", headers=ADMIN, json=body).status_code == 422


def test_the_last_active_admin_can_be_neither_revoked_nor_demoted(client):
    me = _keys(client)["bootstrap"]["id"]
    second = client.post("/api/v1/admin/keys", headers=ADMIN, json={"label": "dos", "role": "admin"}).json()["key"]
    # A revoked administrator does not count
    assert client.post(f"/api/v1/admin/keys/{second['id']}/revoke", headers=ADMIN).status_code == 200
    for r in (
        client.post(f"/api/v1/admin/keys/{me}/revoke", headers=ADMIN),
        client.patch(f"/api/v1/admin/keys/{me}", headers=ADMIN, json={"role": "user"}),
    ):
        assert (r.status_code, r.json()["error"]["code"]) == (409, "LAST_ADMIN")

    ana = client.post("/api/v1/admin/keys", headers=ADMIN, json={"label": "Ana"}).json()["key"]
    assert client.patch(f"/api/v1/admin/keys/{ana['id']}", headers=ADMIN, json={"role": "admin"}).json()["role"] == "admin"
    assert client.patch(f"/api/v1/admin/keys/{me}", headers=ADMIN, json={"role": "user"}).status_code == 200
    assert client.get("/api/v1/admin/keys", headers=ADMIN).status_code == 403


def test_pausing_the_queue_is_seen_by_everyone(client):
    with client.app.state.session_factory() as s:
        _, user_key = create_api_key(s, label="ana")
    user = {"X-API-Key": user_key}

    def seen():
        return (
            client.get("/api/v1/jobs", headers=user).json()["queue_paused"],
            client.get("/api/v1/system/status", headers=user).json()["queue_paused"],
        )

    assert seen() == (False, False)
    for _ in range(2):  # repeating it is harmless
        r = client.post("/api/v1/admin/queue/pause", headers=ADMIN)
        assert r.status_code == 200 and r.json() == {"queue_paused": True}
    assert seen() == (True, True)
    assert client.post("/api/v1/admin/queue/resume", headers=ADMIN).json() == {"queue_paused": False}
    assert seen() == (False, False)


def test_a_new_key_replaces_the_lost_one_and_keeps_the_person(client):
    created = client.post("/api/v1/admin/keys", headers=ADMIN, json={"label": "Ana"}).json()
    key_id, old = created["key"]["id"], created["api_key"]
    r = client.post(f"/api/v1/admin/keys/{key_id}/regenerate", headers=ADMIN)
    assert r.status_code == 200
    new = r.json()["api_key"]
    assert new != old and new.startswith(r.json()["key"]["key_prefix"])
    # Same id, so the jobs stay with the person
    assert (r.json()["key"]["id"], r.json()["key"]["label"], r.json()["key"]["role"]) == (key_id, "Ana", "user")
    assert client.post("/api/v1/auth/verify", headers={"X-API-Key": old}).status_code == 401
    assert client.post("/api/v1/auth/verify", headers={"X-API-Key": new}).status_code == 200

    assert client.post("/api/v1/admin/keys/nope/regenerate", headers=ADMIN).status_code == 404
    client.post(f"/api/v1/admin/keys/{key_id}/revoke", headers=ADMIN)
    r = client.post(f"/api/v1/admin/keys/{key_id}/regenerate", headers=ADMIN)  # revoking is final
    assert (r.status_code, r.json()["error"]["code"]) == (409, "KEY_REVOKED")


def test_renaming_a_key_leaves_its_role_alone(client):
    key_id = _keys(client)["bootstrap"]["id"]
    r = client.patch(f"/api/v1/admin/keys/{key_id}", headers=ADMIN, json={"label": "  Jefa "})
    assert r.status_code == 200 and (r.json()["label"], r.json()["role"]) == ("Jefa", "admin")
    for body in ({}, {"label": "  "}, {"label": None}, {"role": None}):
        assert client.patch(f"/api/v1/admin/keys/{key_id}", headers=ADMIN, json=body).status_code == 422
    assert client.patch("/api/v1/admin/keys/nope", headers=ADMIN, json={"label": "x"}).status_code == 404
