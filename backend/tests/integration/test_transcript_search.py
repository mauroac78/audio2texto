"""Searching what was said in every transcript, not only file names."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.core.config import Settings
from app.core.security import create_api_key
from app.db.models import JobText
from app.main import create_app
from app.pipeline.result_store import read_result_json, write_result_json
from app.pipeline.types import Segment
from app.services.retention import RetentionService
from app.services.transcript_search import _snippet, fold, save_search_text, search_terms
from app.worker.supervisor import WorkerSupervisor
from tests.integration.test_diarization_and_translation import _make_wav_bytes

ADMIN = "a2t_search_key_12345678901234567890123456"


@pytest.fixture
def client(tmp_path):
    settings = Settings(
        data_dir=tmp_path / "data", bootstrap_api_key=ADMIN, embedded_worker=False, scope_jobs_by_key=True,
        asr_backend="fake", default_whisper_model="tiny", allowed_models="tiny",
    )
    with TestClient(create_app(settings), headers={"X-API-Key": ADMIN}) as c:
        c.wav = _make_wav_bytes(tmp_path)
        yield c


def _job(client, name: str, lines: list[str], headers: dict | None = None) -> str:
    job = client.post(
        "/api/v1/jobs", headers=headers, files={"file": (name, client.wav + name.encode(), "audio/wav")}
    ).json()
    app = client.app
    assert WorkerSupervisor(settings=app.state.settings, engine=app.state.engine).process_one()
    path = app.state.storage.job_result_path(job["id"])
    result = read_result_json(path)
    result.segments = [
        Segment(id=i, source_segment_id=i, start=i * 10.0, end=i * 10.0 + 5, text=text)
        for i, text in enumerate(lines)
    ]
    write_result_json(path, result)
    with app.state.session_factory() as s:
        save_search_text(s, job["id"], result)
        s.commit()
    return job["id"]


def _search(client, q: str, **kwargs) -> dict[str, dict]:
    body = client.get("/api/v1/jobs", params={"q": q}, **kwargs).json()
    assert body["total"] == len(body["items"])
    return {j["original_filename"]: j for j in body["items"]}


def test_finds_what_was_said_without_accents_or_capitals_and_says_when(client):
    _job(client, "uno.wav", ["Buen día.", "Vimos la Reunión del presupuesto.", "El presupuesto cierra en junio."])
    _job(client, "dos.wav", ["Nada que ver."])
    found = _search(client, "PRESUPUESTO")
    assert list(found) == ["uno.wav"]
    assert [(m["segment_id"], m["start"]) for m in found["uno.wav"]["matches"]] == [(1, 10.0), (2, 20.0)]
    assert found["uno.wav"]["match_count"] == 2
    # Both words: the fragment that has the two goes alone
    found = _search(client, "reunion presupuesto")
    assert [m["text"] for m in found["uno.wav"]["matches"]] == ["Vimos la Reunión del presupuesto."]
    # Words said apart still find the recording; a missing one does not
    assert list(_search(client, "junio reunion")) == ["uno.wav"]
    assert _search(client, "presupuesto jirafa") == {}


def test_file_names_still_match_and_signs_are_not_wildcards(client):
    _job(client, "acta_100%.wav", ["Hola."])
    _job(client, "acta-1000.wav", ["Hola."])
    assert set(_search(client, "acta")) == {"acta_100%.wav", "acta-1000.wav"}
    assert list(_search(client, "100%")) == ["acta_100%.wav"]
    assert _search(client, "acta")["acta-1000.wav"]["matches"] == []


def test_nobody_finds_what_somebody_else_said(client):
    with client.app.state.session_factory() as s:
        _, ana = create_api_key(s, label="ana")
    _job(client, "mio.wav", ["El secreto."])
    _job(client, "ana.wav", ["Otro secreto."], headers={"X-API-Key": ana})
    assert list(_search(client, "secreto", headers={"X-API-Key": ana})) == ["ana.wav"]
    everyone = _search(client, "secreto")
    assert {name: j["is_mine"] for name, j in everyone.items()} == {"mio.wav": True, "ana.wav": False}


def test_a_new_transcript_is_found_and_a_correction_changes_what_is_found(client):
    job = client.post("/api/v1/jobs", files={"file": ("n.wav", client.wav, "audio/wav")}).json()
    app = client.app
    assert WorkerSupervisor(settings=app.state.settings, engine=app.state.engine).process_one()
    assert list(_search(client, "hola mundo")) == ["n.wav"]

    url = f"/api/v1/jobs/{job['id']}/segments/0"
    assert client.patch(url, json={"text": "Chau mundo"}).status_code == 200
    assert _search(client, "hola mundo") == {} and list(_search(client, "chau")) == ["n.wav"]
    assert client.patch(url, json={"discarded": True}).status_code == 200
    assert _search(client, "chau") == {}

    # The same file again takes the finished result, corrections included, and is found too
    assert client.patch(url, json={"discarded": False}).status_code == 200
    again = client.post("/api/v1/jobs", files={"file": ("copia.wav", client.wav, "audio/wav")})
    assert again.status_code == 201
    assert set(_search(client, "chau")) == {"n.wav", "copia.wav"}

    assert client.delete(f"/api/v1/jobs/{job['id']}").status_code == 204
    with app.state.session_factory() as s:
        assert job["id"] not in set(s.scalars(select(JobText.job_id)))


def test_maintenance_adds_the_transcripts_from_before_the_search(client):
    _job(client, "viejo.wav", ["Algo antiguo."])
    gone = _job(client, "roto.wav", ["Algo antiguo."])
    state = client.app.state
    with state.session_factory() as s:
        s.execute(delete(JobText))
        s.commit()
    state.storage.job_result_path(gone).unlink()
    assert _search(client, "antiguo") == {}
    maintenance = RetentionService(state.settings, state.engine, state.storage)
    assert maintenance.run_maintenance()["indexed_texts"] == 1
    assert list(_search(client, "antiguo")) == ["viejo.wav"]
    assert maintenance.run_maintenance()["indexed_texts"] == 0  # not the broken one over and over
    with state.session_factory() as s:
        assert len(list(s.scalars(select(JobText.job_id)))) == 2


def test_words_and_snippets():
    assert fold("ÁRBOL Ñandú") == "arbol nandu"
    assert search_terms("a Café cafe  y té") == ["cafe", "te"]
    long = "palabra " * 40 + "la Reunión clave " + "final " * 60
    snippet = _snippet(long, ["reunion"])
    assert snippet.startswith("…") and snippet.endswith("…") and "Reunión clave" in snippet and len(snippet) < 180
    assert _snippet("corto", ["corto"]) == "corto"
