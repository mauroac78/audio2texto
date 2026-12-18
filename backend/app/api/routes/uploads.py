from __future__ import annotations

from fastapi import APIRouter, Depends, Header, Request, Response
from fastapi.concurrency import run_in_threadpool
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
    JobSummary,
    UploadCreateRequest,
    UploadCreateResponse,
    UploadPatchResponse,
    UploadStatusResponse,
)
from app.core.config import Settings
from app.core.errors import AppError
from app.db.models import ApiKey
from app.models.manager import ModelManager
from app.services.jobs import job_to_summary
from app.services.storage import StorageService
from app.services.uploads import (
    abort_upload_session,
    append_upload_chunk,
    complete_upload_session,
    create_upload_session,
    get_upload_session_or_404,
)

router = APIRouter(prefix="/uploads", tags=["uploads"])


@router.post("", status_code=201)
def start_upload(
    body: UploadCreateRequest,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
    model_manager: ModelManager = Depends(get_model_manager),
) -> Response:
    up, dedup_res = create_upload_session(
        req=body,
        owner=owner,
        session=session,
        settings=settings,
        storage=storage,
        model_manager=model_manager,
    )
    if dedup_res is not None:
        return JSONResponse(status_code=200, content={"dedup": dedup_res})
    assert up is not None
    return JSONResponse(
        status_code=201,
        content=jsonable_encoder(
            UploadCreateResponse(
                upload_id=up.id,
                chunk_size=up.chunk_size_bytes,
                max_chunk_size=up.chunk_size_bytes * 2,
                expires_at=up.expires_at,
            )
        ),
    )


@router.get("/{upload_id}", response_model=UploadStatusResponse)
def get_upload_status(
    upload_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> UploadStatusResponse:
    up = get_upload_session_or_404(session, upload_id, owner, settings, storage)
    return UploadStatusResponse(
        id=up.id,
        status=up.status,
        received_bytes=up.received_bytes,
        total_size=up.total_size_bytes,
        chunk_size=up.chunk_size_bytes,
        expires_at=up.expires_at,
        job_id=up.job_id,
    )


@router.patch("/{upload_id}", response_model=UploadPatchResponse)
async def upload_chunk(
    upload_id: str,
    request: Request,
    x_chunk_offset: int = Header(..., alias="X-Chunk-Offset"),
    x_chunk_sha256: str | None = Header(default=None, alias="X-Chunk-SHA256"),
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> UploadPatchResponse:
    chunk_bytes = await request.body()
    if len(chunk_bytes) == 0:
        raise AppError("VALIDATION_ERROR", "Chunk payload must not be empty.", status_code=422)
    # Disk and database work goes to a thread, so one upload does not hold up everybody else
    received, next_offset = await run_in_threadpool(
        append_upload_chunk,
        upload_id=upload_id,
        offset=x_chunk_offset,
        chunk_bytes=chunk_bytes,
        chunk_sha256=x_chunk_sha256,
        owner=owner,
        session=session,
        settings=settings,
        storage=storage,
    )
    return UploadPatchResponse(received_bytes=received, next_offset=next_offset)


@router.delete("/{upload_id}", status_code=204)
def delete_upload(
    upload_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> Response:
    abort_upload_session(
        upload_id=upload_id,
        owner=owner,
        session=session,
        settings=settings,
        storage=storage,
    )
    return Response(status_code=204)


@router.post("/{upload_id}/complete", response_model=JobSummary, status_code=202)
def complete_upload(
    upload_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> Response:
    job, is_dup_active = complete_upload_session(
        upload_id=upload_id,
        owner=owner,
        session=session,
        settings=settings,
        storage=storage,
    )
    summary = job_to_summary(job, duplicate_of_active=is_dup_active)
    status_code = 200 if is_dup_active else (201 if job.status == "completed" else 202)
    return JSONResponse(status_code=status_code, content=jsonable_encoder(summary))
