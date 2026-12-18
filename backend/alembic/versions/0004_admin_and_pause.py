"""Add api_keys.role, jobs.is_paused and app_settings.

Revision ID: 0004_admin_and_pause
Revises: 0003_job_edited_segments
Create Date: 2026-12-17
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0004_admin_and_pause"
down_revision = "0003_job_edited_segments"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "api_keys",
        sa.Column("role", sa.String(16), nullable=False, server_default="user"),
    )
    op.add_column(
        "jobs",
        sa.Column("is_paused", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_table(
        "app_settings",
        sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("value", sa.String(255), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("app_settings")
    op.drop_column("jobs", "is_paused")
    op.drop_column("api_keys", "role")
