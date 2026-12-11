"""Compute settings of the standalone worker, shared with the API through the data directory.

In Docker the API container has no DEVICE/COMPUTE_TYPE of its own: only the worker does. The worker
writes what it really uses when it starts, and GET /system/status reports that. This module must stay
free of ML imports because the API process imports it.
"""
from __future__ import annotations

import json
import os
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from app.core.config import Settings

WORKER_INFO_FILENAME = "worker-info.json"

Runner = Callable[..., subprocess.CompletedProcess]


def detect_gpu_name(device: str, *, runner: Runner = subprocess.run) -> str | None:
    """Name of the first NVIDIA GPU, or None (CPU worker, no nvidia-smi, or nvidia-smi failed)."""
    if not device.startswith("cuda"):
        return None
    try:
        proc = runner(
            ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    lines = [line.strip() for line in (proc.stdout or "").splitlines() if line.strip()]
    return lines[0] if lines else None


def write_worker_info(settings: Settings, *, gpu_name: str | None = None) -> Path:
    """Write the worker's settings to <data_dir>/worker-info.json, atomically."""
    data_dir = settings.resolved_data_dir
    data_dir.mkdir(parents=True, exist_ok=True)
    info: dict[str, Any] = {
        "device": settings.device,
        "compute_type": settings.compute_type,
        "asr_mode": settings.asr_mode,
        "gpu_name": gpu_name,
        "started_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    target = data_dir / WORKER_INFO_FILENAME
    tmp = target.with_name(f".{WORKER_INFO_FILENAME}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, target)
    return target


def read_worker_info(data_dir: Path) -> dict[str, Any] | None:
    """The worker's settings, or None if no worker has written them (or the file is unreadable)."""
    try:
        data = json.loads((Path(data_dir) / WORKER_INFO_FILENAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None
