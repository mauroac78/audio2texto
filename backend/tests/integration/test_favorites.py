from __future__ import annotations

import subprocess
import uuid
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.security import create_api_key
from app.main import create_app


def _make_wav_bytes(tmp_path: Path, name: str, duration: int) -> bytes:
    wav = tmp_path / name
    proc = subprocess.run(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"sine=frequency=440:duration={duration}",
            str(wav),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    return wav.read_bytes()


def _settings(tmp_path: Path, **overrides) -> Settings:
    base = dict(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_favorites_key_1234567890123456789012",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny",
    )
    base.update(overrides)
    return Settings(**base)


def test_favorite_toggle_on_queued_job_and_filter(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}
    with TestClient(app) as client:
        ra = client.post(
            "/api/v1/jobs", headers=headers,
            files={"file": ("alpha.wav", _make_wav_bytes(tmp_path, "a.wav", 1), "audio/wav")},
        )
        rb = client.post(
            "/api/v1/jobs", headers=headers,
            files={"file": ("beta.wav", _make_wav_bytes(tmp_path, "b.wav", 2), "audio/wav")},
        )
        assert ra.status_code == 202 and rb.status_code == 202
        a, b = ra.json()["id"], rb.json()["id"]
        assert ra.json()["is_favorite"] is False
        assert rb.json()["is_favorite"] is False

        r = client.patch(f"/api/v1/jobs/{a}/favorite", headers=headers, json={"is_favorite": True})
        assert r.status_code == 200
        assert r.json()["is_favorite"] is True
        assert r.json()["status"] == "queued"

        favs = client.get("/api/v1/jobs?favorite=true", headers=headers).json()
        assert favs["total"] == 1
        assert favs["items"][0]["id"] == a
        assert client.get(f"/api/v1/jobs/{a}", headers=headers).json()["is_favorite"] is True
        assert client.get("/api/v1/jobs?favorite=true&q=beta", headers=headers).json()["total"] == 0
        assert client.get("/api/v1/jobs", headers=headers).json()["total"] == 2

        r = client.patch(f"/api/v1/jobs/{a}/favorite", headers=headers, json={"is_favorite": False})
        assert r.status_code == 200 and r.json()["is_favorite"] is False
        assert client.get("/api/v1/jobs?favorite=true", headers=headers).json()["total"] == 0
        assert b  # second job untouched


def test_favorite_unknown_job_404(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}
    with TestClient(app) as client:
        r = client.patch(
            f"/api/v1/jobs/{uuid.uuid4()}/favorite", headers=headers, json={"is_favorite": True}
        )
        assert r.status_code == 404


def test_favorite_respects_key_scope(tmp_path: Path) -> None:
    settings = _settings(tmp_path, scope_jobs_by_key=True)
    app = create_app(settings)
    with TestClient(app) as client:
        with app.state.session_factory() as s:
            _, raw_key2 = create_api_key(s, label="tenant-2")
        h1 = {"X-API-Key": settings.bootstrap_api_key}
        h2 = {"X-API-Key": raw_key2}
        r1 = client.post(
            "/api/v1/jobs", headers=h1,
            files={"file": ("mine.wav", _make_wav_bytes(tmp_path, "m.wav", 1), "audio/wav")},
        )
        assert r1.status_code == 202
        job_id = r1.json()["id"]
        r = client.patch(f"/api/v1/jobs/{job_id}/favorite", headers=h2, json={"is_favorite": True})
        assert r.status_code == 404
        assert client.get(f"/api/v1/jobs/{job_id}", headers=h1).json()["is_favorite"] is False
