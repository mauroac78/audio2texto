"""The worker records its real compute settings so the API can show them (the API has no GPU settings)."""
from __future__ import annotations

import json
import subprocess
import sys

from app.core.config import Settings
from app.core.worker_info import (
    WORKER_INFO_FILENAME,
    detect_gpu_name,
    read_worker_info,
    write_worker_info,
)


def _settings(tmp_path, **kw) -> Settings:
    return Settings(data_dir=tmp_path, **kw)


def test_write_then_read_round_trip(tmp_path):
    s = _settings(tmp_path, device="cuda", compute_type="float16", asr_mode="sequential")
    path = write_worker_info(s, gpu_name="NVIDIA GeForce RTX 5080 Laptop GPU")
    assert path == tmp_path / WORKER_INFO_FILENAME
    info = read_worker_info(tmp_path)
    assert info["device"] == "cuda"
    assert info["compute_type"] == "float16"
    assert info["asr_mode"] == "sequential"
    assert info["gpu_name"] == "NVIDIA GeForce RTX 5080 Laptop GPU"
    assert info["started_at"].endswith("+00:00")
    # Written atomically: no temporary file is left behind
    assert [p.name for p in tmp_path.iterdir()] == [WORKER_INFO_FILENAME]


def test_read_is_none_when_missing_or_unreadable(tmp_path):
    assert read_worker_info(tmp_path) is None
    (tmp_path / WORKER_INFO_FILENAME).write_text("{no es json", encoding="utf-8")
    assert read_worker_info(tmp_path) is None
    (tmp_path / WORKER_INFO_FILENAME).write_text(json.dumps(["lista"]), encoding="utf-8")
    assert read_worker_info(tmp_path) is None


def test_gpu_name_is_not_looked_up_on_cpu():
    def runner(*_a, **_k):
        raise AssertionError("must not run nvidia-smi for a CPU worker")

    assert detect_gpu_name("cpu", runner=runner) is None


def test_gpu_name_comes_from_nvidia_smi_first_line():
    def runner(cmd, **_k):
        assert cmd[0] == "nvidia-smi"
        return subprocess.CompletedProcess(cmd, 0, stdout="NVIDIA GeForce RTX 5080 Laptop GPU\nNVIDIA T4\n", stderr="")

    assert detect_gpu_name("cuda", runner=runner) == "NVIDIA GeForce RTX 5080 Laptop GPU"


def test_gpu_name_is_none_when_nvidia_smi_fails():
    def missing(*_a, **_k):
        raise FileNotFoundError("nvidia-smi")

    def failing(cmd, **_k):
        return subprocess.CompletedProcess(cmd, 9, stdout="", stderr="NVIDIA-SMI has failed")

    assert detect_gpu_name("cuda", runner=missing) is None
    assert detect_gpu_name("cuda", runner=failing) is None


def test_module_does_not_import_ml_libraries():
    """The API imports this module, and the API process must never load ML libraries."""
    code = (
        "import sys, app.core.worker_info; "
        "bad = [m for m in ('torch', 'ctranslate2', 'faster_whisper', 'pyannote.audio') if m in sys.modules]; "
        "print(bad); sys.exit(1 if bad else 0)"
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=False)
    assert proc.returncode == 0, proc.stdout + proc.stderr
