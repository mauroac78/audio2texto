from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import yaml

REPO_ROOT = Path(__file__).resolve().parents[3]


def _env_to_dict(raw_env: Any) -> dict[str, str]:
    if isinstance(raw_env, dict):
        return {str(k): str(v) for k, v in raw_env.items()}
    if isinstance(raw_env, list):
        result: dict[str, str] = {}
        for item in raw_env:
            if isinstance(item, str) and "=" in item:
                k, v = item.split("=", 1)
                result[k] = v
        return result
    return {}


def test_docker_compose_defines_core_services_and_offline_mounts() -> None:
    compose_path = REPO_ROOT / "docker" / "docker-compose.yml"
    assert compose_path.is_file(), f"Missing {compose_path}"

    data = yaml.safe_load(compose_path.read_text(encoding="utf-8"))
    services = data.get("services", {})
    assert {"db", "api", "worker-cpu", "worker-gpu", "caddy"}.issubset(services.keys())

    assert "cpu" in services["worker-cpu"].get("profiles", [])
    assert "gpu" in services["worker-gpu"].get("profiles", [])
    assert "https" in services["caddy"].get("profiles", [])

    for name in ("api", "worker-cpu", "worker-gpu"):
        svc = services[name]
        volumes = [str(v) for v in svc.get("volumes", [])]
        assert any(v.endswith(":/models:ro") for v in volumes), (
            f"Service {name} must mount models volume read-only at :/models:ro"
        )
        env = _env_to_dict(svc.get("environment"))
        assert env.get("HF_HUB_OFFLINE") == "1", f"Service {name} must set HF_HUB_OFFLINE=1"
        assert env.get("EMBEDDED_WORKER") == "false", (
            f"Service {name} must set EMBEDDED_WORKER=false"
        )


def test_dockerfile_api_excludes_heavy_ml_packages() -> None:
    dockerfile_api = REPO_ROOT / "docker" / "Dockerfile.api"
    assert dockerfile_api.is_file(), f"Missing {dockerfile_api}"

    text = dockerfile_api.read_text(encoding="utf-8")
    assert ".[api,postgres]" in text

    lowered = text.lower()
    for forbidden in ("torch", "pyannote.audio", "faster-whisper", "ctranslate2", "whisperx"):
        assert forbidden not in lowered, f"API image must not install {forbidden}"


def test_caddyfile_proxies_api_with_upload_limit_and_streaming() -> None:
    caddyfile = REPO_ROOT / "docker" / "Caddyfile"
    assert caddyfile.is_file(), f"Missing {caddyfile}"

    text = caddyfile.read_text(encoding="utf-8")
    assert "reverse_proxy api:8000" in text
    assert "max_size" in text
    assert "flush_interval -1" in text


def test_colab_notebook_is_valid_nbformat_and_covers_gpu_benchmarks() -> None:
    notebook_path = REPO_ROOT / "notebooks" / "benchmark_colab.ipynb"
    assert notebook_path.is_file(), f"Missing {notebook_path}"

    nb = json.loads(notebook_path.read_text(encoding="utf-8"))
    assert nb.get("nbformat") == 4
    cells = nb.get("cells", [])
    assert isinstance(cells, list) and len(cells) >= 8
    assert any(c.get("cell_type") == "code" for c in cells)
    assert any(c.get("cell_type") == "markdown" for c in cells)

    joined_source = "\n".join(
        "".join(c.get("source", [])) if isinstance(c.get("source"), list) else str(c.get("source", ""))
        for c in cells
    )
    for token in (
        "benchmark.py",
        "float16",
        "int8_float16",
        "large-v3",
        "large-v3-turbo",
        "batched",
        "madlad",
        "chrF",
    ):
        assert token in joined_source, f"Colab notebook must mention/use {token}"
