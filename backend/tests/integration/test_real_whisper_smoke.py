import importlib.util
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app

_BACKEND_ROOT = Path(__file__).resolve().parents[2]
_MODELS_DIR = _BACKEND_ROOT / "data" / "models"
_TINY_DIR = _MODELS_DIR / "asr" / "whisper-tiny"
_SAMPLES_DIR = _BACKEND_ROOT / "data" / "test_samples"


def _synthesize_windows_tts(target: Path, voice_culture: str, text: str) -> bool:
    if os.name != "nt":
        return False
    target.parent.mkdir(parents=True, exist_ok=True)
    ps_script = (
        "Add-Type -AssemblyName System.Speech; "
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
        f"$v = $s.GetInstalledVoices() | Where-Object {{ $_.VoiceInfo.Culture.Name -like '{voice_culture}*' }} | Select-Object -First 1; "
        "if (-not $v) { exit 2 }; "
        "$s.SelectVoice($v.VoiceInfo.Name); "
        f"$s.SetOutputToWaveFile('{target.as_posix()}'); "
        f"$s.Speak('{text}'); "
        "$s.Dispose()"
    )
    proc = subprocess.run(
        ["powershell", "-NoProfile", "-Command", ps_script],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    return proc.returncode == 0 and target.exists() and target.stat().st_size > 44


def _ensure_sample_wavs(tmp_path: Path) -> list[tuple[Path, str, str]]:
    specs = [
        (
            "sample_es.wav",
            "es",
            "es",
            "Hola, esta es una prueba real de transcripcion automatica en procesador local.",
            "prueba",
        ),
        (
            "sample_en.wav",
            "en",
            "en",
            "Hello, this is a real automatic speech recognition test running locally on CPU.",
            "recognition",
        ),
    ]
    resolved: list[tuple[Path, str, str]] = []
    for fname, expected_lang, culture, text, keyword in specs:
        cached_sample = _SAMPLES_DIR / fname
        if cached_sample.exists() and cached_sample.stat().st_size > 44:
            resolved.append((cached_sample, expected_lang, keyword))
            continue
        generated = tmp_path / fname
        if not _synthesize_windows_tts(generated, culture, text):
            pytest.skip(f"Sample audio '{fname}' unavailable and TTS synthesis unsupported.")
        resolved.append((generated, expected_lang, keyword))
    return resolved


@pytest.mark.slow
def test_real_faster_whisper_cpu_offline_smoke(tmp_path):
    if importlib.util.find_spec("faster_whisper") is None:
        pytest.skip("worker-cpu extra (faster_whisper) is not installed.")
    if not (_TINY_DIR / "model.bin").exists() or (_TINY_DIR / "config.json").stat().st_size == 0:
        pytest.skip("whisper-tiny offline model is not cached in backend/data/models/asr/whisper-tiny.")

    samples = _ensure_sample_wavs(tmp_path)

    settings = Settings(
        data_dir=tmp_path / "data",
        models_dir=_MODELS_DIR,
        embedded_worker=True,
        worker_poll_interval_seconds=0.1,
        asr_backend="faster-whisper",
        device="cpu",
        compute_type="int8",
        hf_hub_offline=True,
        default_whisper_model="tiny",
        allowed_models="tiny,base,small",
        bootstrap_api_key="a2t_slow_smoke_test_key_1234567890123456",
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        for audio_path, expected_lang, expected_keyword in samples:
            with audio_path.open("rb") as fh:
                create_resp = client.post(
                    "/api/v1/jobs",
                    headers=headers,
                    files={"file": (audio_path.name, fh, "audio/wav")},
                    data={"options": json.dumps({"language": None, "model_size": "tiny"})},
                )
            assert create_resp.status_code == 202, create_resp.text
            job_id = create_resp.json()["id"]

            detail = None
            deadline = time.monotonic() + 120.0
            while time.monotonic() < deadline:
                poll_resp = client.get(f"/api/v1/jobs/{job_id}", headers=headers)
                assert poll_resp.status_code == 200
                detail = poll_resp.json()
                if detail["status"] in {"completed", "failed"}:
                    break
                time.sleep(0.25)

            assert detail is not None
            assert detail["status"] == "completed", detail
            assert detail["detected_language"] == expected_lang
            assert detail["metrics"]["effective_config"]["model_size"] == "tiny"
            assert detail["metrics"]["rtf"] > 0

            res_resp = client.get(
                f"/api/v1/jobs/{job_id}/result?include_words=true", headers=headers
            )
            assert res_resp.status_code == 200
            result = res_resp.json()
            assert expected_keyword in result["full_text"].lower()
            assert len(result["segments"]) >= 1
            for seg in result["segments"]:
                assert seg["end"] >= seg["start"]
                assert len(seg["words"]) >= 1

            srt_resp = client.get(f"/api/v1/jobs/{job_id}/export?format=srt", headers=headers)
            assert srt_resp.status_code == 200
            assert "-->" in srt_resp.text

    # Parent API process must never import ML libraries even during real worker execution
    for forbidden in ("torch", "ctranslate2", "faster_whisper", "pyannote.audio", "whisperx"):
        assert forbidden not in sys.modules
