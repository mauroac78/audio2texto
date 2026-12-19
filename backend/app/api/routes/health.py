from __future__ import annotations

import sys
from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.deps import (
    get_app_settings,
    get_db,
    get_job_queue,
    get_model_manager,
    get_storage,
    require_api_key,
)
from app.api.schemas import HealthResponse
from app.core.config import Settings
from app.core.worker_info import read_worker_info
from app.db.models import ApiKey
from app.models.manager import ModelManager
from app.pipeline.media import get_ffmpeg_version
from app.queue.base import JobQueue
from app.services.app_settings import is_queue_paused
from app.services.storage import StorageService
from app.services.summary import summary_provider
from app.version import app_version

router = APIRouter(tags=["system"])


@router.get("/health", summary="Ver si el servidor responde y su versión", response_model=HealthResponse)
def health(settings: Settings = Depends(get_app_settings)) -> HealthResponse:
    return HealthResponse(status="ok", version=app_version(), deployment=settings.deployment)


@router.get("/system/status", summary="Modelos, traductores y estado del servidor")
def system_status(
    key: ApiKey = Depends(require_api_key),
    settings: Settings = Depends(get_app_settings),
    model_manager: ModelManager = Depends(get_model_manager),
    storage: StorageService = Depends(get_storage),
    queue: JobQueue = Depends(get_job_queue),
    session: Session = Depends(get_db),
) -> dict[str, Any]:
    # A separate worker (Docker) records the settings it really uses; the API's own DEVICE and
    # COMPUTE_TYPE are only right when the worker runs inside the API process.
    worker = None if settings.embedded_worker else read_worker_info(settings.resolved_data_dir)
    worker = worker or {}
    return {
        "device": worker.get("device") or settings.device,
        "compute_type": worker.get("compute_type") or settings.compute_type,
        "asr_mode": worker.get("asr_mode") or settings.asr_mode,
        "gpu_name": worker.get("gpu_name"),
        "worker_started_at": worker.get("started_at"),
        "default_whisper_model": settings.default_whisper_model,
        "allowed_models": settings.allowed_models_list,
        "python_version": sys.version.split()[0],
        "ffmpeg_version": get_ffmpeg_version(),
        "free_disk_bytes": storage.free_disk_bytes(),
        "queue_length": queue.queue_length(),
        "queue_paused": is_queue_paused(session),
        # Role of the key that asks: the web shows the administrator's screens with it
        "role": key.role,
        "key_label": key.label,
        "deployment": settings.deployment,
        "upload_channels": settings.upload_channels,
        # Who writes the summaries (the text is sent there), or null when they are not set up
        "summary_provider": summary_provider(settings),
        "capabilities": model_manager.get_capabilities(),
        "licenses": model_manager.get_license_summary(),
    }
