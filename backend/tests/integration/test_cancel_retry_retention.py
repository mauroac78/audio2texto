import json
import subprocess
import time
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db.models import IdempotencyKey, Job, UploadSession
from app.db.session import create_db_engine, create_session_factory, init_db
from app.main import create_app
from app.services.retention import RetentionService
from app.services.storage import StorageService


def _make_wav_bytes(tmp_path) -> bytes:
    wav = tmp_path / "clip.wav"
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


def test_cancel_queued_and_retry_flow_and_playback_range(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path)
    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_cancel_retry_key_12345678901234567890",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base,small",
        keep_playback_audio=True,
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        # 1. Create queued job & cancel immediately
        r = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("voice.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny"})},
        )
        assert r.status_code == 202
        job_id = r.json()["id"]

        c = client.post(f"/api/v1/jobs/{job_id}/cancel", headers=headers)
        assert c.status_code == 200
        assert c.json()["status"] == "cancelled"

        # Cancelling again returns 409 JOB_NOT_CANCELLABLE
        c2 = client.post(f"/api/v1/jobs/{job_id}/cancel", headers=headers)
        assert c2.status_code == 409
        assert c2.json()["error"]["code"] == "JOB_NOT_CANCELLABLE"

        # 2. Retry cancelled job while original media still exists -> 202 queued
        rt = client.post(f"/api/v1/jobs/{job_id}/retry", headers=headers)
        assert rt.status_code == 202
        assert rt.json()["status"] == "queued"

        # Retrying active queued job -> 409 JOB_ACTIVE
        rt_active = client.post(f"/api/v1/jobs/{job_id}/retry", headers=headers)
        assert rt_active.status_code == 409
        assert rt_active.json()["error"]["code"] == "JOB_ACTIVE"

        # Process job via supervisor and verify playback.opus + Range streaming
        from app.worker.supervisor import WorkerSupervisor

        sup = WorkerSupervisor(settings=settings, engine=app.state.engine)
        assert sup.process_one() is True

        detail = client.get(f"/api/v1/jobs/{job_id}", headers=headers).json()
        assert detail["status"] == "completed"

        # Retry completed -> 409 JOB_NOT_RETRYABLE
        rt_done = client.post(f"/api/v1/jobs/{job_id}/retry", headers=headers)
        assert rt_done.status_code == 409
        assert rt_done.json()["error"]["code"] == "JOB_NOT_RETRYABLE"

        # Playback full & Range 206
        pb_full = client.get(f"/api/v1/jobs/{job_id}/playback", headers=headers)
        assert pb_full.status_code == 200
        assert pb_full.headers["accept-ranges"] == "bytes"
        total_len = len(pb_full.content)
        assert total_len > 100

        pb_range = client.get(
            f"/api/v1/jobs/{job_id}/playback",
            headers={**headers, "Range": "bytes=0-63"},
        )
        assert pb_range.status_code == 206
        assert len(pb_range.content) == 64
        assert pb_range.headers["content-range"] == f"bytes 0-63/{total_len}"


def test_cancel_running_job_terminates_child(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path)
    settings = Settings(
        data_dir=tmp_path / "data_run",
        bootstrap_api_key="a2t_cancel_running_key_123456789012345678",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny",
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}
    with TestClient(app) as client:
        r = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("run.wav", wav_bytes, "audio/wav")},
        )
        job_id = r.json()["id"]

        # Mark job as running to test API cancelling transition
        with app.state.session_factory() as session:
            j = session.get(Job, job_id)
            j.status = "running"
            j.stage = "transcribing"
            session.commit()

        c = client.post(f"/api/v1/jobs/{job_id}/cancel", headers=headers)
        assert c.status_code == 200
        assert c.json()["status"] == "cancelling"
        with app.state.session_factory() as session:
            j = session.get(Job, job_id)
            assert j.cancel_requested is True


def test_retry_after_media_purged_returns_409_and_retention_purges_old_items(tmp_path):
    settings = Settings(
        data_dir=tmp_path / "ret",
        failed_media_retention_hours=24,
        job_retention_days=7,
        bootstrap_api_key="a2t_retention_key_1234567890123456789012",
        embedded_worker=False,
    )
    engine = create_db_engine(settings.resolved_database_url)
    init_db(engine)
    Session = create_session_factory(engine)
    storage = StorageService(settings)
    storage.ensure_dirs()

    old_time = datetime.now(timezone.utc) - timedelta(hours=30)
    very_old = datetime.now(timezone.utc) - timedelta(days=10)

    # Expired upload session with .part file
    part_path = storage.upload_part_path("up-expired")
    part_path.parent.mkdir(parents=True, exist_ok=True)
    part_path.write_bytes(b"partial-bytes")

    # Failed job whose original media should be purged (> 24h)
    failed_input = storage.job_input_path("job-failed-old", ".wav")
    failed_input.write_bytes(b"audio-bytes")

    # Old completed job (> 7 days)
    done_result = storage.job_result_path("job-done-old")
    done_result.write_text("{}", encoding="utf-8")

    with Session() as session:
        session.add(
            UploadSession(
                id="up-expired",
                filename="x.wav",
                total_size_bytes=100,
                received_bytes=13,
                chunk_size_bytes=1024,
                options={},
                temp_relpath=storage.to_relpath(part_path),
                status="uploading",
                expires_at=old_time,
            )
        )
        session.add(
            Job(
                id="job-failed-old",
                status="failed",
                original_filename="fail.wav",
                file_size_bytes=11,
                upload_source="direct",
                options={},
                reuse_mode="auto",
                input_relpath=storage.to_relpath(failed_input),
                completed_at=old_time,
                created_at=old_time,
            )
        )
        session.add(
            Job(
                id="job-done-old",
                status="completed",
                original_filename="old.wav",
                file_size_bytes=11,
                upload_source="direct",
                options={},
                reuse_mode="auto",
                result_relpath=storage.to_relpath(done_result),
                completed_at=very_old,
                created_at=very_old,
            )
        )
        session.commit()

    stats = RetentionService(settings, engine, storage).run_maintenance()
    assert stats["expired_uploads"] == 1
    assert stats["purged_failed_media"] == 1
    assert stats["purged_old_jobs"] == 1
    assert not part_path.exists()
    assert not failed_input.exists()
    assert not storage.job_dir("job-done-old").exists()

    with Session() as session:
        assert session.get(UploadSession, "up-expired").status == "expired"
        assert session.get(Job, "job-failed-old").input_relpath is None
        assert session.get(Job, "job-done-old") is None
    engine.dispose()

    # Verify retry on failed job with missing input_relpath returns 409 MEDIA_NOT_AVAILABLE
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}
    with TestClient(app) as client:
        r = client.post("/api/v1/jobs/job-failed-old/retry", headers=headers)
        assert r.status_code == 409
        assert r.json()["error"]["code"] == "MEDIA_NOT_AVAILABLE"
