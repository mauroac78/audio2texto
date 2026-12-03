from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, File, Form, Header, Query, Request, Response, UploadFile
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.api.deps import (
    get_app_settings,
    get_db,
    get_job_queue,
    get_model_manager,
    get_storage,
    require_api_key,
)
from app.api.schemas import JobDetail, JobListResponse, JobOptions, JobSummary
from app.core.config import Settings
from app.core.errors import AppError
from app.db.models import ApiKey
from app.models.manager import ModelManager
from app.pipeline.exporters import export_result
from app.pipeline.result_store import read_result_json
from app.queue.sqlite_queue import SQLiteJobQueue
from app.services.jobs import (
    create_direct_upload_job,
    delete_terminal_job,
    get_job_or_404,
    job_to_detail,
    job_to_summary,
    list_jobs,
    safe_export_filename,
)
from app.services.storage import StorageService

router = APIRouter(prefix="/jobs", tags=["jobs"])


def _parse_options(raw_options: str | None) -> JobOptions:
    if not raw_options or not raw_options.strip():
        return JobOptions()
    try:
        parsed = json.loads(raw_options)
    except json.JSONDecodeError as exc:
        raise AppError(
            "VALIDATION_ERROR",
            "Field 'options' must be valid JSON.",
            status_code=422,
            details={"fields": [{"loc": ["body", "options"], "message": str(exc)}]},
        ) from exc
    try:
        return JobOptions.model_validate(parsed)
    except ValidationError as exc:
        raise AppError(
            "VALIDATION_ERROR",
            "Invalid job options.",
            status_code=422,
            details={"fields": exc.errors()},
        ) from exc


@router.post("", response_model=JobSummary, status_code=202)
async def create_job_direct(
    request: Request,
    file: UploadFile = File(...),
    options: str | None = Form(default=None),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
    model_manager: ModelManager = Depends(get_model_manager),
) -> JobSummary:
    parsed_options = _parse_options(options)
    raw_cl = request.headers.get("content-length")
    content_length = int(raw_cl) if (raw_cl and raw_cl.isdigit()) else None

    job = await create_direct_upload_job(
        file=file,
        options=parsed_options,
        owner=owner,
        idempotency_key=idempotency_key,
        content_length=content_length,
        session=session,
        settings=settings,
        storage=storage,
        model_manager=model_manager,
    )
    return job_to_summary(job)


@router.get("", response_model=JobListResponse)
def list_jobs_endpoint(
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    status: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200),
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> JobListResponse:
    items, total = list_jobs(
        session=session,
        owner=owner,
        settings=settings,
        limit=limit,
        offset=offset,
        status=status,
        q=q,
    )
    return JobListResponse(items=[job_to_summary(j) for j in items], total=total)


@router.get("/{job_id}", response_model=JobDetail)
def get_job_detail(
    job_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    queue: SQLiteJobQueue = Depends(get_job_queue),
) -> JobDetail:
    job = get_job_or_404(session, job_id, owner, settings)
    return job_to_detail(job, queue)


@router.get("/{job_id}/result")
def get_job_result(
    job_id: str,
    include_words: bool = Query(default=True),
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> dict[str, Any]:
    job = get_job_or_404(session, job_id, owner, settings)
    if job.status != "completed" or not job.result_relpath:
        raise AppError(
            code="JOB_NOT_READY",
            message=f"Job '{job_id}' is not completed yet (status: {job.status}).",
            status_code=409,
        )
    result = read_result_json(storage.from_relpath(job.result_relpath))
    return result.to_dict(include_words=include_words)


@router.get("/{job_id}/export")
def export_job(
    job_id: str,
    format: str = Query(default="txt"),
    variant: str = Query(default="original"),
    include_speakers: bool = Query(default=False),
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> Response:
    job = get_job_or_404(session, job_id, owner, settings)
    if job.status != "completed" or not job.result_relpath:
        raise AppError(
            code="JOB_NOT_READY",
            message=f"Job '{job_id}' is not completed yet (status: {job.status}).",
            status_code=409,
        )
    result = read_result_json(storage.from_relpath(job.result_relpath))
    content, media_type = export_result(
        result=result,
        fmt=format,
        variant=variant,
        include_speakers=include_speakers,
        max_chars_per_line=settings.sub_max_chars_per_line,
        max_lines=settings.sub_max_lines,
        min_duration=settings.sub_min_duration,
        max_duration=settings.sub_max_duration,
    )
    filename = safe_export_filename(job.original_filename, format)
    return Response(
        content=content.encode("utf-8"),
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.delete("/{job_id}", status_code=204)
def delete_job(
    job_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> Response:
    job = get_job_or_404(session, job_id, owner, settings)
    delete_terminal_job(session, job, storage)
    return Response(status_code=204)
