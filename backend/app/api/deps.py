from __future__ import annotations

from collections.abc import Generator

from fastapi import Depends, Request, Security
from fastapi.security import APIKeyHeader
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.security import verify_api_key
from app.db.models import ApiKey
from app.models.manager import ModelManager
from app.queue.base import JobQueue
from app.services.storage import StorageService


def get_app_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_db(request: Request) -> Generator[Session, None, None]:
    session = request.app.state.session_factory()
    try:
        yield session
    finally:
        session.close()


def get_model_manager(request: Request) -> ModelManager:
    return request.app.state.model_manager


def get_storage(request: Request) -> StorageService:
    return request.app.state.storage


def get_job_queue(request: Request) -> JobQueue:
    return request.app.state.job_queue


# Declared as a security scheme so /docs asks for the key once, with «Authorize»
api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False, description="Clave de acceso (a2t_…)")


def require_api_key(
    x_api_key: str | None = Security(api_key_header),
    session: Session = Depends(get_db),
) -> ApiKey:
    record = verify_api_key(session, x_api_key)
    if record is None:
        raise AppError(
            code="UNAUTHORIZED",
            message="Missing, invalid, or revoked X-API-Key.",
            status_code=401,
        )
    return record


def require_admin(key: ApiKey = Depends(require_api_key)) -> ApiKey:
    if not key.is_admin:
        raise AppError("FORBIDDEN", "This action needs an administrator key.", status_code=403)
    return key
