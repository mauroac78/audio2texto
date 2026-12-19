from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Header, Response
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.deps import (
    get_app_settings,
    get_db,
    get_model_manager,
    get_storage,
    require_api_key,
)
from app.api.schemas import (
    CreateFromExistingRequest,
    DedupLookupRequest,
    DedupLookupResponse,
    JobSummary,
)
from app.core.config import Settings
from app.db.models import ApiKey
from app.models.manager import ModelManager
from app.services.dedup import lookup_dedup
from app.services.jobs import create_job_from_existing, job_to_summary
from app.services.storage import StorageService

router = APIRouter(tags=["dedup"])


@router.post("/dedup/lookup", summary="Ver si un archivo ya se transcribió", response_model=DedupLookupResponse)
def dedup_lookup_endpoint(
    body: DedupLookupRequest,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> DedupLookupResponse:
    res = lookup_dedup(
        session=session,
        owner=owner,
        settings=settings,
        storage=storage,
        size=body.size,
        quick_hash=body.quick_hash,
        sha256=body.sha256,
        options=body.options.model_dump(),
    )
    return DedupLookupResponse.model_validate(res)


@router.post("/jobs/from-existing", summary="Crear un trabajo con un archivo ya subido", response_model=JobSummary)
def create_from_existing_endpoint(
    body: CreateFromExistingRequest,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
    model_manager: ModelManager = Depends(get_model_manager),
) -> Response:
    job = create_job_from_existing(
        sha256=body.sha256,
        filename=body.filename,
        options=body.options,
        owner=owner,
        idempotency_key=idempotency_key,
        session=session,
        settings=settings,
        storage=storage,
        model_manager=model_manager,
    )
    status_code = 201 if job.status == "completed" else 202
    return JSONResponse(
        status_code=status_code,
        content=jsonable_encoder(job_to_summary(job)),
    )
