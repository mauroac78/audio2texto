import hashlib
import subprocess
import threading
import time
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db.models import UploadSession
from app.main import create_app
from app.services.hashing import compute_quick_hash_v1
from app.worker.supervisor import WorkerSupervisor


def _make_wav_bytes(tmp_path) -> bytes:
    wav = tmp_path / "chunk_test.wav"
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
            "sine=frequency=520:duration=2",
            str(wav),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    return wav.read_bytes()


def test_chunked_upload_resumption_idempotency_checksum_and_completion(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path)
    total_size = len(wav_bytes)
    sha = hashlib.sha256(wav_bytes).hexdigest()

    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_chunk_key_12345678901234567890123456",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base",
        upload_chunk_size_bytes=8192,
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        # Initiate session
        create = client.post(
            "/api/v1/uploads",
            headers=headers,
            json={
                "filename": "long_audio.wav",
                "total_size": total_size,
                "sha256": sha,
                "options": {"model_size": "tiny"},
            },
        )
        assert create.status_code == 201, create.text
        up = create.json()
        upload_id = up["upload_id"]
        assert up["chunk_size"] == 8192
        assert up["max_chunk_size"] == 16384

        # Chunk 0 with bad checksum -> 400 CHUNK_CHECKSUM_MISMATCH
        c0 = wav_bytes[:8192]
        bad_hash = client.patch(
            f"/api/v1/uploads/{upload_id}",
            headers={
                **headers,
                "Content-Type": "application/offset+octet-stream",
                "X-Chunk-Offset": "0",
                "X-Chunk-SHA256": "0" * 64,
            },
            content=c0,
        )
        assert bad_hash.status_code == 400
        assert bad_hash.json()["error"]["code"] == "CHUNK_CHECKSUM_MISMATCH"

        # Upload chunk 0 cleanly
        c0_sha = hashlib.sha256(c0).hexdigest()
        r0 = client.patch(
            f"/api/v1/uploads/{upload_id}",
            headers={
                **headers,
                "Content-Type": "application/offset+octet-stream",
                "X-Chunk-Offset": "0",
                "X-Chunk-SHA256": c0_sha,
            },
            content=c0,
        )
        assert r0.status_code == 200
        assert r0.json() == {"received_bytes": 8192, "next_offset": 8192}

        # Out-of-order offset -> 409 OFFSET_MISMATCH with expected_offset
        oob = client.patch(
            f"/api/v1/uploads/{upload_id}",
            headers={
                **headers,
                "Content-Type": "application/offset+octet-stream",
                "X-Chunk-Offset": "16384",
            },
            content=wav_bytes[16384:24576],
        )
        assert oob.status_code == 409
        assert oob.json()["error"]["code"] == "OFFSET_MISMATCH"
        assert oob.json()["error"]["details"]["expected_offset"] == 8192

        # Duplicate chunk 0 retry -> 200 idempotent no-op
        dup0 = client.patch(
            f"/api/v1/uploads/{upload_id}",
            headers={
                **headers,
                "Content-Type": "application/offset+octet-stream",
                "X-Chunk-Offset": "0",
            },
            content=c0,
        )
        assert dup0.status_code == 200
        assert dup0.json()["received_bytes"] == 8192

        # Query GET /uploads/{id} to resume from offset 8192
        status_resp = client.get(f"/api/v1/uploads/{upload_id}", headers=headers)
        assert status_resp.status_code == 200
        offset = status_resp.json()["received_bytes"]
        assert offset == 8192

        # Incomplete complete() -> 400 UPLOAD_SIZE_MISMATCH
        inc = client.post(f"/api/v1/uploads/{upload_id}/complete", headers=headers)
        assert inc.status_code == 400
        assert inc.json()["error"]["code"] == "UPLOAD_SIZE_MISMATCH"

        # Upload remaining chunks
        while offset < total_size:
            piece = wav_bytes[offset : offset + 8192]
            pr = client.patch(
                f"/api/v1/uploads/{upload_id}",
                headers={
                    **headers,
                    "Content-Type": "application/offset+octet-stream",
                    "X-Chunk-Offset": str(offset),
                },
                content=piece,
            )
            assert pr.status_code == 200, pr.text
            offset = pr.json()["next_offset"]

        # Complete -> 202 JobSummary
        comp1 = client.post(f"/api/v1/uploads/{upload_id}/complete", headers=headers)
        assert comp1.status_code == 202, comp1.text
        job_id = comp1.json()["id"]
        assert comp1.json()["status"] == "queued"

        # Idempotent second complete() returns same job
        comp2 = client.post(f"/api/v1/uploads/{upload_id}/complete", headers=headers)
        assert comp2.status_code == 202
        assert comp2.json()["id"] == job_id

        # Run worker to confirm extracted WAV & ASR succeed on chunked file
        sup = WorkerSupervisor(settings=settings, engine=app.state.engine)
        assert sup.process_one() is True
        detail = client.get(f"/api/v1/jobs/{job_id}", headers=headers).json()
        assert detail["status"] == "completed"
        assert detail["input_sha256"] == sha


def test_chunked_upload_client_sha256_mismatch_concurrent_busy_abort_and_expiry(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path)
    total_size = len(wav_bytes)
    settings = Settings(
        data_dir=tmp_path / "data2",
        asr_backend="fake",
        bootstrap_api_key="a2t_chunk_edge_1234567890123456789012345",
        embedded_worker=False,
        upload_chunk_size_bytes=8192,
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        # 1. Wrong client_sha256 fails on complete with 400 CHUNK_CHECKSUM_MISMATCH
        r1 = client.post(
            "/api/v1/uploads",
            headers=headers,
            json={"filename": "bad_sha.wav", "total_size": 1000, "sha256": "f" * 64},
        )
        uid1 = r1.json()["upload_id"]
        assert (
            client.patch(
                f"/api/v1/uploads/{uid1}",
                headers={**headers, "X-Chunk-Offset": "0"},
                content=b"a" * 1000,
            ).status_code
            == 200
        )
        bad_comp = client.post(f"/api/v1/uploads/{uid1}/complete", headers=headers)
        assert bad_comp.status_code == 400
        assert bad_comp.json()["error"]["code"] == "CHUNK_CHECKSUM_MISMATCH"

        # 2. Chunk too large -> 413 CHUNK_TOO_LARGE
        r2 = client.post(
            "/api/v1/uploads",
            headers=headers,
            json={"filename": "abort_me.wav", "total_size": total_size},
        )
        uid2 = r2.json()["upload_id"]
        too_big = client.patch(
            f"/api/v1/uploads/{uid2}",
            headers={**headers, "X-Chunk-Offset": "0"},
            content=b"x" * (16384 + 1),
        )
        assert too_big.status_code == 413
        assert too_big.json()["error"]["code"] == "CHUNK_TOO_LARGE"

        # Concurrent PATCH busy test using session lock directly
        from app.services.uploads import get_upload_lock

        lock = get_upload_lock(uid2)
        assert lock.acquire(blocking=False) is True
        try:
            busy = client.patch(
                f"/api/v1/uploads/{uid2}",
                headers={**headers, "X-Chunk-Offset": "0"},
                content=b"abc",
            )
            assert busy.status_code == 409
            assert busy.json()["error"]["code"] == "UPLOAD_BUSY"
        finally:
            lock.release()

        # Abort DELETE /uploads/{id} -> 204
        assert client.delete(f"/api/v1/uploads/{uid2}", headers=headers).status_code == 204

        # 3. Expired session -> 409 UPLOAD_EXPIRED
        r3 = client.post(
            "/api/v1/uploads",
            headers=headers,
            json={"filename": "exp.wav", "total_size": 100},
        )
        uid3 = r3.json()["upload_id"]
        with app.state.session_factory() as session:
            up = session.get(UploadSession, uid3)
            up.expires_at = datetime.now(timezone.utc) - timedelta(minutes=5)
            session.commit()

        exp_patch = client.patch(
            f"/api/v1/uploads/{uid3}",
            headers={**headers, "X-Chunk-Offset": "0"},
            content=b"1234",
        )
        assert exp_patch.status_code == 409
        assert exp_patch.json()["error"]["code"] == "UPLOAD_EXPIRED"


def test_a_lost_part_file_makes_the_browser_resume_from_what_is_on_disk(tmp_path):
    """On Modal the web's disk does not outlive its container: the part may vanish mid-upload."""
    wav_bytes = _make_wav_bytes(tmp_path)
    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_chunk_lost_key_1234567890123456789012",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base",
        upload_chunk_size_bytes=8192,
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    def patch(client, upload_id, offset):
        return client.patch(
            f"/api/v1/uploads/{upload_id}",
            headers={**headers, "Content-Type": "application/offset+octet-stream", "X-Chunk-Offset": str(offset)},
            content=wav_bytes[offset : offset + 8192],
        )

    with TestClient(app) as client:
        up = client.post(
            "/api/v1/uploads",
            headers=headers,
            json={"filename": "a.wav", "total_size": len(wav_bytes), "options": {"model_size": "tiny"}},
        ).json()
        upload_id = up["upload_id"]
        assert patch(client, upload_id, 0).status_code == 200
        assert patch(client, upload_id, 8192).status_code == 200

        # The container restarted: the part is gone, the database still counts 16 KB
        part = next((settings.resolved_data_dir / "uploads").glob(f"{upload_id}*"))
        part.unlink()

        status = client.get(f"/api/v1/uploads/{upload_id}", headers=headers).json()
        assert status["received_bytes"] == 0
        stale = patch(client, upload_id, 16384)
        assert stale.status_code == 409
        assert stale.json()["error"]["details"]["expected_offset"] == 0

        offset = 0
        while offset < len(wav_bytes):
            r = patch(client, upload_id, offset)
            assert r.status_code == 200, r.text
            offset = r.json()["next_offset"]
        done = client.post(f"/api/v1/uploads/{upload_id}/complete", headers=headers)
        assert done.status_code == 202, done.text
        with app.state.session_factory() as s:
            from app.db.models import Job

            job = s.get(Job, done.json()["id"])
            assert job.input_sha256 == hashlib.sha256(wav_bytes).hexdigest()


def test_saving_an_upload_does_not_hold_up_the_other_requests(tmp_path, monkeypatch):
    """Disk, database and (on Modal) Volume work runs in a thread, not in the event loop."""
    import asyncio

    import app.api.routes.uploads as uploads_routes
    from app.services.storage import StorageService

    in_event_loop: dict[str, bool] = {}

    def spy(name, real):
        def wrapper(*args, **kwargs):
            try:
                asyncio.get_running_loop()
                in_event_loop[name] = True
            except RuntimeError:
                in_event_loop[name] = False
            return real(*args, **kwargs)

        return wrapper

    monkeypatch.setattr(StorageService, "publish_job", spy("direct", StorageService.publish_job))
    monkeypatch.setattr(uploads_routes, "append_upload_chunk", spy("chunk", uploads_routes.append_upload_chunk))

    wav_bytes = _make_wav_bytes(tmp_path)
    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_chunk_loop_key_1234567890123456789012",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base",
    )
    headers = {"X-API-Key": settings.bootstrap_api_key}
    with TestClient(create_app(settings)) as client:
        direct = client.post("/api/v1/jobs", headers=headers, files={"file": ("a.wav", wav_bytes, "audio/wav")})
        assert direct.status_code == 202, direct.text
        up = client.post(
            "/api/v1/uploads",
            headers=headers,
            json={"filename": "b.wav", "total_size": len(wav_bytes), "options": {"model_size": "tiny"}},
        ).json()
        chunk = client.patch(
            f"/api/v1/uploads/{up['upload_id']}",
            headers={**headers, "Content-Type": "application/offset+octet-stream", "X-Chunk-Offset": "0"},
            content=wav_bytes[:4096],
        )
        assert chunk.status_code == 200, chunk.text
    assert in_event_loop == {"direct": False, "chunk": False}
