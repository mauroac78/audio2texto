from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.deps import get_db, require_admin
from app.api.schemas import (
    ApiKeyCreateRequest,
    ApiKeyCreateResponse,
    ApiKeyInfo,
    ApiKeyListResponse,
    ApiKeyUpdateRequest,
    QueueStateResponse,
)
from app.core.errors import AppError
from app.core.security import (
    LastAdminError,
    create_api_key,
    list_api_keys,
    regenerate_api_key,
    rename_api_key,
    revoke_api_key,
    set_api_key_role,
)
from app.db.models import ApiKey
from app.services.app_settings import set_queue_paused

# The dependency on the router covers every route added here
router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_admin)])


def _key_info(record: ApiKey, current: ApiKey) -> ApiKeyInfo:
    return ApiKeyInfo(
        id=record.id,
        label=record.label,
        key_prefix=record.key_prefix,
        role=record.role,  # type: ignore[arg-type]
        is_active=record.is_active,
        is_current=record.id == current.id,
        created_at=record.created_at,
        last_used_at=record.last_used_at,
        revoked_at=record.revoked_at,
    )


def _key_not_found(key_id: str) -> AppError:
    return AppError("NOT_FOUND", f"Key '{key_id}' not found.", status_code=404)


def _last_admin() -> AppError:
    return AppError(
        "LAST_ADMIN",
        "This is the last active administrator key; make another one first.",
        status_code=409,
    )


@router.get("/keys", summary="Ver las claves", response_model=ApiKeyListResponse)
def list_keys(
    admin: ApiKey = Depends(require_admin), session: Session = Depends(get_db)
) -> ApiKeyListResponse:
    return ApiKeyListResponse(items=[_key_info(k, admin) for k in list_api_keys(session)])


@router.post("/keys", summary="Crear una clave", response_model=ApiKeyCreateResponse, status_code=201)
def create_key(
    body: ApiKeyCreateRequest,
    admin: ApiKey = Depends(require_admin),
    session: Session = Depends(get_db),
) -> ApiKeyCreateResponse:
    record, raw = create_api_key(session, label=body.label, role=body.role)
    return ApiKeyCreateResponse(key=_key_info(record, admin), api_key=raw)


@router.patch("/keys/{key_id}", summary="Cambiar el nombre o el rol de una clave", response_model=ApiKeyInfo)
def update_key(
    key_id: str,
    body: ApiKeyUpdateRequest,
    admin: ApiKey = Depends(require_admin),
    session: Session = Depends(get_db),
) -> ApiKeyInfo:
    record = session.get(ApiKey, key_id)
    try:
        # The role goes first: if it is refused, nothing has changed
        if body.role is not None:
            record = set_api_key_role(session, key_id, body.role, keep_an_admin=True)
    except LastAdminError as exc:
        raise _last_admin() from exc
    if body.label is not None:
        record = rename_api_key(session, key_id, body.label)
    if record is None:
        raise _key_not_found(key_id)
    return _key_info(record, admin)


@router.post("/keys/{key_id}/regenerate", summary="Cambiar una clave por otra nueva", response_model=ApiKeyCreateResponse)
def regenerate_key(
    key_id: str,
    admin: ApiKey = Depends(require_admin),
    session: Session = Depends(get_db),
) -> ApiKeyCreateResponse:
    """For a lost key: the old secret stops working and the new one is shown once."""
    record = session.get(ApiKey, key_id)
    if record is None:
        raise _key_not_found(key_id)
    if not record.is_active:
        raise AppError("KEY_REVOKED", "A revoked key cannot be used again.", status_code=409)
    raw = regenerate_api_key(session, record)
    return ApiKeyCreateResponse(key=_key_info(record, admin), api_key=raw)


@router.post("/keys/{key_id}/revoke", summary="Anular una clave", response_model=ApiKeyInfo)
def revoke_key(
    key_id: str,
    admin: ApiKey = Depends(require_admin),
    session: Session = Depends(get_db),
) -> ApiKeyInfo:
    try:
        found = revoke_api_key(session, key_id, keep_an_admin=True)
    except LastAdminError as exc:
        raise _last_admin() from exc
    if not found:
        raise _key_not_found(key_id)
    return _key_info(session.get_one(ApiKey, key_id), admin)


@router.post("/queue/pause", summary="Pausar el procesamiento", response_model=QueueStateResponse)
def pause_queue(session: Session = Depends(get_db)) -> QueueStateResponse:
    """No new job starts; the ones already running finish."""
    set_queue_paused(session, True)
    return QueueStateResponse(queue_paused=True)


@router.post("/queue/resume", summary="Reanudar el procesamiento", response_model=QueueStateResponse)
def resume_queue(session: Session = Depends(get_db)) -> QueueStateResponse:
    set_queue_paused(session, False)
    return QueueStateResponse(queue_paused=False)
