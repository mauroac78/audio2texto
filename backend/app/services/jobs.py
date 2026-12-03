from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import re
import uuid
from pathlib import Path
from typing import Any

from fastapi import UploadFile
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.schemas import JobDetail, JobErrorInfo, JobOptions, JobSummary
from app.core.config import ALLOWED_EXTENSIONS, Settings
from app.core.errors import AppError
from app.db.models import ACTIVE_JOB_STATUSES, ApiKey, IdempotencyKey, Job, TERMINAL_JOB_STATUSES
from app.models.manager import ModelManager
from app.queue.sqlite_queue import SQLiteJobQueue
from app.services.hashing import compute_quick_hash_v1
from app.services.storage import StorageService

_CHUNK_READ_BYTES = 1_048_576
_SAFE_STEM_RE = re.compile(r"[^A-Za-z0-9._-]+")


def safe_export_filename(original_filename: str, fmt: str) -> str:
    stem = Path(original_filename).stem or "transcript"
    cleaned = _SAFE_STEM_RE.sub("_", stem).strip("._") or "transcript"
    return f"{cleaned[:100]}.{fmt.lower()}"


def validate_extension(filename: str) -> str:
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise AppError(
            code="UNSUPPORTED_EXTENSION",
            message=f"File extension '{ext or '(none)'}' is not supported.",
            status_code=400,
            details={"extension": ext, "allowed": sorted(ALLOWED_EXTENSIONS)},
        )
    return ext


def validate_job_options(
    options: JobOptions,
    model_manager: ModelManager,
) -> dict[str, Any]:
    model_manager.ensure_whisper_model_allowed(options.model_size)
    capabilities = model_manager.get_capabilities()
    if options.enable_diarization and not capabilities["diarization"]:
        raise AppError(
            code="DIARIZATION_UNAVAILABLE",
            message="Speaker diarization is not available on this server.",
            status_code=400,
        )
    data = options.model_dump()
    if data.get("hotwords") is not None:
        data["hotwords"] = " ".join(data["hotwords"])
    return data


def job_to_summary(job: Job) -> JobSummary:
    return JobSummary(
        id=job.id,
        status=job.status,
        stage=job.stage,
        progress_pct=job.progress_pct,
        original_filename=job.original_filename,
        media_type=job.media_type,
        created_at=job.created_at,
        updated_at=job.updated_at,
    )


def job_to_detail(job: Job, queue: SQLiteJobQueue) -> JobDetail:
    error_info = None
    if job.error_code:
        error_info = JobErrorInfo(code=job.error_code, message=job.error_message or "")
    qpos = queue.queue_position(job.id) if job.status == "queued" else None
    return JobDetail(
        id=job.id,
        status=job.status,
        stage=job.stage,
        progress_pct=job.progress_pct,
        original_filename=job.original_filename,
        media_type=job.media_type,
        created_at=job.created_at,
        updated_at=job.updated_at,
        options=dict(job.options or {}),
        file_size_bytes=job.file_size_bytes,
        duration_seconds=job.duration_seconds,
        detected_language=job.detected_language,
        language_probability=job.language_probability,
        queue_position=qpos,
        eta_seconds=None,
        attempts=job.attempts,
        engine=job.engine,
        metrics=job.metrics,
        warnings=list(job.warnings or []),
        error=error_info,
        started_at=job.started_at,
        completed_at=job.completed_at,
        input_sha256=job.input_sha256,
        reuse=None,
        depends_on_job_id=job.depends_on_job_id,
        has_playback=bool(job.playback_relpath),
    )


async def create_direct_upload_job(
    *,
    file: UploadFile,
    options: JobOptions,
    owner: ApiKey,
    idempotency_key: str | None,
    content_length: int | None,
    session: Session,
    settings: Settings,
    storage: StorageService,
    model_manager: ModelManager,
) -> Job:
    original_filename = Path(file.filename or "upload.bin").name or "upload.bin"
    ext = validate_extension(original_filename)
    validated_options = validate_job_options(options, model_manager)

    # Pre-check Content-Length against direct upload limit (with small multipart overhead margin)
    if content_length is not None and content_length > settings.max_direct_upload_bytes + 131_072:
        raise AppError(
            code="USE_CHUNKED_UPLOAD",
            message=(
                f"Direct upload limit is {settings.max_direct_upload_bytes} bytes; "
                "use POST /api/v1/uploads for larger files."
            ),
            status_code=413,
            details={"max_direct_upload_bytes": settings.max_direct_upload_bytes},
        )

    storage.ensure_dirs()
    storage.check_free_space(content_length or settings.max_direct_upload_bytes)

    job_id = str(uuid.uuid4())
    dest_path = storage.job_input_path(job_id, ext)
    hasher = hashlib.sha256()
    bytes_written = 0

    try:
        with dest_path.open("wb") as out:
            while True:
                chunk = await file.read(_CHUNK_READ_BYTES)
                if not chunk:
                    break
                bytes_written += len(chunk)
                if bytes_written > settings.max_direct_upload_bytes:
                    raise AppError(
                        code="USE_CHUNKED_UPLOAD",
                        message=(
                            f"File exceeds direct upload limit ({settings.max_direct_upload_bytes} bytes); "
                            "use POST /api/v1/uploads."
                        ),
                        status_code=413,
                        details={"max_direct_upload_bytes": settings.max_direct_upload_bytes},
                    )
                out.write(chunk)
                hasher.update(chunk)
    except Exception:
        storage.delete_job_dir(job_id)
        raise

    if bytes_written == 0:
        storage.delete_job_dir(job_id)
        raise AppError("VALIDATION_ERROR", "Uploaded file is empty.", status_code=422)

    input_sha256 = hasher.hexdigest()
    input_quick_hash = compute_quick_hash_v1(dest_path)

    if idempotency_key:
        canonical = json.dumps(
            {
                "filename": original_filename,
                "sha256": input_sha256,
                "options": validated_options,
            },
            sort_keys=True,
        )
        req_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        existing_idem = session.get(IdempotencyKey, (idempotency_key, owner.id))
        if existing_idem is not None:
            storage.delete_job_dir(job_id)
            if existing_idem.request_hash != req_hash:
                raise AppError(
                    code="IDEMPOTENCY_CONFLICT",
                    message="Idempotency-Key was already used with a different request payload.",
                    status_code=409,
                )
            existing_job = session.get(Job, existing_idem.job_id)
            if existing_job is not None:
                return existing_job

    job = Job(
        id=job_id,
        status="queued",
        stage=None,
        progress_pct=0,
        owner_key_id=owner.id,
        upload_source="direct",
        original_filename=original_filename,
        file_size_bytes=bytes_written,
        options=validated_options,
        input_relpath=storage.to_relpath(dest_path),
        input_size_bytes=bytes_written,
        input_quick_hash=input_quick_hash,
        input_sha256=input_sha256,
        reuse_mode=options.reuse,
    )
    session.add(job)
    if idempotency_key:
        session.flush()
        session.add(
            IdempotencyKey(
                key=idempotency_key,
                owner_key_id=owner.id,
                request_hash=req_hash,
                job_id=job_id,
            )
        )
    session.commit()
    session.refresh(job)
    return job


def list_jobs(
    session: Session,
    owner: ApiKey,
    settings: Settings,
    limit: int = 20,
    offset: int = 0,
    status: str | None = None,
    q: str | None = None,
) -> tuple[list[Job], int]:
    base = select(Job)
    count_q = select(func.count(Job.id))

    if settings.scope_jobs_by_key:
        base = base.where(Job.owner_key_id == owner.id)
        count_q = count_q.where(Job.owner_key_id == owner.id)
    if status:
        base = base.where(Job.status == status)
        count_q = count_q.where(Job.status == status)
    if q:
        pattern = f"%{q}%"
        base = base.where(Job.original_filename.ilike(pattern))
        count_q = count_q.where(Job.original_filename.ilike(pattern))

    total = int(session.scalar(count_q) or 0)
    items = list(
        session.scalars(base.order_by(Job.created_at.desc()).offset(offset).limit(limit)).all()
    )
    return items, total


def get_job_or_404(session: Session, job_id: str, owner: ApiKey, settings: Settings) -> Job:
    job = session.get(Job, job_id)
    if job is None:
        raise AppError("NOT_FOUND", f"Job '{job_id}' not found.", status_code=404)
    if settings.scope_jobs_by_key and job.owner_key_id != owner.id:
        raise AppError("NOT_FOUND", f"Job '{job_id}' not found.", status_code=404)
    return job


def delete_terminal_job(
    session: Session,
    job: Job,
    storage: StorageService,
) -> None:
    if job.status in ACTIVE_JOB_STATUSES:
        raise AppError(
            code="JOB_ACTIVE",
            message="Active jobs cannot be deleted; cancel the job first.",
            status_code=409,
        )
    storage.delete_job_dir(job.id)
    session.delete(job)
    session.commit()


def cancel_job(
    session: Session,
    job: Job,
    storage: StorageService,
) -> Job:
    if job.status in TERMINAL_JOB_STATUSES:
        raise AppError(
            code="JOB_NOT_CANCELLABLE",
            message=f"Job '{job.id}' cannot be cancelled in status '{job.status}'.",
            status_code=409,
        )
    now = datetime.now(timezone.utc)
    if job.status == "queued":
        storage.cleanup_work_dir(job.id)
        job.status = "cancelled"
        job.cancel_requested = True
        job.lease_expires_at = None
        job.completed_at = now
    elif job.status in {"running", "cancelling"}:
        job.status = "cancelling"
        job.cancel_requested = True
    job.updated_at = now
    session.commit()
    session.refresh(job)
    return job


def retry_job(
    session: Session,
    job: Job,
    storage: StorageService,
) -> Job:
    if job.status in ACTIVE_JOB_STATUSES:
        raise AppError(
            code="JOB_ACTIVE",
            message="Active job cannot be retried while running or queued.",
            status_code=409,
        )
    if job.status == "completed":
        raise AppError(
            code="JOB_NOT_RETRYABLE",
            message="Completed jobs cannot be retried.",
            status_code=409,
        )
    input_exists = False
    if job.input_relpath:
        try:
            input_exists = storage.from_relpath(job.input_relpath).exists()
        except ValueError:
            input_exists = False
    if not input_exists:
        raise AppError(
            code="MEDIA_NOT_AVAILABLE",
            message="Original media file is no longer available on disk for retry.",
            status_code=409,
        )

    storage.cleanup_work_dir(job.id)
    now = datetime.now(timezone.utc)
    job.status = "queued"
    job.stage = None
    job.progress_pct = 0
    job.cancel_requested = False
    job.attempts = 0
    job.worker_id = None
    job.lease_expires_at = None
    job.error_code = None
    job.error_message = None
    job.started_at = None
    job.completed_at = None
    job.updated_at = now
    session.commit()
    session.refresh(job)
    return job
