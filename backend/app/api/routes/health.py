from __future__ import annotations

import sys
from typing import Any

from fastapi import APIRouter, Depends

from app.api.deps import (
    get_app_settings,
    get_job_queue,
    get_model_manager,
    get_storage,
    require_api_key,
)
from app.api.schemas import HealthResponse
from app.core.config import Settings
from app.db.models import ApiKey
from app.models.manager import ModelManager
from app.pipeline.media import get_ffmpeg_version
from app.queue.sqlite_queue import SQLiteJobQueue
from app.services.storage import StorageService

router = APIRouter(tags=["system"])


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(status="ok")


@router.get("/system/status")
def system_status(
    _key: ApiKey = Depends(require_api_key),
    settings: Settings = Depends(get_app_settings),
    model_manager: ModelManager = Depends(get_model_manager),
    storage: StorageService = Depends(get_storage),
    queue: SQLiteJobQueue = Depends(get_job_queue),
) -> dict[str, Any]:
    return {
        "device": settings.device,
        "compute_type": settings.compute_type,
        "asr_mode": settings.asr_mode,
        "default_whisper_model": settings.default_whisper_model,
        "allowed_models": settings.allowed_models_list,
        "python_version": sys.version.split()[0],
        "ffmpeg_version": get_ffmpeg_version(),
        "free_disk_bytes": storage.free_disk_bytes(),
        "queue_length": queue.queue_length(),
        "capabilities": model_manager.get_capabilities(),
        "licenses": model_manager.get_license_summary(),
    }
