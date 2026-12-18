from __future__ import annotations

from sqlalchemy.orm import Session

from app.db.models import AppSetting

# claim_next reads this row directly in SQL: keep the key and the "true" value in step with it
QUEUE_PAUSED = "queue_paused"


def is_queue_paused(session: Session) -> bool:
    row = session.get(AppSetting, QUEUE_PAUSED)
    return row is not None and row.value == "true"


def set_queue_paused(session: Session, paused: bool) -> None:
    session.merge(AppSetting(key=QUEUE_PAUSED, value="true" if paused else "false"))
    session.commit()
