import hashlib
import json
import subprocess
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.security import create_api_key
from app.db.models import Job
from app.main import create_app
from app.services.hashing import compute_quick_hash_v1
from app.worker.supervisor import WorkerSupervisor


def _make_wav_bytes(tmp_path, freq: int = 440, name: str = "dedup.wav") -> bytes:
    wav = tmp_path / name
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
            f"sine=frequency={freq}:duration=2",
            str(wav),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    return wav.read_bytes()


def test_dedup_exact_reuse_model_mismatch_force_and_delete_isolation(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path)
    wav_path = tmp_path / "src.wav"
    wav_path.write_bytes(wav_bytes)
    sha = hashlib.sha256(wav_bytes).hexdigest()
    qh = compute_quick_hash_v1(wav_path)

    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_dedup_key_12345678901234567890123456",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base,small",
        keep_original_media=False,
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        # 1. Lookup before any job -> match: none
        l0 = client.post(
            "/api/v1/dedup/lookup",
            headers=headers,
            json={"size": len(wav_bytes), "quick_hash": qh, "options": {"model_size": "tiny"}},
        )
        assert l0.status_code == 200
        assert l0.json()["match"] == "none"

        # 2. First job runs in worker
        r1 = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("first.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny"})},
        )
        assert r1.status_code == 202
        job1_id = r1.json()["id"]

        sup = WorkerSupervisor(settings=settings, engine=app.state.engine)
        assert sup.process_one() is True
        assert client.get(f"/api/v1/jobs/{job1_id}", headers=headers).json()["status"] == "completed"

        # 3. Lookup by quick_hash -> candidate; lookup with sha256 -> confirmed
        cand = client.post(
            "/api/v1/dedup/lookup",
            headers=headers,
            json={"size": len(wav_bytes), "quick_hash": qh, "options": {"model_size": "tiny"}},
        )
        assert cand.status_code == 200
        assert cand.json()["match"] == "candidate"
        assert len(cand.json()["candidates"]) == 1

        conf = client.post(
            "/api/v1/dedup/lookup",
            headers=headers,
            json={
                "size": len(wav_bytes),
                "quick_hash": qh,
                "sha256": sha,
                "options": {"model_size": "tiny"},
            },
        )
        assert conf.status_code == 200
        conf_body = conf.json()
        assert conf_body["match"] == "confirmed"
        assert conf_body["source_job_id"] == job1_id
        assert conf_body["reusable_layers"] == ["asr"]
        assert conf_body["missing_layers"] == []

        # 4. POST /jobs/from-existing creates completed job (201) without worker
        fe = client.post(
            "/api/v1/jobs/from-existing",
            headers=headers,
            json={"sha256": sha, "filename": "copy.wav", "options": {"model_size": "tiny"}},
        )
        assert fe.status_code == 201
        job2_id = fe.json()["id"]
        assert fe.json()["status"] == "completed"
        assert job2_id != job1_id

        # 5. Direct upload of same bytes with reuse=auto also finishes immediately without worker
        r3 = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("direct_dup.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny"})},
        )
        assert r3.status_code == 201
        job3_id = r3.json()["id"]
        assert r3.json()["status"] == "completed"
        assert sup.process_one() is False

        # 6. Deleting source job1 does NOT affect job2 or job3 results
        assert client.delete(f"/api/v1/jobs/{job1_id}", headers=headers).status_code == 204
        res2 = client.get(f"/api/v1/jobs/{job2_id}/result", headers=headers)
        assert res2.status_code == 200
        res2_body = res2.json()
        assert res2_body["job_id"] == job2_id
        assert "Audio2text" in res2_body["full_text"]
        assert res2_body["options"]["model_size"] == "tiny"
        assert res2_body["engine"]["device"] == "cpu"
        assert "reused_layers" in res2_body["metrics"]

        # 7. Same file with different model_size -> queued for full processing
        r_diff = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("diff_model.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "base"})},
        )
        assert r_diff.status_code == 202
        assert r_diff.json()["status"] == "queued"

        # 8. Same file with reuse=force -> queued for full processing
        r_force = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("forced.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny", "reuse": "force"})},
        )
        assert r_force.status_code == 202
        assert r_force.json()["status"] == "queued"
        assert sup.process_one() is True
        assert sup.process_one() is True  # processes r_diff and r_force so queue is idle

        # 9. Quick-hash collision (same size & quick_hash, edited middle byte -> different sha256) does NOT reuse
        # Use a > 5 MiB buffer edited outside the 5 windows so quick_hash matches while sha256 differs
        big_size = 6 * 1024 * 1024
        base_buf = bytearray(b"A" * big_size)
        p_a = tmp_path / "big_a.wav"
        p_a.write_bytes(base_buf)
        big_qh = compute_quick_hash_v1(p_a)
        big_sha_a = hashlib.sha256(base_buf).hexdigest()

        # Modify byte outside the 5 1-MiB sample windows (around 1.1 MiB)
        edited_buf = bytearray(base_buf)
        edited_buf[1_100_000] = ord("Z")
        p_b = tmp_path / "big_b.wav"
        p_b.write_bytes(edited_buf)
        assert compute_quick_hash_v1(p_b) == big_qh
        big_sha_b = hashlib.sha256(edited_buf).hexdigest()
        assert big_sha_b != big_sha_a

        # Register completed job with big_sha_a
        with app.state.session_factory() as s:
            from app.db.models import JobLayer
            from app.pipeline.result_store import write_result_json
            from app.pipeline.types import JobResultPayload, Segment
            from app.services.dedup import compute_layer_keys

            res_path = app.state.storage.job_result_path("job-big-a")
            write_result_json(
                res_path,
                JobResultPayload(
                    job_id="job-big-a",
                    detected_language="es",
                    language_probability=0.99,
                    duration_seconds=10.0,
                    full_text="Original A",
                    segments=[Segment(0, 0, 0.0, 10.0, "Original A")],
                ),
            )
            keys_big = compute_layer_keys(big_sha_a, {"model_size": "tiny"}, settings)
            s.add(
                Job(
                    id="job-big-a",
                    status="completed",
                    original_filename="big_a.wav",
                    file_size_bytes=big_size,
                    upload_source="chunked",
                    options={"model_size": "tiny"},
                    reuse_mode="auto",
                    input_size_bytes=big_size,
                    input_quick_hash=big_qh,
                    input_sha256=big_sha_a,
                    result_relpath=app.state.storage.to_relpath(res_path),
                )
            )
            s.flush()
            s.add(
                JobLayer(
                    job_id="job-big-a",
                    layer="asr",
                    cache_key=keys_big["asr"][0],
                    cache_key_components=keys_big["asr"][1],
                )
            )
            s.commit()

        # Lookup with same quick_hash + big_sha_b must return match: none
        mismatch = client.post(
            "/api/v1/dedup/lookup",
            headers=headers,
            json={
                "size": big_size,
                "quick_hash": big_qh,
                "sha256": big_sha_b,
                "options": {"model_size": "tiny"},
            },
        )
        assert mismatch.status_code == 200
        assert mismatch.json()["match"] == "none"

        # 10. Early dedup on POST /uploads when sha256 matches existing completed job -> 200 {"dedup": ...}
        early_up = client.post(
            "/api/v1/uploads",
            headers=headers,
            json={
                "filename": "early_dedup.wav",
                "total_size": len(wav_bytes),
                "sha256": sha,
                "options": {"model_size": "tiny"},
            },
        )
        assert early_up.status_code == 200
        assert early_up.json()["dedup"]["match"] == "confirmed"
        assert early_up.json()["dedup"]["missing_layers"] == []

        # Server-side dedup on chunked upload complete() when client sent no sha256
        up_init = client.post(
            "/api/v1/uploads",
            headers=headers,
            json={
                "filename": "chunk_dedup.wav",
                "total_size": len(wav_bytes),
                "options": {"model_size": "tiny"},
            },
        )
        assert up_init.status_code == 201
        uid = up_init.json()["upload_id"]
        assert (
            client.patch(
                f"/api/v1/uploads/{uid}",
                headers={**headers, "X-Chunk-Offset": "0"},
                content=wav_bytes,
            ).status_code
            == 200
        )
        comp = client.post(f"/api/v1/uploads/{uid}/complete", headers=headers)
        assert comp.status_code == 201
        assert comp.json()["status"] == "completed"


def test_dedup_active_duplicate_partial_layer_and_media_required(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path, freq=600)
    sha = hashlib.sha256(wav_bytes).hexdigest()

    # Enable diarization capability via dummy cached folder so option validation passes
    models_dir = tmp_path / "models"
    diar_dir = models_dir / "diarization" / "pyannote-speaker-diarization-3.1"
    diar_dir.mkdir(parents=True, exist_ok=True)
    (diar_dir / "config.yaml").write_text("dummy: true\n", encoding="utf-8")

    settings = Settings(
        data_dir=tmp_path / "data",
        models_dir=models_dir,
        bootstrap_api_key="a2t_dedup_adv_key_123456789012345678901",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base",
        keep_original_media=False,
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        # 1. Active duplicate returns existing active job with duplicate_of_active=True
        r1 = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("active1.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny"})},
        )
        assert r1.status_code == 202
        active_id = r1.json()["id"]

        r2 = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("active2.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny"})},
        )
        assert r2.status_code == 200
        assert r2.json()["id"] == active_id
        assert r2.json()["duplicate_of_active"] is True

        # Process active job to completion (deletes original media since keep_original_media=False)
        sup = WorkerSupervisor(settings=settings, engine=app.state.engine)
        assert sup.process_one() is True

        # 2. from-existing asking for missing diarization when original is purged -> 409 MEDIA_REQUIRED
        fe_diar = client.post(
            "/api/v1/jobs/from-existing",
            headers=headers,
            json={
                "sha256": sha,
                "filename": "need_diar.wav",
                "options": {"model_size": "tiny", "enable_diarization": True},
            },
        )
        assert fe_diar.status_code == 409
        assert fe_diar.json()["error"]["code"] == "MEDIA_REQUIRED"

        # 3. Partial layer reuse: from-existing asking for translation (does NOT need original media) -> 202 and worker skips ASR
        fe_tr = client.post(
            "/api/v1/jobs/from-existing",
            headers=headers,
            json={
                "sha256": sha,
                "filename": "need_tr.wav",
                "options": {"model_size": "tiny", "translate_to": "en"},
            },
        )
        assert fe_tr.status_code == 202
        tr_job_id = fe_tr.json()["id"]

        assert sup.process_one() is True

        detail_tr = client.get(f"/api/v1/jobs/{tr_job_id}", headers=headers).json()
        assert detail_tr["status"] == "completed"
        assert detail_tr["reuse"]["layers"]["asr"] == active_id
        assert "transcribing" not in detail_tr["metrics"]["stage_seconds"]
        res_tr = client.get(f"/api/v1/jobs/{tr_job_id}/result", headers=headers).json()
        assert res_tr["reused_from"]["asr"] == active_id


def test_dedup_respects_scope_jobs_by_key(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path, freq=700)
    sha = hashlib.sha256(wav_bytes).hexdigest()

    settings = Settings(
        data_dir=tmp_path / "data_scoped",
        bootstrap_api_key="a2t_scope_key1_123456789012345678901234",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny",
        scope_jobs_by_key=True,
    )
    app = create_app(settings)
    with TestClient(app) as client:
        with app.state.session_factory() as s:
            _, raw_key2 = create_api_key(s, label="tenant-2")

        h1 = {"X-API-Key": settings.bootstrap_api_key}
        h2 = {"X-API-Key": raw_key2}

        r1 = client.post(
            "/api/v1/jobs",
            headers=h1,
            files={"file": ("secret.wav", wav_bytes, "audio/wav")},
        )
        assert r1.status_code == 202
        WorkerSupervisor(settings=settings, engine=app.state.engine).process_one()

        # Tenant 2 must NOT see Tenant 1's dedup match when SCOPE_JOBS_BY_KEY=true
        l2 = client.post(
            "/api/v1/dedup/lookup",
            headers=h2,
            json={"size": len(wav_bytes), "quick_hash": "v1:" + "0" * 64, "sha256": sha},
        )
        assert l2.status_code == 200
        assert l2.json()["match"] == "none"
