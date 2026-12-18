"""Uploads sent in blocks over several WebSockets, arriving in any order."""

from __future__ import annotations

import hashlib
import os
import random

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.core.config import Settings
from app.core.security import create_api_key
from app.db.models import Job, UploadSession
from app.main import create_app
from app.services import upload_blocks
from app.services.upload_blocks import ReceivedRanges

KEY = "a2t_parallel_key_1234567890123456789012345"
BLOCK = 4096
DATA = os.urandom(BLOCK * 20 + 123)


@pytest.fixture()
def settings(tmp_path):
    return Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key=KEY,
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base",
        upload_chunk_size_bytes=BLOCK * 2,
        upload_channels=4,
        scope_jobs_by_key=True,
    )


@pytest.fixture()
def client(settings):
    with TestClient(create_app(settings), headers={"X-API-Key": KEY}) as c:
        yield c


def start(client) -> str:
    r = client.post(
        "/api/v1/uploads",
        json={"filename": "a.wav", "total_size": len(DATA), "options": {"model_size": "tiny"}},
    )
    assert r.status_code == 201, r.text
    return r.json()["upload_id"]


def connect(client, upload_id, key=KEY):
    """Open a connection and say hello; returns it with the server's first answer."""
    cm = client.websocket_connect(f"/api/v1/uploads/{upload_id}/blocks")
    ws = cm.__enter__()
    ws.send_json({"api_key": key})
    return cm, ws, ws.receive_json()


def send(ws, offset, data=None):
    ws.send_bytes(offset.to_bytes(8, "big") + (DATA[offset : offset + BLOCK] if data is None else data))
    return ws.receive_json()


def received(client, upload_id) -> int:
    return client.get(f"/api/v1/uploads/{upload_id}").json()["received_bytes"]


def test_ranges_join_and_report_what_is_missing():
    r = ReceivedRanges(10)
    r.add(30, 40)
    r.add(50, 60)
    assert (r.prefix, r.missing(70)) == (10, [(10, 30), (40, 50), (60, 70)])
    r.add(40, 50)
    assert r.ahead == [(30, 60)]
    r.add(5, 30)
    assert (r.prefix, r.ahead, r.missing(70), r.missing(60)) == (60, [], [(60, 70)], [])


def test_ranges_match_a_plain_set_of_bytes():
    rnd = random.Random(7)
    for _ in range(200):
        total, have, r = 60, set(), ReceivedRanges()
        for _ in range(rnd.randint(1, 12)):
            s = rnd.randrange(total)
            e = rnd.randint(s + 1, total)
            r.add(s, e)
            have |= set(range(s, e))
        missing = {b for s, e in r.missing(total) for b in range(s, e)}
        assert missing == set(range(total)) - have


def test_blocks_in_any_order_over_several_connections_make_the_same_file(client):
    upload_id = start(client)
    conns = [connect(client, upload_id) for _ in range(4)]
    assert all(h["missing"] == [[0, len(DATA)]] for _, _, h in conns)
    assert len({h["state_id"] for _, _, h in conns}) == 1

    offsets = list(range(0, len(DATA), BLOCK))
    random.Random(3).shuffle(offsets)
    for i, offset in enumerate(offsets):
        assert send(conns[i % 4][1], offset) == {"ack": offset}
    assert send(conns[0][1], 0) == {"ack": 0}  # sent twice after a cut: no harm
    for cm, _, _ in conns:
        cm.__exit__(None, None, None)

    done = client.post(f"/api/v1/uploads/{upload_id}/complete")
    assert done.status_code == 202, done.text
    with client.app.state.session_factory() as s:
        assert s.get(Job, done.json()["id"]).input_sha256 == hashlib.sha256(DATA).hexdigest()


def test_a_pause_keeps_what_arrived_and_the_next_connection_is_told_what_is_missing(client):
    upload_id = start(client)
    cm, ws, hello = connect(client, upload_id)
    send(ws, 0)
    send(ws, BLOCK * 3)
    cm.__exit__(None, None, None)
    assert received(client, upload_id) == BLOCK  # only without gaps

    cm, ws, again = connect(client, upload_id)
    assert again["state_id"] == hello["state_id"]
    assert again["missing"] == [[BLOCK, BLOCK * 3], [BLOCK * 4, len(DATA)]]
    cm.__exit__(None, None, None)


def test_after_a_restart_the_blocks_that_were_ahead_are_asked_for_again(client, settings):
    upload_id = start(client)
    cm, ws, hello = connect(client, upload_id)
    send(ws, 0)
    send(ws, BLOCK * 3)
    cm.__exit__(None, None, None)

    upload_blocks.discard(upload_id)  # the process restarted; its disk is still there
    cm, _, again = connect(client, upload_id)
    assert again["state_id"] != hello["state_id"]
    assert again["missing"] == [[BLOCK, len(DATA)]]
    cm.__exit__(None, None, None)

    upload_blocks.discard(upload_id)  # on Modal the disk goes away too
    next((settings.resolved_data_dir / "uploads").glob(f"{upload_id}*")).unlink()
    cm, _, again = connect(client, upload_id)
    assert again["missing"] == [[0, len(DATA)]]
    cm.__exit__(None, None, None)


def test_going_on_one_chunk_after_another_closes_the_parallel_connections(client):
    upload_id = start(client)
    cm, ws, _ = connect(client, upload_id)
    send(ws, 0)
    send(ws, BLOCK * 5)

    def patch(offset):
        return client.patch(
            f"/api/v1/uploads/{upload_id}",
            headers={"Content-Type": "application/offset+octet-stream", "X-Chunk-Offset": str(offset)},
            content=DATA[offset : offset + BLOCK * 2],
        )

    offset = patch(BLOCK).json()["next_offset"]
    assert offset == BLOCK * 3
    late = send(ws, BLOCK * 7, b"x" * BLOCK)
    assert (late["error"]["code"], late["status"]) == ("UPLOAD_BUSY", 409)
    cm.__exit__(None, None, None)
    while offset < len(DATA):
        offset = patch(offset).json()["next_offset"]
    done = client.post(f"/api/v1/uploads/{upload_id}/complete")
    with client.app.state.session_factory() as s:
        assert s.get(Job, done.json()["id"]).input_sha256 == hashlib.sha256(DATA).hexdigest()


def test_completing_with_a_gap_is_refused(client):
    upload_id = start(client)
    cm, ws, _ = connect(client, upload_id)
    for offset in range(0, len(DATA), BLOCK):
        if offset != BLOCK * 2:
            send(ws, offset)
    cm.__exit__(None, None, None)
    done = client.post(f"/api/v1/uploads/{upload_id}/complete")
    assert (done.status_code, done.json()["error"]["code"]) == (400, "UPLOAD_SIZE_MISMATCH")


def test_progress_reaches_the_database_while_it_uploads(client, monkeypatch):
    monkeypatch.setattr("app.services.uploads._SAVE_EVERY_SECONDS", 0)
    upload_id = start(client)
    cm, ws, _ = connect(client, upload_id)
    send(ws, 0)
    with client.app.state.session_factory() as s:
        assert s.get(UploadSession, upload_id).received_bytes == BLOCK
    cm.__exit__(None, None, None)


def test_who_may_not_send_blocks(client):
    upload_id = start(client)
    with client.app.state.session_factory() as s:
        _, other = create_api_key(s, label="otra", role="user")
        s.commit()
    for key, code, status in (("a2t_mal", "UNAUTHORIZED", 401), (None, "UNAUTHORIZED", 401), (other, "NOT_FOUND", 404)):
        cm, ws, answer = connect(client, upload_id, key)
        assert (answer["error"]["code"], answer["status"]) == (code, status)
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()
        cm.__exit__(None, None, None)


@pytest.mark.parametrize(
    "offset,data",
    [(len(DATA), b"x"), (0, b""), (0, b"x" * 1_048_577), (2**63, b"x")],
    ids=["past-the-end", "empty", "too-large", "absurd-offset"],
)
def test_blocks_out_of_bounds_are_refused(client, offset, data):
    upload_id = start(client)
    cm, ws, _ = connect(client, upload_id)
    assert send(ws, offset, data)["error"]["code"] == "VALIDATION_ERROR"
    cm.__exit__(None, None, None)


def test_bad_messages_and_a_cancelled_upload_are_refused(client):
    upload_id = start(client)
    with client.websocket_connect(f"/api/v1/uploads/{upload_id}/blocks") as ws:
        ws.send_text("hola")
        assert ws.receive_json()["error"]["code"] == "VALIDATION_ERROR"
    cm, ws, _ = connect(client, upload_id)
    assert client.delete(f"/api/v1/uploads/{upload_id}").status_code == 204
    assert send(ws, 0)["error"]["code"] == "UPLOAD_BUSY"
    cm.__exit__(None, None, None)
    cm, _, answer = connect(client, upload_id)
    assert answer["error"]["code"] == "CONFLICT"
    cm.__exit__(None, None, None)


def test_a_local_server_does_not_offer_it(settings):
    local = settings.model_copy(update={"upload_channels": 0})
    with TestClient(create_app(local), headers={"X-API-Key": KEY}) as c:
        assert c.get("/api/v1/system/status").json()["upload_channels"] == 0
        with pytest.raises(WebSocketDisconnect):
            with c.websocket_connect(f"/api/v1/uploads/{start(c)}/blocks"):
                pass
