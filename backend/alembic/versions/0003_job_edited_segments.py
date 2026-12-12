"""Add jobs.edited_segments.

Revision ID: 0003_job_edited_segments
Revises: 0002_job_favorite
Create Date: 2026-12-12
"""
from __future__ import annotations

import json
import logging

from alembic import context, op
import sqlalchemy as sa

revision = "0003_job_edited_segments"
down_revision = "0002_job_favorite"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "jobs",
        sa.Column("edited_segments", sa.Integer(), nullable=False, server_default="0"),
    )
    _backfill_edited_segments()


def _backfill_edited_segments() -> None:
    """Count the fragments already corrected by hand in each stored result.

    Best effort: a result that cannot be read keeps 0 and is fixed by its next edit.
    """
    try:
        offline = context.is_offline_mode()
    except NameError:  # run outside an alembic environment (tests)
        offline = False
    if offline:
        return  # generating SQL only: there are no results to read
    try:
        from app.core.config import get_settings

        data_dir = get_settings().resolved_data_dir
    except Exception:  # pragma: no cover - settings always load in the app image
        return
    bind = op.get_bind()
    rows = bind.execute(
        sa.text("SELECT id, result_relpath FROM jobs WHERE status = 'completed' AND result_relpath IS NOT NULL")
    ).fetchall()
    for job_id, relpath in rows:
        try:
            path = (data_dir / relpath).resolve()
            if data_dir not in path.parents:
                continue
            segments = json.loads(path.read_text(encoding="utf-8")).get("segments") or []
            count = sum(1 for seg in segments if isinstance(seg, dict) and seg.get("original"))
        except Exception as exc:
            logging.getLogger("alembic").warning("edited_segments backfill skipped job %s: %s", job_id, exc)
            continue
        if count:
            bind.execute(
                sa.text("UPDATE jobs SET edited_segments = :n WHERE id = :id"),
                {"n": count, "id": job_id},
            )


def downgrade() -> None:
    op.drop_column("jobs", "edited_segments")
