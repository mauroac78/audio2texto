from __future__ import annotations

from fastapi import APIRouter, Depends

from app.api.deps import require_api_key
from app.api.schemas import AuthVerifyResponse
from app.db.models import ApiKey

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/verify", summary="Comprobar una clave", response_model=AuthVerifyResponse)
def verify_auth(api_key: ApiKey = Depends(require_api_key)) -> AuthVerifyResponse:
    return AuthVerifyResponse(valid=True, label=api_key.label)
