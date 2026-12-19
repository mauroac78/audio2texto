from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter, Depends, Header, Request, Response, WebSocket, WebSocketDisconnect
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
from app.core.security import verify_api_key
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
    open_parallel_upload,
    save_parallel_progress,
    write_upload_block,
)

router = APIRouter(prefix="/uploads", tags=["uploads"])


@router.post("", summary="Empezar una subida por partes", status_code=201)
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


@router.get("/{upload_id}", summary="Ver hasta dónde llegó una subida", response_model=UploadStatusResponse)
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


@router.patch("/{upload_id}", summary="Mandar una parte", response_model=UploadPatchResponse)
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


@router.delete("/{upload_id}", summary="Cancelar una subida", status_code=204)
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


@router.post("/{upload_id}/complete", summary="Terminar la subida y crear el trabajo", response_model=JobSummary, status_code=202)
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


# The key comes first, and a connection that stays silent gives its place back
_WS_HELLO_SECONDS = 15
_WS_IDLE_SECONDS = 120
_WS_OFFSET_BYTES = 8


@router.websocket("/{upload_id}/blocks")
async def upload_blocks_socket(websocket: WebSocket, upload_id: str) -> None:
    """One of the connections that send an upload in blocks, in any order.

    Browser: ``{"api_key": ...}``; server: ``{"state_id", "missing": [[start, end], ...]}``. Then
    each binary message is the offset (8 bytes, big-endian) and the data, answered ``{"ack": offset}``.
    The key goes in a message because browsers cannot set headers here and a URL ends up in logs.
    """
    state_of_app = websocket.app.state
    settings: Settings = state_of_app.settings
    storage: StorageService = state_of_app.storage
    if settings.upload_channels < 1:
        await websocket.close(code=1008)  # before accepting: the browser sees a refused connection
        return

    def open_upload(raw_key: object):
        with state_of_app.session_factory() as session:
            owner = verify_api_key(session, raw_key if isinstance(raw_key, str) else None)
            if owner is None:
                raise AppError("UNAUTHORIZED", "Missing, invalid, or revoked API key.", status_code=401)
            return open_parallel_upload(
                upload_id=upload_id, owner=owner, session=session, settings=settings, storage=storage
            )

    def save_progress() -> None:
        with state_of_app.session_factory() as session:
            save_parallel_progress(upload, session=session, settings=settings)

    await websocket.accept()
    upload = None
    try:
        try:
            hello = json.loads(await asyncio.wait_for(websocket.receive_text(), _WS_HELLO_SECONDS))
        except (ValueError, KeyError, TypeError) as exc:
            raise AppError("VALIDATION_ERROR", "The first message must carry the key.", status_code=400) from exc
        raw_key = hello.get("api_key") if isinstance(hello, dict) else None
        upload, missing = await run_in_threadpool(open_upload, raw_key)
        await websocket.send_json({"state_id": upload.state_id, "missing": missing})
        while True:
            try:
                message = await asyncio.wait_for(websocket.receive_bytes(), _WS_IDLE_SECONDS)
            except KeyError:
                message = None
            if not message:
                raise AppError("VALIDATION_ERROR", "Blocks must be binary messages.", status_code=400)
            offset = int.from_bytes(message[:_WS_OFFSET_BYTES], "big")
            if await run_in_threadpool(write_upload_block, upload, offset, message[_WS_OFFSET_BYTES:]):
                await run_in_threadpool(save_progress)
            await websocket.send_json({"ack": offset})
    except WebSocketDisconnect:
        pass
    except asyncio.TimeoutError:
        await _close_socket(websocket, 1001)
    except AppError as exc:
        try:
            await websocket.send_json({**exc.to_payload(), "status": exc.status_code})
        except (WebSocketDisconnect, RuntimeError):
            pass
        await _close_socket(websocket, 1008)
    finally:
        if upload is not None:
            await run_in_threadpool(save_progress)


async def _close_socket(websocket: WebSocket, code: int) -> None:
    try:
        await websocket.close(code=code)
    except (WebSocketDisconnect, RuntimeError):
        pass  # the browser had already gone
