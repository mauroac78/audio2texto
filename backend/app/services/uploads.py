from __future__ import annotations

import hashlib
import os
import shutil
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy.orm import Session

from app.api.schemas import UploadCreateRequest
from app.core.config import Settings
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import ApiKey, Job, UploadSession
from app.models.manager import ModelManager
from app.services.dedup import lookup_dedup
from app.services.hashing import compute_quick_hash_v1, compute_sha256_file
from app.services.jobs import (
    create_job_with_dedup,
    validate_extension,
    validate_job_options,
)
from app.services.storage import StorageService

logger = get_logger("app.services.uploads")

_LOCK_REGISTRY_GUARD = threading.Lock()
_UPLOAD_LOCKS: dict[str, threading.Lock] = {}


def get_upload_lock(upload_id: str) -> threading.Lock:
    with _LOCK_REGISTRY_GUARD:
        lock = _UPLOAD_LOCKS.get(upload_id)
        if lock is None:
            lock = threading.Lock()
            _UPLOAD_LOCKS[upload_id] = lock
        return lock


def _drop_upload_lock(upload_id: str) -> None:
    with _LOCK_REGISTRY_GUARD:
        _UPLOAD_LOCKS.pop(upload_id, None)


def _as_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _expire_if_needed(session: Session, up: UploadSession, storage: StorageService) -> bool:
    if up.status == "uploading" and _as_utc(up.expires_at) < datetime.now(timezone.utc):
        try:
            storage.from_relpath(up.temp_relpath).unlink(missing_ok=True)
        except ValueError:
            pass
        up.status = "expired"
        up.hash_state = None
        up.updated_at = datetime.now(timezone.utc)
        session.commit()
        return True
    return up.status == "expired"


def _match_received_to_disk(session: Session, up: UploadSession, storage: StorageService) -> None:
    """Count only the bytes really on disk, so the browser resumes from there.

    On Modal the web's disk does not outlive its container: if it restarts mid-upload the part
    is gone while the database still counts it, and writing on would leave a hole of zeros.
    """
    if up.status != "uploading" or up.received_bytes == 0:
        return
    try:
        part_path = storage.from_relpath(up.temp_relpath)
    except ValueError:
        return
    on_disk = part_path.stat().st_size if part_path.exists() else 0
    if on_disk < up.received_bytes:
        logger.warning(
            "Upload part lost bytes; resuming from what is on disk",
            extra={"upload_id": up.id, "event": "UPLOAD_PART_SHRUNK"},
        )
        up.received_bytes = on_disk
        up.updated_at = datetime.now(timezone.utc)
        session.commit()


def get_upload_session_or_404(
    session: Session, upload_id: str, owner: ApiKey, settings: Settings, storage: StorageService
) -> UploadSession:
    up = session.get(UploadSession, upload_id)
    if up is None:
        raise AppError("NOT_FOUND", f"Upload session '{upload_id}' not found.", status_code=404)
    if settings.scope_jobs_by_key and up.owner_key_id != owner.id:
        raise AppError("NOT_FOUND", f"Upload session '{upload_id}' not found.", status_code=404)
    _expire_if_needed(session, up, storage)
    _match_received_to_disk(session, up, storage)
    return up


def create_upload_session(
    *,
    req: UploadCreateRequest,
    owner: ApiKey,
    session: Session,
    settings: Settings,
    storage: StorageService,
    model_manager: ModelManager,
) -> tuple[UploadSession | None, dict | None]:
    original_filename = Path(req.filename).name or "upload.bin"
    validate_extension(original_filename)
    validated_options = validate_job_options(req.options, model_manager)

    if req.total_size > settings.max_upload_size_bytes:
        raise AppError(
            code="FILE_TOO_LARGE",
            message=f"Upload exceeds max size ({settings.max_upload_size_bytes} bytes).",
            status_code=413,
            details={"max_upload_size_bytes": settings.max_upload_size_bytes},
        )

    storage.ensure_dirs()
    storage.check_free_space(req.total_size)

    # Early dedup check if client supplied full sha256 (§4.2)
    if req.sha256 and settings.dedup_enabled and req.options.reuse == "auto":
        dedup_res = lookup_dedup(
            session=session,
            owner=owner,
            settings=settings,
            storage=storage,
            size=req.total_size,
            quick_hash=req.quick_hash or "",
            sha256=req.sha256,
            options=validated_options,
        )
        if dedup_res.get("match") == "confirmed" and not dedup_res.get("missing_layers"):
            return None, dedup_res

    upload_id = str(uuid.uuid4())
    part_path = storage.upload_part_path(upload_id)
    part_path.touch()

    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(hours=settings.upload_session_ttl_hours)

    up = UploadSession(
        id=upload_id,
        owner_key_id=owner.id,
        filename=original_filename,
        total_size_bytes=req.total_size,
        received_bytes=0,
        chunk_size_bytes=settings.upload_chunk_size_bytes,
        options=validated_options,
        temp_relpath=storage.to_relpath(part_path),
        status="uploading",
        quick_hash=req.quick_hash,
        client_sha256=req.sha256.lower() if req.sha256 else None,
        created_at=now,
        updated_at=now,
        expires_at=expires_at,
    )
    session.add(up)
    session.commit()
    session.refresh(up)
    return up, None


def append_upload_chunk(
    *,
    upload_id: str,
    offset: int,
    chunk_bytes: bytes,
    chunk_sha256: str | None,
    owner: ApiKey,
    session: Session,
    settings: Settings,
    storage: StorageService,
) -> tuple[int, int]:
    lock = get_upload_lock(upload_id)
    if not lock.acquire(blocking=False):
        raise AppError(
            code="UPLOAD_BUSY",
            message="Another chunk upload is currently in progress for this session.",
            status_code=409,
        )
    try:
        up = get_upload_session_or_404(session, upload_id, owner, settings, storage)
        if up.status == "expired":
            raise AppError(
                code="UPLOAD_EXPIRED",
                message="Upload session has expired.",
                status_code=409,
            )
        if up.status != "uploading":
            raise AppError(
                code="CONFLICT",
                message=f"Upload session is '{up.status}' and cannot accept chunks.",
                status_code=409,
            )

        max_chunk = up.chunk_size_bytes * 2
        if len(chunk_bytes) > max_chunk:
            raise AppError(
                code="CHUNK_TOO_LARGE",
                message=f"Chunk size {len(chunk_bytes)} exceeds limit ({max_chunk} bytes).",
                status_code=413,
                details={"max_chunk_size": max_chunk},
            )
        if offset < 0 or offset + len(chunk_bytes) > up.total_size_bytes:
            raise AppError(
                code="VALIDATION_ERROR",
                message="Chunk offset + size exceeds declared total_size.",
                status_code=400,
                details={"total_size": up.total_size_bytes, "offset": offset, "length": len(chunk_bytes)},
            )

        if chunk_sha256 is not None:
            actual_chunk_hash = hashlib.sha256(chunk_bytes).hexdigest()
            if actual_chunk_hash != chunk_sha256.strip().lower():
                raise AppError(
                    code="CHUNK_CHECKSUM_MISMATCH",
                    message="X-Chunk-SHA256 does not match chunk payload.",
                    status_code=400,
                )

        part_path = storage.from_relpath(up.temp_relpath)

        # Idempotent replay of an already-received chunk
        if offset + len(chunk_bytes) <= up.received_bytes:
            return up.received_bytes, up.received_bytes

        if offset != up.received_bytes:
            raise AppError(
                code="OFFSET_MISMATCH",
                message=f"Expected offset {up.received_bytes}, got {offset}.",
                status_code=409,
                details={"expected_offset": up.received_bytes},
            )

        part_path.parent.mkdir(parents=True, exist_ok=True)
        mode = "r+b" if part_path.exists() else "wb"
        with part_path.open(mode) as fh:
            fh.truncate(up.received_bytes)
            fh.seek(up.received_bytes)
            fh.write(chunk_bytes)
            fh.flush()
            os.fsync(fh.fileno())

        now = datetime.now(timezone.utc)
        up.received_bytes += len(chunk_bytes)
        up.expires_at = now + timedelta(hours=settings.upload_session_ttl_hours)
        up.updated_at = now
        session.commit()
        return up.received_bytes, up.received_bytes
    finally:
        lock.release()


def abort_upload_session(
    *,
    upload_id: str,
    owner: ApiKey,
    session: Session,
    settings: Settings,
    storage: StorageService,
) -> None:
    up = get_upload_session_or_404(session, upload_id, owner, settings, storage)
    if up.status == "completed":
        raise AppError(
            code="CONFLICT",
            message="Completed upload session cannot be aborted.",
            status_code=409,
        )
    try:
        storage.from_relpath(up.temp_relpath).unlink(missing_ok=True)
    except ValueError:
        pass
    up.status = "aborted"
    up.hash_state = None
    up.updated_at = datetime.now(timezone.utc)
    session.commit()
    _drop_upload_lock(upload_id)


def complete_upload_session(
    *,
    upload_id: str,
    owner: ApiKey,
    session: Session,
    settings: Settings,
    storage: StorageService,
) -> tuple[Job, bool]:
    up = get_upload_session_or_404(session, upload_id, owner, settings, storage)
    if up.status == "completed" and up.job_id:
        existing_job = session.get(Job, up.job_id)
        if existing_job is not None:
            return existing_job, False
    if up.status == "expired":
        raise AppError("UPLOAD_EXPIRED", "Upload session has expired.", status_code=409)
    if up.status != "uploading":
        raise AppError("CONFLICT", f"Upload session is '{up.status}'.", status_code=409)

    if up.received_bytes != up.total_size_bytes:
        raise AppError(
            code="UPLOAD_SIZE_MISMATCH",
            message=f"Received {up.received_bytes} of {up.total_size_bytes} bytes.",
            status_code=400,
            details={"received_bytes": up.received_bytes, "total_size": up.total_size_bytes},
        )

    part_path = storage.from_relpath(up.temp_relpath)
    if not part_path.exists() or part_path.stat().st_size != up.total_size_bytes:
        raise AppError(
            code="UPLOAD_SIZE_MISMATCH",
            message="Temporary uploaded file size mismatch.",
            status_code=400,
        )

    server_sha256 = compute_sha256_file(part_path)
    if up.client_sha256 and up.client_sha256 != server_sha256:
        raise AppError(
            code="CHUNK_CHECKSUM_MISMATCH",
            message="Uploaded file SHA-256 does not match client-declared sha256.",
            status_code=400,
            details={"expected": up.client_sha256, "actual": server_sha256},
        )

    server_quick_hash = compute_quick_hash_v1(part_path)
    if up.quick_hash and up.quick_hash != server_quick_hash:
        logger.warning(
            "Client quick_hash differs from server quick_hash",
            extra={"upload_id": upload_id, "event": "CLIENT_QUICK_HASH_MISMATCH"},
        )

    ext = Path(up.filename).suffix.lower() or ".bin"
    job_id = str(uuid.uuid4())
    dest_path = storage.job_input_path(job_id, ext)
    shutil.move(str(part_path), str(dest_path))

    reuse_mode = str((up.options or {}).get("reuse", "auto"))
    job, is_dup_active = create_job_with_dedup(
        job_id=job_id,
        original_filename=up.filename,
        file_size_bytes=up.total_size_bytes,
        input_relpath=storage.to_relpath(dest_path),
        input_quick_hash=server_quick_hash,
        input_sha256=server_sha256,
        upload_source="chunked",
        validated_options=dict(up.options or {}),
        reuse_mode=reuse_mode if reuse_mode in {"auto", "force"} else "auto",
        owner=owner,
        session=session,
        settings=settings,
        storage=storage,
    )
    # The input reaches the Volume before the database says the job can be processed
    storage.publish_job(job_id)
    session.flush()
    up.status = "completed"
    up.job_id = job.id
    up.hash_state = None
    up.updated_at = datetime.now(timezone.utc)
    session.commit()
    session.refresh(job)
    _drop_upload_lock(upload_id)
    return job, is_dup_active
