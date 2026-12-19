"""Add jobs.summary_brief.

Revision ID: 0005_job_summary_brief
Revises: 0004_admin_and_pause
Create Date: 2026-12-19
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0005_job_summary_brief"
down_revision = "0004_admin_and_pause"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Summaries written before this column fill it in the first time they are opened
    op.add_column("jobs", sa.Column("summary_brief", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("jobs", "summary_brief")
