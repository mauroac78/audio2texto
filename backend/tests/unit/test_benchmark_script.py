"""scripts/benchmark.py must diarize with the same pyannote model the app uses."""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

from app.core.config import get_settings

_SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "benchmark.py"


@pytest.fixture()
def bench(monkeypatch, tmp_path):
    spec = importlib.util.spec_from_file_location("benchmark_script_under_test", _SCRIPT)
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)  # @dataclass looks the module up there
    spec.loader.exec_module(module)
    seen: dict = {}

    def fake_run_benchmark(**kwargs):
        seen.update(kwargs)
        return {}, []

    monkeypatch.setattr(module, "run_benchmark", fake_run_benchmark)
    monkeypatch.setattr(module, "write_reports", lambda *a, **k: (tmp_path / "r.md", tmp_path / "r.csv"))
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps([{"path": str(tmp_path / "x.wav")}]), encoding="utf-8")
    get_settings.cache_clear()
    yield module, seen, manifest
    get_settings.cache_clear()


def test_benchmark_uses_the_configured_diarization_model_by_default(bench, monkeypatch):
    """Without the model, the engine fell back to pyannote-3.1, which the installer never downloads
    (it downloads community-1), and failed offline."""
    module, seen, manifest = bench
    monkeypatch.setenv("DEFAULT_DIARIZATION_MODEL", "pyannote-community-1")
    assert module.main(["--manifest", str(manifest), "--diarize"]) == 0
    assert seen["diarization_model"] == "pyannote-community-1"


def test_benchmark_diarization_model_can_be_chosen(bench):
    module, seen, manifest = bench
    assert module.main(["--manifest", str(manifest), "--diarize", "--diarization-model", "pyannote-3.1"]) == 0
    assert seen["diarization_model"] == "pyannote-3.1"
