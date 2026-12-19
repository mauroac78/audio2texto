from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    LargeBinary,
    String,
    Text,
    false,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


JOB_STATUSES = ("queued", "running", "cancelling", "completed", "failed", "cancelled")
JOB_STAGES = (
    "extracting_audio",
    "transcribing",
    "diarizing",
    "translating",
    "finalizing",
)
API_KEY_ROLES = ("user", "admin")
TERMINAL_JOB_STATUSES = frozenset({"completed", "failed", "cancelled"})
ACTIVE_JOB_STATUSES = frozenset({"queued", "running", "cancelling"})


class ApiKey(Base):
    __tablename__ = "api_keys"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    label: Mapped[str] = mapped_column(String(120), nullable=False)
    key_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    key_prefix: Mapped[str] = mapped_column(String(16), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False, default="user", server_default="user")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"


class AppSetting(Base):
    """Server-wide switches that the administrator changes while the app runs."""

    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[str] = mapped_column(String(255), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )


class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued','running','cancelling','completed','failed','cancelled')",
            name="ck_jobs_status",
        ),
        CheckConstraint(
            "stage IS NULL OR stage IN ('extracting_audio','transcribing','diarizing','translating','finalizing')",
            name="ck_jobs_stage",
        ),
        CheckConstraint("progress_pct >= 0 AND progress_pct <= 100", name="ck_jobs_progress"),
        CheckConstraint("upload_source IN ('direct','chunked')", name="ck_jobs_upload_source"),
        CheckConstraint("media_type IS NULL OR media_type IN ('audio','video')", name="ck_jobs_media_type"),
        CheckConstraint("reuse_mode IN ('auto','force')", name="ck_jobs_reuse_mode"),
        Index("ix_jobs_status_created", "status", "created_at"),
        Index("ix_jobs_created_desc", text("created_at DESC")),
        Index("ix_jobs_input_sha256", "input_sha256"),
        Index("ix_jobs_size_quick_hash", "input_size_bytes", "input_quick_hash"),
        Index(
            "ix_jobs_running_lease",
            "lease_expires_at",
            sqlite_where=text("status = 'running'"),
            postgresql_where=text("status = 'running'"),
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="queued")
    stage: Mapped[str | None] = mapped_column(String(32), nullable=True)
    progress_pct: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cancel_requested: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Not a status: a paused job is a queued one nobody may claim, or a running one the worker must
    # stop and put back in the queue
    is_paused: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    is_favorite: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # Fragments corrected by hand (kept here so the jobs list can show it without reading result.json)
    edited_segments: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # What the recording is about, from its saved summary; None: it has no summary
    summary_brief: Mapped[str | None] = mapped_column(Text, nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    worker_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    owner_key_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("api_keys.id", ondelete="SET NULL"), nullable=True
    )
    upload_source: Mapped[str] = mapped_column(String(16), nullable=False, default="direct")
    original_filename: Mapped[str] = mapped_column(String(512), nullable=False)
    media_type: Mapped[str | None] = mapped_column(String(16), nullable=True)
    file_size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    duration_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    options: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    detected_language: Mapped[str | None] = mapped_column(String(16), nullable=True)
    language_probability: Mapped[float | None] = mapped_column(Float, nullable=True)
    engine: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    metrics: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    warnings: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    input_relpath: Mapped[str | None] = mapped_column(String(512), nullable=True)
    result_relpath: Mapped[str | None] = mapped_column(String(512), nullable=True)
    playback_relpath: Mapped[str | None] = mapped_column(String(512), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    input_size_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    input_quick_hash: Mapped[str | None] = mapped_column(String(80), nullable=True)
    input_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    reuse_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="auto")
    depends_on_job_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("jobs.id", ondelete="SET NULL"), nullable=True
    )

    layers: Mapped[list[JobLayer]] = relationship(
        back_populates="job", cascade="all, delete-orphan", passive_deletes=True
    )


class JobLayer(Base):
    __tablename__ = "job_layers"
    __table_args__ = (
        CheckConstraint("layer IN ('asr','diarization','translation')", name="ck_job_layers_layer"),
        Index("ix_job_layers_lookup", "layer", "cache_key"),
    )

    job_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("jobs.id", ondelete="CASCADE"), primary_key=True
    )
    layer: Mapped[str] = mapped_column(String(24), primary_key=True)
    cache_key: Mapped[str] = mapped_column(String(64), nullable=False)
    cache_key_components: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    source_job_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    stage_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )

    job: Mapped[Job] = relationship(back_populates="layers")


class JobText(Base):
    """The copy of a transcript that the search looks in (see ``transcript_search``)."""

    __tablename__ = "job_texts"

    job_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("jobs.id", ondelete="CASCADE"), primary_key=True
    )
    # Everything said, without accents or capitals
    folded: Mapped[str] = mapped_column(Text, nullable=False)
    # As it is shown: [[fragment id, start second, text], ...]
    lines: Mapped[list[list[Any]]] = mapped_column(JSON, nullable=False)


class UploadSession(Base):
    __tablename__ = "upload_sessions"
    __table_args__ = (
        CheckConstraint(
            "status IN ('uploading','completed','expired','aborted')",
            name="ck_upload_sessions_status",
        ),
        Index("ix_upload_sessions_status_expires", "status", "expires_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    owner_key_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("api_keys.id", ondelete="SET NULL"), nullable=True
    )
    filename: Mapped[str] = mapped_column(String(512), nullable=False)
    total_size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    received_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    chunk_size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    options: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    temp_relpath: Mapped[str] = mapped_column(String(512), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="uploading")
    job_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("jobs.id", ondelete="SET NULL"), nullable=True
    )
    quick_hash: Mapped[str | None] = mapped_column(String(80), nullable=True)
    client_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    hash_state: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class IdempotencyKey(Base):
    __tablename__ = "idempotency_keys"
    __table_args__ = (Index("ix_idempotency_created_at", "created_at"),)

    key: Mapped[str] = mapped_column(String(128), primary_key=True)
    owner_key_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("api_keys.id", ondelete="CASCADE"), primary_key=True
    )
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    job_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("jobs.id", ondelete="CASCADE"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
