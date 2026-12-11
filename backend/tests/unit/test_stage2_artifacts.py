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


def _worker_dockerfiles() -> dict[str, str]:
    return {
        name: (REPO_ROOT / "docker" / f"Dockerfile.{name}").read_text(encoding="utf-8")
        for name in ("worker-cpu", "worker-gpu")
    }


def test_worker_images_install_diarization_from_pyproject_extra() -> None:
    """pyproject.toml is the single source of truth: pyannote.audio 4.x (needed by community-1)."""
    for name, text in _worker_dockerfiles().items():
        assert "diarization]" in text or ",diarization" in text, f"{name} must install the diarization extra"
        assert "pyannote.audio>=3" not in text and "<4.0.0" not in text, f"{name} pins an outdated pyannote.audio"


def test_worker_images_install_torch_2_8_or_newer_wheels() -> None:
    """pyannote.audio 4 needs torch>=2.8; the cu124 index stops at torch 2.6."""
    texts = _worker_dockerfiles()
    assert "download.pytorch.org/whl/cpu" in texts["worker-cpu"]
    assert "whl/cu124" not in texts["worker-gpu"]
    assert any(f"whl/cu12{n}" in texts["worker-gpu"] for n in (6, 8, 9)), "GPU image must use a cu126+ torch index"
    for name, text in texts.items():
        assert "torch>=2.8" in text, f"{name} must request torch>=2.8"


def test_gpu_image_supports_blackwell() -> None:
    """RTX 50 (Blackwell, sm_120) needs CUDA 12.8: cu126 torch wheels have no sm_120 kernels."""
    text = _worker_dockerfiles()["worker-gpu"]
    assert "nvidia/cuda:12.8" in text, "GPU base image must be CUDA 12.8+"
    assert "whl/cu128" in text, "GPU image must use the cu128 torch index"


def test_compose_data_mount_is_configurable() -> None:
    """The Windows installer keeps jobs in <install dir>\\data through DATA_HOST_DIR."""
    data = yaml.safe_load((REPO_ROOT / "docker" / "docker-compose.yml").read_text(encoding="utf-8"))
    for name in ("api", "worker-cpu", "worker-gpu"):
        volumes = [str(v) for v in data["services"][name].get("volumes", [])]
        assert "${DATA_HOST_DIR:-app_data}:/data" in volumes, f"{name} must mount /data from DATA_HOST_DIR"
    assert "app_data" in data["volumes"]


def test_diarization_extra_declares_soundfile() -> None:
    """app/pipeline/diarization.py imports soundfile directly; pyannote.audio 4 no longer pulls it in."""
    import tomllib

    data = tomllib.loads((REPO_ROOT / "backend" / "pyproject.toml").read_text(encoding="utf-8"))
    extra = " ".join(data["project"]["optional-dependencies"]["diarization"]).lower()
    assert "pyannote.audio>=4" in extra
    assert "soundfile" in extra


def test_compose_exposes_diarization_model_and_frame_settings() -> None:
    data = yaml.safe_load((REPO_ROOT / "docker" / "docker-compose.yml").read_text(encoding="utf-8"))
    env = _env_to_dict(data["x-common-env"])
    assert "DEFAULT_DIARIZATION_MODEL" in env
    assert "EXTRACT_VIDEO_FRAMES" in env


def test_dockerignore_excludes_local_logo_sources() -> None:
    lines = (REPO_ROOT / ".dockerignore").read_text(encoding="utf-8").splitlines()
    assert "web/pic" in lines


def test_workers_start_after_the_api_has_migrated_the_database() -> None:
    """The API runs alembic upgrade head before it is healthy. A worker that started earlier used to create
    the tables itself, and then the migration failed on every API restart (relation already exists)."""
    data = yaml.safe_load((REPO_ROOT / "docker" / "docker-compose.yml").read_text(encoding="utf-8"))
    for name in ("worker-cpu", "worker-gpu"):
        deps = data["services"][name].get("depends_on", {})
        assert deps.get("api", {}).get("condition") == "service_healthy", f"{name} must wait for a healthy api"
        assert deps.get("db", {}).get("condition") == "service_healthy"
