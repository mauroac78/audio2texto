from __future__ import annotations

import io
import json
import subprocess
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db.models import Job
from app.main import create_app
from app.worker.supervisor import WorkerSupervisor

ADMIN = "a2t_summary_key_123456789012345678901234"


class FakeService:
    """A small HTTP server that answers like DeepSeek."""

    def __init__(self) -> None:
        self.requests: list[dict] = []
        self.status = 200
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                outer.requests.append({"path": self.path, "auth": self.headers["Authorization"], "body": body})
                content = {"resumen": f"Resumen {len(outer.requests)}", "puntos": [{"punto": "Uno", "minuto": "0:00"}],
                           "respuesta": f"Respuesta {len(outer.requests)}", "descripcion": f"Descripción {len(outer.requests)}"}
                data = json.dumps({"choices": [{"message": {"content": json.dumps(content)}}]}).encode()
                self.send_response(outer.status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *_args: object) -> None:
                return None

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}"


@pytest.fixture()
def service():
    fake = FakeService()
    yield fake
    fake.server.shutdown()
    fake.server.server_close()


def _settings(tmp_path: Path, **kw) -> Settings:
    return Settings(
        _env_file=None,
        data_dir=tmp_path / "data",
        bootstrap_api_key=ADMIN,
        embedded_worker=False,
        asr_backend="fake",
        diarization_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base,small",
        **kw,
    )


def _finished_job(client: TestClient, app, settings: Settings, tmp_path: Path, headers: dict) -> str:
    wav = tmp_path / "sample.wav"
    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", str(wav)],
        check=True,
    )
    created = client.post(
        "/api/v1/jobs",
        headers=headers,
        files={"file": ("secreto.wav", wav.read_bytes(), "audio/wav")},
        data={"options": json.dumps({"model_size": "tiny", "enable_diarization": True})},
    )
    job_id = created.json()["id"]
    early = client.post(f"/api/v1/jobs/{job_id}/summary", headers=headers, json={})
    assert early.json()["error"]["code"] == "JOB_NOT_READY"
    assert WorkerSupervisor(settings=settings, engine=app.state.engine).process_one() is True
    return job_id


def test_summary_is_saved_goes_stale_and_is_written_again(tmp_path: Path, service: FakeService) -> None:
    settings = _settings(tmp_path, deepseek_api_key="sk-prueba", summary_base_url=service.url, scope_jobs_by_key=True)
    app = create_app(settings)
    headers = {"X-API-Key": ADMIN}
    with TestClient(app) as client:
        assert client.get("/api/v1/system/status", headers=headers).json()["summary_provider"] == "127.0.0.1"
        job_id = _finished_job(client, app, settings, tmp_path, headers)
        url = f"/api/v1/jobs/{job_id}/summary"

        assert client.get(url, headers=headers).json() == {"summary": None, "stale": False}
        assert service.requests == []  # opening it sends nothing

        def listed() -> str | None:
            items = client.get("/api/v1/jobs", headers=headers).json()["items"]
            return next(j["summary_brief"] for j in items if j["id"] == job_id)

        assert listed() is None
        first = client.post(url, headers=headers, json={})
        assert first.status_code == 200, first.text
        assert first.json()["summary"]["overview"] == "Resumen 1"
        assert first.json()["stale"] is False
        assert first.json()["summary"]["points"][0]["start"] is not None
        assert listed() == "Descripción 1"
        assert service.requests[0]["auth"] == "Bearer sk-prueba"
        assert "secreto.wav" not in json.dumps(service.requests[0]["body"])  # the file name stays here

        # Saved: neither opening it nor asking again is charged
        assert client.get(url, headers=headers).json() == first.json()
        assert client.post(url, headers=headers, json={}).json() == first.json()
        assert len(service.requests) == 1

        # The Word document starts with it, unless it is left out
        def word(**params: object) -> str:
            doc = client.get(f"/api/v1/jobs/{job_id}/export", headers=headers, params={"format": "docx", **params})
            assert doc.status_code == 200 and 'filename="secreto.docx"' in doc.headers["content-disposition"]
            with zipfile.ZipFile(io.BytesIO(doc.content)) as zf:
                return zf.read("word/document.xml").decode()

        assert "Resumen 1" in word() and "se corrigió después" not in word()
        assert "Resumen 1" not in word(include_summary=False)

        # A correction makes it stale, and asking again writes a new one
        seg = client.get(f"/api/v1/jobs/{job_id}/result", headers=headers).json()["segments"][0]
        client.patch(f"/api/v1/jobs/{job_id}/segments/{seg['id']}", headers=headers, json={"text": "Otra cosa"})
        assert client.get(url, headers=headers).json()["stale"] is True
        second = client.post(url, headers=headers, json={}).json()
        assert second["summary"]["overview"] == "Resumen 2" and second["stale"] is False
        assert "Otra cosa" in service.requests[1]["body"]["messages"][1]["content"]
        assert client.post(url, headers=headers, json={"force": True}).json()["summary"]["overview"] == "Resumen 3"

        assert listed() == "Descripción 3"

        # Asking for something else writes it again; the same request, or none given, is not charged
        asked = client.post(url, headers=headers, json={"request": "  Un correo  "}).json()["summary"]
        assert (asked["request"], asked["answer"], asked["overview"]) == ("Un correo", "Respuesta 4", "Resumen 4")
        for same in ({}, {"request": "Un correo"}):
            assert client.post(url, headers=headers, json=same).json()["summary"] == asked
        assert len(service.requests) == 4
        assert client.post(url, headers=headers, json={"request": "x" * 2001}).status_code == 422
        back = client.post(url, headers=headers, json={"request": ""}).json()["summary"]
        assert (back["request"], back["answer"]) == ("", None)

        # One written before the list showed it gets there when it is opened
        with app.state.session_factory() as s:
            s.get(Job, job_id).summary_brief = None
            s.commit()
        assert client.get(url, headers=headers).status_code == 200
        assert listed() == "Descripción 5"

        # A failure keeps the saved one, and is never a 401 (it would sign the person out)
        service.status = 401
        failed = client.post(url, headers=headers, json={"force": True})
        assert (failed.status_code, failed.json()["error"]["code"]) == (502, "SUMMARY_KEY_REJECTED")
        assert client.get(url, headers=headers).json()["summary"]["overview"] == "Resumen 5"

        # Another person cannot see it nor pay for it
        other = client.post("/api/v1/admin/keys", headers=headers, json={"label": "otra"}).json()
        theirs = {"X-API-Key": other["api_key"]}
        calls = len(service.requests)
        assert client.get(url, headers=theirs).status_code == 404
        assert client.post(url, headers=theirs, json={}).status_code == 404
        assert len(service.requests) == calls

        assert client.delete(f"/api/v1/jobs/{job_id}", headers=headers).status_code == 204
        assert not (settings.resolved_data_dir / "jobs" / job_id).exists()


def test_without_a_key_summaries_are_off(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    app = create_app(settings)
    headers = {"X-API-Key": ADMIN}
    with TestClient(app) as client:
        assert client.get("/api/v1/system/status", headers=headers).json()["summary_provider"] is None
        job_id = _finished_job(client, app, settings, tmp_path, headers)
        resp = client.post(f"/api/v1/jobs/{job_id}/summary", headers=headers, json={})
        assert (resp.status_code, resp.json()["error"]["code"]) == (409, "SUMMARY_NOT_CONFIGURED")
