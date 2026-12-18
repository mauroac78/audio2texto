import json
import subprocess
import sys
import time

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.version import app_version


def _make_wav_bytes(tmp_path) -> bytes:
    wav = tmp_path / "sample.wav"
    proc = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2",
            str(wav),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    return wav.read_bytes()


def _status_with_worker_info(tmp_path, *, embedded: bool, info: dict | None) -> dict:
    if info is not None:
        (tmp_path / "worker-info.json").write_text(json.dumps(info), encoding="utf-8")
    settings = Settings(
        data_dir=tmp_path,
        bootstrap_api_key="a2t_test_key_abcdefghijklmnopqrstuvwxyz1234",
        embedded_worker=embedded,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base,small",
    )
    with TestClient(create_app(settings)) as client:
        st = client.get("/api/v1/system/status", headers={"X-API-Key": settings.bootstrap_api_key})
        assert st.status_code == 200
        return st.json()


GPU_WORKER = {
    "device": "cuda",
    "compute_type": "float16",
    "asr_mode": "batched",
    "gpu_name": "NVIDIA GeForce RTX 5080 Laptop GPU",
    "started_at": "2026-12-11T22:14:49+00:00",
}


def test_system_status_reports_the_separate_worker_settings(tmp_path):
    """In Docker the API container has no DEVICE/COMPUTE_TYPE: it showed "cpu · int8" while the GPU
    worker transcribed with cuda/float16."""
    body = _status_with_worker_info(tmp_path, embedded=False, info=GPU_WORKER)
    assert body["device"] == "cuda"
    assert body["compute_type"] == "float16"
    assert body["asr_mode"] == "batched"
    assert body["gpu_name"] == "NVIDIA GeForce RTX 5080 Laptop GPU"
    assert body["worker_started_at"] == "2026-12-11T22:14:49+00:00"


def test_system_status_without_worker_info_uses_the_api_settings(tmp_path):
    body = _status_with_worker_info(tmp_path, embedded=False, info=None)
    assert body["device"] == "cpu"
    assert body["gpu_name"] is None


def test_system_status_with_embedded_worker_ignores_a_stale_file(tmp_path):
    """With the embedded worker the API process is the worker: its own settings are the real ones."""
    body = _status_with_worker_info(tmp_path, embedded=True, info=GPU_WORKER)
    assert body["device"] == "cpu"
    assert body["gpu_name"] is None


def test_api_health_auth_system_status_and_ml_isolation(tmp_path):
    settings = Settings(
        data_dir=tmp_path,
        bootstrap_api_key="a2t_test_key_abcdefghijklmnopqrstuvwxyz1234",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base,small",
    )
    app = create_app(settings)
    with TestClient(app) as client:
        # Health is public and minimal
        h = client.get("/api/v1/health")
        assert h.status_code == 200
        assert h.json() == {"status": "ok", "version": app_version(), "deployment": "local"}

        # Protected endpoints reject missing/bad key
        r_unauth = client.get("/api/v1/system/status")
        assert r_unauth.status_code == 401
        assert r_unauth.json()["error"]["code"] == "UNAUTHORIZED"

        headers = {"X-API-Key": settings.bootstrap_api_key}
        v = client.post("/api/v1/auth/verify", headers=headers)
        assert v.status_code == 200
        assert v.json()["valid"] is True

        st = client.get("/api/v1/system/status", headers=headers)
        assert st.status_code == 200
        body = st.json()
        assert body["device"] == "cpu"
        assert body["ffmpeg_version"] is not None
        assert "capabilities" in body
        assert "licenses" in body
        assert body["queue_length"] == 0

    # API process must never import ML libraries (§2)
    for forbidden in ("torch", "ctranslate2", "faster_whisper", "pyannote.audio", "whisperx"):
        assert forbidden not in sys.modules


def test_direct_upload_limits_validation_and_idempotency(tmp_path):
    settings = Settings(
        data_dir=tmp_path,
        bootstrap_api_key="a2t_test_key_limits_12345678901234567890",
        embedded_worker=False,
        max_direct_upload_bytes=1024,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base",
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}
    with TestClient(app) as client:
        # Exceeds direct upload limit -> 413 USE_CHUNKED_UPLOAD
        big = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("big.wav", b"x" * 2048, "audio/wav")},
        )
        assert big.status_code == 413
        assert big.json()["error"]["code"] == "USE_CHUNKED_UPLOAD"

        # Unsupported extension -> 400 UNSUPPORTED_EXTENSION
        bad_ext = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("doc.pdf", b"%PDF-1.4", "application/pdf")},
        )
        assert bad_ext.status_code == 400
        assert bad_ext.json()["error"]["code"] == "UNSUPPORTED_EXTENSION"

        # Disallowed model -> 400 MODEL_NOT_ALLOWED
        bad_model = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("ok.wav", b"1234", "audio/wav")},
            data={"options": json.dumps({"model_size": "large-v3"})},
        )
        assert bad_model.status_code == 400
        assert bad_model.json()["error"]["code"] == "MODEL_NOT_ALLOWED"

        # Diarization unavailable -> 400 DIARIZATION_UNAVAILABLE
        no_diar = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("ok.wav", b"1234", "audio/wav")},
            data={"options": json.dumps({"enable_diarization": True})},
        )
        assert no_diar.status_code == 400
        assert no_diar.json()["error"]["code"] == "DIARIZATION_UNAVAILABLE"

        # Idempotency-Key returns same job for same payload, 409 for different payload
        idem_headers = {**headers, "Idempotency-Key": "req-001"}
        r1 = client.post(
            "/api/v1/jobs",
            headers=idem_headers,
            files={"file": ("ok.wav", b"abcd1234", "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny"})},
        )
        assert r1.status_code == 202
        job_id = r1.json()["id"]

        r2 = client.post(
            "/api/v1/jobs",
            headers=idem_headers,
            files={"file": ("ok.wav", b"abcd1234", "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny"})},
        )
        assert r2.status_code == 202
        assert r2.json()["id"] == job_id

        r3 = client.post(
            "/api/v1/jobs",
            headers=idem_headers,
            files={"file": ("other.wav", b"zzzz", "audio/wav")},
            data={"options": json.dumps({"model_size": "base"})},
        )
        assert r3.status_code == 409
        assert r3.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"

        # Queued job cannot be read as result or deleted while active
        assert client.get(f"/api/v1/jobs/{job_id}/result", headers=headers).status_code == 409
        assert client.delete(f"/api/v1/jobs/{job_id}", headers=headers).status_code == 409


def test_end_to_end_job_execution_result_export_and_delete(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path)
    settings = Settings(
        data_dir=tmp_path,
        bootstrap_api_key="a2t_test_key_e2e_12345678901234567890123",
        embedded_worker=True,
        worker_poll_interval_seconds=0.1,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base,small",
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        create = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("meeting.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny"})},
        )
        assert create.status_code == 202
        job_id = create.json()["id"]

        # Poll until embedded supervisor + spawned child finishes
        detail = None
        deadline = time.monotonic() + 20.0
        while time.monotonic() < deadline:
            r = client.get(f"/api/v1/jobs/{job_id}", headers=headers)
            assert r.status_code == 200
            detail = r.json()
            if detail["status"] in {"completed", "failed"}:
                break
            time.sleep(0.2)

        assert detail is not None
        assert detail["status"] == "completed", detail
        assert detail["progress_pct"] == 100
        assert detail["detected_language"] == "es"
        assert detail["input_sha256"] is not None
        assert detail["metrics"]["rtf"] >= 0

        # List history
        listed = client.get("/api/v1/jobs?q=meeting", headers=headers)
        assert listed.status_code == 200
        assert listed.json()["total"] == 1
        item = listed.json()["items"][0]
        assert item["model_size"] == "tiny"
        assert item["detected_language"] == "es"
        assert item["enable_diarization"] is False
        assert item["device"] == "cpu"

        # Result with include_words=false vs true
        res_compact = client.get(f"/api/v1/jobs/{job_id}/result?include_words=false", headers=headers)
        assert res_compact.status_code == 200
        assert "words" not in res_compact.json()["segments"][0]

        res_full = client.get(f"/api/v1/jobs/{job_id}/result?include_words=true", headers=headers)
        assert res_full.status_code == 200
        assert len(res_full.json()["segments"][0]["words"]) >= 1

        # Export formats
        for fmt, expected_sub in (
            ("txt", "Audio2text"),
            ("srt", "-->"),
            ("vtt", "WEBVTT"),
            ("json", job_id),
        ):
            exp = client.get(f"/api/v1/jobs/{job_id}/export?format={fmt}", headers=headers)
            assert exp.status_code == 200
            assert expected_sub in exp.text
            assert "attachment" in exp.headers["content-disposition"]
            if fmt == "json":
                exported_json = json.loads(exp.text)
                assert exported_json["options"]["model_size"] == "tiny"
                assert exported_json["engine"]["device"] == "cpu"
                assert "rtf" in exported_json["metrics"]

        # Export translated when not translated -> 409
        no_tr = client.get(
            f"/api/v1/jobs/{job_id}/export?format=srt&variant=translated", headers=headers
        )
        assert no_tr.status_code == 409
        assert no_tr.json()["error"]["code"] == "TRANSLATION_NOT_AVAILABLE"

        # Delete terminal job -> 204
        deleted = client.delete(f"/api/v1/jobs/{job_id}", headers=headers)
        assert deleted.status_code == 204
        assert client.get(f"/api/v1/jobs/{job_id}", headers=headers).status_code == 404


def test_on_modal_health_and_status_say_where_audios_are_processed(tmp_path):
    key = "a2t_modal_notice_key_12345678901234567890123"
    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key=key,
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny",
        deployment="modal",
    )
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/v1/health").json()["deployment"] == "modal"
        status = client.get("/api/v1/system/status", headers={"X-API-Key": key}).json()
        assert status["deployment"] == "modal"
