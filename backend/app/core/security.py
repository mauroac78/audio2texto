from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import API_KEY_ROLES, ApiKey

API_KEY_PREFIX = "a2t_"
LAST_USED_THROTTLE = timedelta(minutes=5)


class LastAdminError(Exception):
    """The change would leave the server without an active administrator."""


def hash_api_key(raw_key: str) -> str:
    return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()


def generate_api_key() -> tuple[str, str, str]:
    raw_key = f"{API_KEY_PREFIX}{secrets.token_urlsafe(32)}"
    return raw_key, hash_api_key(raw_key), raw_key[:8]


def create_api_key(
    session: Session, label: str, raw_key: str | None = None, role: str | None = None
) -> tuple[ApiKey, str]:
    """Without an explicit role, the first active key is the administrator's and the rest are users'."""
    if role is None:
        role = "user" if _has_active_key(session) else "admin"
    _check_role(role)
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
        role=role,
    )
    session.add(record)
    session.commit()
    session.refresh(record)
    return record, raw_key


def list_api_keys(session: Session) -> list[ApiKey]:
    return list(session.scalars(select(ApiKey).order_by(ApiKey.created_at.asc())).all())


def _has_active_key(session: Session) -> bool:
    return session.scalar(select(ApiKey.id).where(ApiKey.is_active.is_(True)).limit(1)) is not None


def _check_role(role: str) -> None:
    if role not in API_KEY_ROLES:
        raise ValueError(f"Unknown role '{role}'.")


def active_admin_ids(session: Session) -> list[str]:
    # The lock makes two administrators who remove each other at once go one after the other (PostgreSQL)
    stmt = (
        select(ApiKey)
        .where(ApiKey.is_active.is_(True), ApiKey.role == "admin")
        .order_by(ApiKey.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return [k.id for k in session.scalars(stmt).all()]


def _refuse_if_last_admin(session: Session, key_id: str) -> None:
    if active_admin_ids(session) == [key_id]:
        raise LastAdminError


def rename_api_key(session: Session, key_id: str, label: str) -> ApiKey | None:
    record = session.get(ApiKey, key_id)
    if record is not None:
        record.label = label
        session.commit()
    return record


def regenerate_api_key(session: Session, record: ApiKey) -> str:
    """Give the same person a new secret: the old one stops working, the jobs stay with them."""
    raw_key, record.key_hash, record.key_prefix = generate_api_key()
    record.last_used_at = None  # so the list tells whether the new one has been used
    session.commit()
    return raw_key


def set_api_key_role(
    session: Session, key_id: str, role: str, *, keep_an_admin: bool = False
) -> ApiKey | None:
    _check_role(role)
    record = session.get(ApiKey, key_id)
    if record is None:
        return None
    if keep_an_admin and role != "admin":
        _refuse_if_last_admin(session, key_id)
    record.role = role
    session.commit()
    return record


def revoke_api_key(session: Session, key_id: str, *, keep_an_admin: bool = False) -> bool:
    record = session.get(ApiKey, key_id)
    if record is None:
        return False
    if keep_an_admin:
        _refuse_if_last_admin(session, key_id)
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
    if _has_active_key(session):
        return None
    _, raw = create_api_key(session, label="bootstrap", raw_key=settings.bootstrap_api_key)
    return raw
