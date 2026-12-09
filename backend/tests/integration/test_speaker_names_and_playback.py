from __future__ import annotations

import json
import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.services.hashing import compute_quick_hash_v1
from app.worker.supervisor import WorkerSupervisor


def _make_wav_bytes(tmp_path: Path) -> bytes:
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


def test_speaker_names_metrics_and_default_playback_with_dedup(tmp_path: Path) -> None:
    wav_bytes = _make_wav_bytes(tmp_path)
    default_settings = Settings(data_dir=tmp_path / "default_check")
    assert default_settings.keep_playback_audio is True

    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_speakers_playback_key_12345678901234",
        embedded_worker=False,
        asr_backend="fake",
        diarization_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base,small",
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        # 1. Non-diarized job: verify default keep_playback_audio=True & metrics & 400 on speaker patch
        r1 = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("mono.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny", "enable_diarization": False})},
        )
        assert r1.status_code == 202
        plain_job_id = r1.json()["id"]

        sup = WorkerSupervisor(settings=settings, engine=app.state.engine)
        assert sup.process_one() is True

        plain_detail = client.get(f"/api/v1/jobs/{plain_job_id}", headers=headers).json()
        assert plain_detail["has_playback"] is True
        assert plain_detail["metrics"]["word_count"] >= 3
        assert plain_detail["metrics"]["segment_count"] == 1
        assert plain_detail["metrics"]["speaker_count"] == 0

        pb = client.get(f"/api/v1/jobs/{plain_job_id}/playback", headers=headers)
        assert pb.status_code == 200
        assert pb.headers["content-type"].startswith("audio/ogg")
        assert pb.content.startswith(b"OggS")

        bad_patch = client.patch(
            f"/api/v1/jobs/{plain_job_id}/speakers",
            headers=headers,
            json={"speaker_names": {"SPEAKER_00": "Laura"}},
        )
        assert bad_patch.status_code == 400
        assert bad_patch.json()["error"]["code"] == "VALIDATION_ERROR"

        # 2. Diarized job (force reuse to run fake diarization cleanly)
        r2 = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("interview.wav", wav_bytes, "audio/wav")},
            data={
                "options": json.dumps(
                    {
                        "model_size": "tiny",
                        "enable_diarization": True,
                        "reuse": "force",
                    }
                )
            },
        )
        assert r2.status_code == 202
        diar_job_id = r2.json()["id"]
        assert sup.process_one() is True

        diar_detail = client.get(f"/api/v1/jobs/{diar_job_id}", headers=headers).json()
        assert diar_detail["status"] == "completed"
        assert diar_detail["has_playback"] is True
        assert diar_detail["metrics"]["word_count"] >= 3
        assert diar_detail["metrics"]["speaker_count"] == 2

        # Rename both speakers (whitespace trimmed)
        patched = client.patch(
            f"/api/v1/jobs/{diar_job_id}/speakers",
            headers=headers,
            json={"speaker_names": {"SPEAKER_00": "  Laura  ", "SPEAKER_01": "Carlos"}},
        )
        assert patched.status_code == 200
        pdata = patched.json()
        assert pdata["speaker_names"] == {"SPEAKER_00": "Laura", "SPEAKER_01": "Carlos"}
        assert {s["id"]: s.get("name") for s in pdata["speakers"]} == {
            "SPEAKER_00": "Laura",
            "SPEAKER_01": "Carlos",
        }

        res_json = client.get(f"/api/v1/jobs/{diar_job_id}/result", headers=headers).json()
        assert res_json["speaker_names"] == {"SPEAKER_00": "Laura", "SPEAKER_01": "Carlos"}
        assert {s["id"]: s.get("name") for s in res_json["speakers"]} == {
            "SPEAKER_00": "Laura",
            "SPEAKER_01": "Carlos",
        }

        exp_txt = client.get(
            f"/api/v1/jobs/{diar_job_id}/export?format=txt&include_speakers=true",
            headers=headers,
        )
        assert exp_txt.status_code == 200
        assert "[Laura]" in exp_txt.text
        assert "[Carlos]" in exp_txt.text

        exp_srt = client.get(
            f"/api/v1/jobs/{diar_job_id}/export?format=srt&include_speakers=true",
            headers=headers,
        )
        assert "[Laura]" in exp_srt.text
        exp_vtt = client.get(
            f"/api/v1/jobs/{diar_job_id}/export?format=vtt&include_speakers=true",
            headers=headers,
        )
        assert "<v Laura>" in exp_vtt.text

        # Clear one alias -> falls back to canonical SPEAKER_01
        cleared = client.patch(
            f"/api/v1/jobs/{diar_job_id}/speakers",
            headers=headers,
            json={"speaker_names": {"SPEAKER_01": "   "}},
        )
        assert cleared.status_code == 200
        assert cleared.json()["speaker_names"] == {"SPEAKER_00": "Laura"}
        exp_txt2 = client.get(
            f"/api/v1/jobs/{diar_job_id}/export?format=txt&include_speakers=true",
            headers=headers,
        )
        assert "[Laura]" in exp_txt2.text
        assert "[SPEAKER_01]" in exp_txt2.text

        # Validation errors: unknown speaker and >80 chars
        unk = client.patch(
            f"/api/v1/jobs/{diar_job_id}/speakers",
            headers=headers,
            json={"speaker_names": {"SPEAKER_99": "Nadie"}},
        )
        assert unk.status_code == 422

        too_long = client.patch(
            f"/api/v1/jobs/{diar_job_id}/speakers",
            headers=headers,
            json={"speaker_names": {"SPEAKER_00": "x" * 81}},
        )
        assert too_long.status_code == 422

        # 3. Exact deduplicated job propagates playback.opus
        # Compute quick hash & upload identical audio with reuse=auto
        wav_path = tmp_path / "sample.wav"
        _ = wav_path  # created in _make_wav_bytes
        qh = compute_quick_hash_v1(wav_path)
        assert qh
        r3 = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("interview_copy.wav", wav_bytes, "audio/wav")},
            data={
                "options": json.dumps(
                    {
                        "model_size": "tiny",
                        "enable_diarization": True,
                        "reuse": "auto",
                    }
                )
            },
        )
        assert r3.status_code == 201
        dup_job_id = r3.json()["id"]
        dup_detail = client.get(f"/api/v1/jobs/{dup_job_id}", headers=headers).json()
        assert dup_detail["has_playback"] is True
        dup_pb = client.get(f"/api/v1/jobs/{dup_job_id}/playback", headers=headers)
        assert dup_pb.status_code == 200
        assert dup_pb.content.startswith(b"OggS")

        # 4. Audio peaks endpoint (precomputed, on-demand regeneration, and dedup copy)
        peaks_resp = client.get(f"/api/v1/jobs/{diar_job_id}/peaks", headers=headers)
        assert peaks_resp.status_code == 200
        peaks_data = peaks_resp.json()
        assert peaks_data["version"] == 1
        assert peaks_data["peaks_per_second"] > 0
        assert len(peaks_data["peaks"]) >= 10

        # Delete peaks.json on disk to simulate legacy job with playback.opus -> regenerated on demand
        peaks_file = app.state.storage.job_peaks_path(diar_job_id)
        assert peaks_file.exists()
        peaks_file.unlink()
        regen_resp = client.get(f"/api/v1/jobs/{diar_job_id}/peaks", headers=headers)
        assert regen_resp.status_code == 200
        assert peaks_file.exists()
        assert len(regen_resp.json()["peaks"]) == len(peaks_data["peaks"])

        # Deduplicated job also serves peaks
        dup_peaks = client.get(f"/api/v1/jobs/{dup_job_id}/peaks", headers=headers)
        assert dup_peaks.status_code == 200
        assert len(dup_peaks.json()["peaks"]) == len(peaks_data["peaks"])

        # Missing playback + peaks on disk returns 404 NOT_FOUND
        app.state.storage.job_peaks_path(dup_job_id).unlink(missing_ok=True)
        app.state.storage.job_playback_path(dup_job_id).unlink(missing_ok=True)
        missing_pb_peaks = client.get(f"/api/v1/jobs/{dup_job_id}/peaks", headers=headers)
        assert missing_pb_peaks.status_code == 404
        assert missing_pb_peaks.json()["error"]["code"] == "NOT_FOUND"

        # 5. Enriched JobSummary in GET /api/v1/jobs includes duration and quick metrics
        jobs_list = client.get("/api/v1/jobs", headers=headers).json()["items"]
        by_id = {item["id"]: item for item in jobs_list}
        diar_summary = by_id[diar_job_id]
        assert diar_summary["has_playback"] is True
        assert diar_summary["duration_seconds"] is not None and diar_summary["duration_seconds"] > 1.0
        assert diar_summary["word_count"] >= 3
        assert diar_summary["speaker_count"] == 2
        assert diar_summary["rtf"] is not None
        assert diar_summary["processing_seconds"] is not None
