import hashlib
import json
import subprocess
import sys

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.worker.supervisor import WorkerSupervisor


def _make_wav_bytes(tmp_path, freq: int = 440, duration: int = 3, name: str = "speech.wav") -> bytes:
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
            f"sine=frequency={freq}:duration={duration}",
            str(wav),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    return wav.read_bytes()


def test_full_pipeline_with_diarization_translation_and_exports(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path, duration=3)
    settings = Settings(
        data_dir=tmp_path / "data_full",
        bootstrap_api_key="a2t_1c_full_key_123456789012345678901234",
        embedded_worker=False,
        asr_backend="fake",
        diarization_backend="fake",
        translator_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,small",
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        caps = client.get("/api/v1/system/status", headers=headers).json()["capabilities"]
        assert caps["diarization"] is True
        assert any(p["source"] == "es" and p["target"] == "en" for p in caps["translation_pairs"])

        resp = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("meeting.wav", wav_bytes, "audio/wav")},
            data={
                "options": json.dumps(
                    {
                        "model_size": "tiny",
                        "language": "es",
                        "enable_diarization": True,
                        "num_speakers": 2,
                        "translate_to": "en",
                    }
                )
            },
        )
        assert resp.status_code == 202
        job_id = resp.json()["id"]

        sup = WorkerSupervisor(settings=settings, engine=app.state.engine)
        assert sup.process_one() is True

        detail = client.get(f"/api/v1/jobs/{job_id}", headers=headers).json()
        assert detail["status"] == "completed"
        assert detail["progress_pct"] == 100
        assert detail["translator"] == "fake"  # the server default, recorded on the job
        assert "extracting_audio" in detail["metrics"]["stage_seconds"]
        assert "transcribing" in detail["metrics"]["stage_seconds"]
        assert "diarizing" in detail["metrics"]["stage_seconds"]
        assert "translating" in detail["metrics"]["stage_seconds"]

        res = client.get(f"/api/v1/jobs/{job_id}/result", headers=headers).json()
        assert res["translated_to"] == "en"
        assert res["translation_backend"] == "fake"
        assert res["translated_full_text"]
        assert len(res["speakers"]) == 2
        assert res["speakers"][0]["id"] == "SPEAKER_00"
        assert res["speakers"][1]["id"] == "SPEAKER_01"
        assert all(seg["speaker"] in {"SPEAKER_00", "SPEAKER_01"} for seg in res["segments"])
        assert all(seg["translated_text"] for seg in res["segments"])
        assert all("source_segment_id" in seg for seg in res["segments"])

        txt_exp = client.get(
            f"/api/v1/jobs/{job_id}/export?format=txt&include_speakers=true",
            headers=headers,
        )
        assert txt_exp.status_code == 200
        assert "[SPEAKER_00]" in txt_exp.text

        srt_exp = client.get(
            f"/api/v1/jobs/{job_id}/export?format=srt&include_speakers=true",
            headers=headers,
        )
        assert srt_exp.status_code == 200
        assert "[SPEAKER_00]" in srt_exp.text

        vtt_exp = client.get(
            f"/api/v1/jobs/{job_id}/export?format=vtt&include_speakers=true",
            headers=headers,
        )
        assert vtt_exp.status_code == 200
        assert "<v SPEAKER_00>" in vtt_exp.text

        tr_srt = client.get(
            f"/api/v1/jobs/{job_id}/export?format=srt&variant=translated",
            headers=headers,
        )
        assert tr_srt.status_code == 200
        assert "[en]" in tr_srt.text

    # API process must never import ML packages
    for forbidden in ("torch", "ctranslate2", "faster_whisper", "pyannote.audio", "whisperx", "argostranslate", "transformers"):
        assert forbidden not in sys.modules


def test_optional_stage_failures_preserve_asr_and_emit_warnings(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path, freq=520, name="fail_opt.wav")
    settings = Settings(
        data_dir=tmp_path / "data_fail",
        bootstrap_api_key="a2t_1c_fail_key_123456789012345678901234",
        embedded_worker=False,
        asr_backend="fake",
        diarization_backend="fake_fail",
        translator_backend="fake_fail",
        default_whisper_model="tiny",
        allowed_models="tiny",
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        r = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("opt_fail.wav", wav_bytes, "audio/wav")},
            data={
                "options": json.dumps(
                    {
                        "model_size": "tiny",
                        "language": "es",
                        "enable_diarization": True,
                        "translate_to": "en",
                    }
                )
            },
        )
        assert r.status_code == 202
        job_id = r.json()["id"]

        assert WorkerSupervisor(settings=settings, engine=app.state.engine).process_one() is True

        detail = client.get(f"/api/v1/jobs/{job_id}", headers=headers).json()
        assert detail["status"] == "completed"
        warn_codes = {w["code"] for w in detail["warnings"]}
        assert "DIARIZATION_FAILED" in warn_codes
        assert "TRANSLATION_FAILED" in warn_codes

        res = client.get(f"/api/v1/jobs/{job_id}/result", headers=headers).json()
        assert res["full_text"]
        assert res["translated_to"] is None
        assert res["speakers"] == []


def test_same_language_and_unsupported_translation_pair_behavior(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path, freq=600, name="langs.wav")
    settings = Settings(
        data_dir=tmp_path / "data_langs",
        bootstrap_api_key="a2t_1c_lang_key_123456789012345678901234",
        embedded_worker=False,
        asr_backend="fake",
        translator_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny",
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        # Forced unsupported pair -> 400 TRANSLATION_PAIR_UNSUPPORTED
        bad = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("bad_pair.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny", "language": "es", "translate_to": "ja"})},
        )
        assert bad.status_code == 400
        assert bad.json()["error"]["code"] == "TRANSLATION_PAIR_UNSUPPORTED"

        # Auto-detected unsupported pair -> accepted, completed with warning
        auto_bad = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("auto_bad.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny", "translate_to": "ja", "reuse": "force"})},
        )
        assert auto_bad.status_code == 202
        auto_id = auto_bad.json()["id"]

        # Same language -> accepted, completed with TRANSLATION_SKIPPED_SAME_LANGUAGE
        same = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("same.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny", "language": "es", "translate_to": "es", "reuse": "force"})},
        )
        assert same.status_code == 202
        same_id = same.json()["id"]

        sup = WorkerSupervisor(settings=settings, engine=app.state.engine)
        assert sup.process_one() is True
        assert sup.process_one() is True

        d_auto = client.get(f"/api/v1/jobs/{auto_id}", headers=headers).json()
        assert d_auto["status"] == "completed"
        assert any(w["code"] == "TRANSLATION_PAIR_UNSUPPORTED" for w in d_auto["warnings"])

        d_same = client.get(f"/api/v1/jobs/{same_id}", headers=headers).json()
        assert d_same["status"] == "completed"
        assert any(w["code"] == "TRANSLATION_SKIPPED_SAME_LANGUAGE" for w in d_same["warnings"])


def test_partial_layer_reuse_runs_missing_diarization_or_translation_only(tmp_path):
    wav_bytes = _make_wav_bytes(tmp_path, freq=720, name="partial_reuse.wav")
    sha = hashlib.sha256(wav_bytes).hexdigest()

    settings = Settings(
        data_dir=tmp_path / "data_reuse",
        bootstrap_api_key="a2t_1c_reuse_key_12345678901234567890123",
        embedded_worker=False,
        asr_backend="fake",
        diarization_backend="fake",
        translator_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny",
        keep_original_media=False,
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        sup = WorkerSupervisor(settings=settings, engine=app.state.engine)
        # 1. Base ASR job
        r1 = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("base.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny"})},
        )
        assert r1.status_code == 202
        base_id = r1.json()["id"]
        assert sup.process_one() is True

        # 2. from-existing adding translation only (no media required)
        r_tr = client.post(
            "/api/v1/jobs/from-existing",
            headers=headers,
            json={
                "sha256": sha,
                "filename": "base.wav",
                "options": {"model_size": "tiny", "translate_to": "en"},
            },
        )
        assert r_tr.status_code == 202
        tr_id = r_tr.json()["id"]
        assert sup.process_one() is True

        d_tr = client.get(f"/api/v1/jobs/{tr_id}", headers=headers).json()
        assert d_tr["status"] == "completed"
        assert "transcribing" not in d_tr["metrics"]["stage_seconds"]
        assert "translating" in d_tr["metrics"]["stage_seconds"]
        res_tr = client.get(f"/api/v1/jobs/{tr_id}/result", headers=headers).json()
        assert res_tr["reused_from"]["asr"] == base_id
        assert res_tr["translated_to"] == "en"
        assert res_tr["translated_full_text"]

        # 3. Upload same file again requesting diarization -> reuses ASR and runs ONLY diarization
        r_diar = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("base.wav", wav_bytes, "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny", "enable_diarization": True})},
        )
        assert r_diar.status_code == 202
        diar_id = r_diar.json()["id"]
        assert sup.process_one() is True

        d_diar = client.get(f"/api/v1/jobs/{diar_id}", headers=headers).json()
        assert d_diar["status"] == "completed"
        assert "transcribing" not in d_diar["metrics"]["stage_seconds"]
        assert "diarizing" in d_diar["metrics"]["stage_seconds"]
        res_diar = client.get(f"/api/v1/jobs/{diar_id}/result", headers=headers).json()
        assert res_diar["reused_from"]["asr"] == base_id
        assert len(res_diar["speakers"]) == 2
        assert all(s["speaker"] is not None for s in res_diar["segments"])


def test_the_percentage_advances_while_identifying_speakers_and_translating(tmp_path):
    import queue

    from app.worker.child import run_job_in_child

    def percentages(stage, **options) -> list[int]:
        (tmp_path / "in.wav").write_bytes(_make_wav_bytes(tmp_path))
        events: queue.Queue = queue.Queue()
        run_job_in_child(
            {
                "job_id": "j", "input_path": str(tmp_path / "in.wav"), "work_wav": str(tmp_path / "w.wav"),
                "result_path": str(tmp_path / f"{stage}{len(options)}.json"), "models_dir": str(tmp_path),
                "options": {"language": "es", "enable_diarization": True, **options},
                "max_media_duration_seconds": 60, "default_whisper_model": "tiny", "asr_backend": "fake",
                "diarization_backend": "fake", "translator_backend": "fake", "asr_mode": "sequential",
                "asr_batch_size": 1, "device": "cpu", "compute_type": "int8",
                "lang_detect_windows": 1, "lang_confidence_warn": 0.5,
            },
            events,
        )
        msgs = [events.get() for _ in range(events.qsize())]
        assert msgs[-1]["type"] == "completed", msgs[-1]
        return [m["progress_pct"] for m in msgs if m.get("stage") == stage]

    for stage, options, start, end, steps in (
        ("diarizing", {}, 70, 95, 6),
        ("diarizing", {"translate_to": "en"}, 70, 85, 6),
        ("translating", {"translate_to": "en"}, 85, 95, 2),
        ("translating", {"translate_to": "en", "enable_diarization": False}, 70, 95, 2),
    ):
        pcts = percentages(stage, **options)
        assert (pcts[0], pcts[-1]) == (start, end)
        assert pcts == sorted(pcts) and len(set(pcts)) >= steps


def test_the_percentage_is_reported_only_when_it_changes():
    import queue

    from app.worker.child import _stage_progress

    events: queue.Queue = queue.Queue()
    report = _stage_progress(events, "translating", 85, 95)
    for n in range(1001):
        report(n / 1000)
    assert [events.get()["progress_pct"] for _ in range(events.qsize())] == list(range(86, 96))
