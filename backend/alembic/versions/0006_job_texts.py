"""Add job_texts: the copy of each transcript that the search looks in.

Revision ID: 0006_job_texts
Revises: 0005_job_summary_brief
Create Date: 2026-12-19
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0006_job_texts"
down_revision = "0005_job_summary_brief"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Filled in by the periodic maintenance for the jobs that already exist
    op.create_table(
        "job_texts",
        sa.Column("job_id", sa.String(36), sa.ForeignKey("jobs.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("folded", sa.Text(), nullable=False),
        sa.Column("lines", sa.JSON(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("job_texts")
