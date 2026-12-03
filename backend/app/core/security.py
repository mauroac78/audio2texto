from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import ApiKey

API_KEY_PREFIX = "a2t_"
LAST_USED_THROTTLE = timedelta(minutes=5)


def hash_api_key(raw_key: str) -> str:
    return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()


def generate_api_key() -> tuple[str, str, str]:
    raw_key = f"{API_KEY_PREFIX}{secrets.token_urlsafe(32)}"
    return raw_key, hash_api_key(raw_key), raw_key[:8]


def create_api_key(
    session: Session, label: str, raw_key: str | None = None
) -> tuple[ApiKey, str]:
    if raw_key is None:
        raw_key, key_hash, key_prefix = generate_api_key()
    else:
        key_hash = hash_api_key(raw_key)
        key_prefix = raw_key[:8]

    record = ApiKey(
        id=str(uuid.uuid4()),
        label=label,
        key_hash=key_hash,
        key_prefix=key_prefix,
        is_active=True,
    )
    session.add(record)
    session.commit()
    session.refresh(record)
    return record, raw_key


def list_api_keys(session: Session) -> list[ApiKey]:
    return list(session.scalars(select(ApiKey).order_by(ApiKey.created_at.asc())).all())


def revoke_api_key(session: Session, key_id: str) -> bool:
    record = session.get(ApiKey, key_id)
    if record is None:
        return False
    if record.is_active:
        record.is_active = False
        record.revoked_at = datetime.now(timezone.utc)
        session.commit()
    return True


def verify_api_key(
    session: Session, raw_key: str | None, now: datetime | None = None
) -> ApiKey | None:
    if not raw_key:
        return None
    key_hash = hash_api_key(raw_key)
    record = session.scalar(
        select(ApiKey).where(ApiKey.key_hash == key_hash, ApiKey.is_active.is_(True))
    )
    if record is None:
        return None

    current = now or datetime.now(timezone.utc)
    last_used = record.last_used_at
    if last_used is not None and last_used.tzinfo is None:
        last_used = last_used.replace(tzinfo=timezone.utc)

    if last_used is None or (current - last_used) >= LAST_USED_THROTTLE:
        record.last_used_at = current
        session.commit()
    return record


def bootstrap_api_key_if_empty(session: Session, settings: Settings) -> str | None:
    existing = session.scalar(select(ApiKey.id).where(ApiKey.is_active.is_(True)).limit(1))
    if existing is not None:
        return None
    _, raw = create_api_key(session, label="bootstrap", raw_key=settings.bootstrap_api_key)
    return raw
