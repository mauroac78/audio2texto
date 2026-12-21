"""Translating a finished transcript later, from its saved text, without the audio."""

from __future__ import annotations

import json
import shutil
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db.models import Job, JobLayer
from app.db.session import create_session_factory
from app.main import create_app
from app.worker.supervisor import WorkerSupervisor
from tests.integration.test_diarization_and_translation import _make_wav_bytes

KEY = "a2t_translate_later_key_12345678901234567"


def _settings(tmp_path, translator: str = "fake") -> Settings:
    return Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key=KEY,
        embedded_worker=False,
        asr_backend="fake",
        diarization_backend="fake",
        translator_backend=translator,
        default_whisper_model="tiny",
        allowed_models="tiny",
    )


def _finished_job(client: TestClient, app, settings: Settings, tmp_path, translate_to: str | None = None) -> str:
    options = {"model_size": "tiny", "language": "es", "enable_diarization": True, "num_speakers": 2}
    if translate_to:
        options["translate_to"] = translate_to
    resp = client.post(
        "/api/v1/jobs",
        files={"file": ("reunion.wav", _make_wav_bytes(tmp_path, duration=3), "audio/wav")},
        data={"options": json.dumps(options)},
    )
    assert resp.status_code == 202, resp.text
    job_id = resp.json()["id"]
    assert WorkerSupervisor(settings=settings, engine=app.state.engine).process_one() is True
    assert client.get(f"/api/v1/jobs/{job_id}").json()["status"] == "completed"
    return job_id


def _run(app, settings: Settings) -> None:
    assert WorkerSupervisor(settings=settings, engine=app.state.engine).process_one() is True


def test_translates_the_corrected_text_with_its_speakers_and_no_audio(tmp_path):
    settings = _settings(tmp_path)
    app = create_app(settings)
    with TestClient(app, headers={"X-API-Key": KEY}) as client:
        job_id = _finished_job(client, app, settings, tmp_path)
        before = client.get(f"/api/v1/jobs/{job_id}/result").json()
        assert before["translated_to"] is None
        playback = client.get(f"/api/v1/jobs/{job_id}").json()["has_playback"]

        first = before["segments"][0]
        fixed = client.patch(f"/api/v1/jobs/{job_id}/segments/{first['id']}", json={"text": "Texto corregido a mano"})
        assert fixed.status_code == 200, fixed.text
        named = client.patch(f"/api/v1/jobs/{job_id}/speakers", json={"speaker_names": {"SPEAKER_00": "Ana"}})
        assert named.status_code == 200, named.text
        revision = client.get(f"/api/v1/jobs/{job_id}/result").json()["revision"]

        # Not needed: the original file is gone, as it is on Modal
        shutil.rmtree(settings.resolved_data_dir / "jobs" / job_id / "input", ignore_errors=True)

        resp = client.post(f"/api/v1/jobs/{job_id}/translate", json={"translate_to": "en"})
        assert resp.status_code == 202, resp.text
        assert resp.json()["status"] == "queued"
        assert resp.json()["translating_to"] == "en"
        assert client.get(f"/api/v1/jobs/{job_id}/result").status_code == 409  # being translated

        _run(app, settings)

        job = client.get(f"/api/v1/jobs/{job_id}").json()
        assert job["status"] == "completed"
        assert job["translate_to"] == "en"
        assert job["translator"] == "fake"
        assert job["translating_to"] is None
        assert job["has_playback"] == playback
        assert "_translate_existing" not in job["options"]
        assert "translating" in job["metrics"]["stage_seconds"]
        assert "transcribing" in job["metrics"]["stage_seconds"]

        res = client.get(f"/api/v1/jobs/{job_id}/result").json()
        assert res["translated_to"] == "en"
        assert res["revision"] == revision + 1
        assert res["speaker_names"] == {"SPEAKER_00": "Ana"}
        assert res["segments"][0]["text"] == "Texto corregido a mano"
        assert res["segments"][0]["translated_text"] == "[en] Texto corregido a mano"
        # Undoing the correction brings back the new translation, not none
        assert res["segments"][0]["original"]["translated_text"] == "[en] Texto corregido a mano"
        assert all(s["translated_text"] for s in res["segments"])
        assert [s["start"] for s in res["segments"]] == [s["start"] for s in before["segments"]]

        tr = client.get(f"/api/v1/jobs/{job_id}/export?format=txt&variant=translated")
        assert tr.status_code == 200 and "[en] Texto corregido a mano" in tr.text


def test_replaces_an_earlier_translation_and_forgets_it_for_reuse(tmp_path):
    settings = _settings(tmp_path)
    app = create_app(settings)
    with TestClient(app, headers={"X-API-Key": KEY}) as client:
        job_id = _finished_job(client, app, settings, tmp_path, translate_to="en")
        with create_session_factory(app.state.engine)() as s:
            assert s.get(JobLayer, (job_id, "translation")) is not None

        assert client.post(f"/api/v1/jobs/{job_id}/translate", json={"translate_to": "fr"}).status_code == 202
        with create_session_factory(app.state.engine)() as s:
            assert s.get(JobLayer, (job_id, "translation")) is None
        _run(app, settings)

        res = client.get(f"/api/v1/jobs/{job_id}/result").json()
        assert res["translated_to"] == "fr"
        assert all(s["translated_text"].startswith("[fr] ") for s in res["segments"])
        assert client.get(f"/api/v1/jobs/{job_id}").json()["translate_to"] == "fr"


def test_refuses_what_cannot_be_translated(tmp_path):
    settings = _settings(tmp_path)
    app = create_app(settings)
    with TestClient(app, headers={"X-API-Key": KEY}) as client:
        job_id = _finished_job(client, app, settings, tmp_path)
        cases = [
            ({"translate_to": "es"}, 400, "TRANSLATION_SKIPPED_SAME_LANGUAGE"),
            ({"translate_to": "zz"}, 400, "TRANSLATION_PAIR_UNSUPPORTED"),
            ({"translate_to": "en", "translator": "nada"}, 400, "TRANSLATOR_UNAVAILABLE"),
        ]
        for body, status, code in cases:
            resp = client.post(f"/api/v1/jobs/{job_id}/translate", json=body)
            assert resp.status_code == status, (body, resp.text)
            assert resp.json()["error"]["code"] == code
        assert client.get(f"/api/v1/jobs/{job_id}").json()["status"] == "completed"

        assert client.post(f"/api/v1/jobs/{job_id}/translate", json={"translate_to": "en"}).status_code == 202
        again = client.post(f"/api/v1/jobs/{job_id}/translate", json={"translate_to": "en"})
        assert again.status_code == 409
        assert again.json()["error"]["code"] == "JOB_NOT_TRANSLATABLE"
        assert client.post("/api/v1/jobs/nada/translate", json={"translate_to": "en"}).status_code == 404


def test_a_failed_translation_leaves_the_transcript_as_it_was(tmp_path):
    settings = _settings(tmp_path, translator="fake_fail")
    app = create_app(settings)
    with TestClient(app, headers={"X-API-Key": KEY}) as client:
        job_id = _finished_job(client, app, settings, tmp_path)
        before = client.get(f"/api/v1/jobs/{job_id}/result").json()

        assert client.post(f"/api/v1/jobs/{job_id}/translate", json={"translate_to": "en"}).status_code == 202
        _run(app, settings)

        job = client.get(f"/api/v1/jobs/{job_id}").json()
        assert job["status"] == "completed"
        assert job["error"] is None
        assert job["translate_to"] is None
        assert job["translating_to"] is None
        assert [w["code"] for w in job["warnings"] if w["code"].startswith("TRANSLATION_")] == ["TRANSLATION_FAILED"]
        after = client.get(f"/api/v1/jobs/{job_id}/result").json()
        assert after["translated_to"] is None
        assert after["segments"] == before["segments"]


def test_cancelling_puts_it_back_as_completed(tmp_path):
    settings = _settings(tmp_path)
    app = create_app(settings)
    with TestClient(app, headers={"X-API-Key": KEY}) as client:
        job_id = _finished_job(client, app, settings, tmp_path)

        # Still waiting: at once
        assert client.post(f"/api/v1/jobs/{job_id}/translate", json={"translate_to": "en"}).status_code == 202
        resp = client.post(f"/api/v1/jobs/{job_id}/cancel")
        assert resp.status_code == 200, resp.text
        assert resp.json()["status"] == "completed"
        assert resp.json()["translating_to"] is None

        # Already running: the worker stops it
        assert client.post(f"/api/v1/jobs/{job_id}/translate", json={"translate_to": "en"}).status_code == 202
        sup = WorkerSupervisor(settings=settings, engine=app.state.engine)
        claimed = sup.queue.claim_next(sup.worker_id)
        assert claimed is not None and claimed.job_id == job_id
        assert client.post(f"/api/v1/jobs/{job_id}/cancel").json()["status"] == "cancelling"
        sup._execute_claimed_job(claimed)

        job = client.get(f"/api/v1/jobs/{job_id}").json()
        assert job["status"] == "completed"
        assert job["translate_to"] is None
        assert not any(w["code"].startswith("TRANSLATION_") for w in job["warnings"])
        assert client.get(f"/api/v1/jobs/{job_id}/result").json()["translated_to"] is None


def test_a_lost_worker_retries_and_then_gives_the_transcript_back(tmp_path):
    settings = _settings(tmp_path)
    app = create_app(settings)
    with TestClient(app, headers={"X-API-Key": KEY}) as client:
        job_id = _finished_job(client, app, settings, tmp_path)
        shutil.rmtree(settings.resolved_data_dir / "jobs" / job_id / "input", ignore_errors=True)
        assert client.post(f"/api/v1/jobs/{job_id}/translate", json={"translate_to": "en"}).status_code == 202

        sup = WorkerSupervisor(settings=settings, engine=app.state.engine)
        past = datetime.now(timezone.utc) - timedelta(seconds=5)
        for expected in ("queued", "completed"):
            assert sup.queue.claim_next(sup.worker_id) is not None
            with create_session_factory(app.state.engine)() as s:
                s.get(Job, job_id).lease_expires_at = past
                s.commit()
            assert sup.queue.reap_expired_leases(sup.storage) == 1
            assert client.get(f"/api/v1/jobs/{job_id}").json()["status"] == expected

        job = client.get(f"/api/v1/jobs/{job_id}").json()
        assert job["translating_to"] is None
        assert [w["code"] for w in job["warnings"] if w["code"].startswith("TRANSLATION_")] == ["TRANSLATION_FAILED"]
        assert client.get(f"/api/v1/jobs/{job_id}/result").status_code == 200
