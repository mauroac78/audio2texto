from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator


class JobOptions(BaseModel):
    language: str | None = Field(default=None, max_length=16)
    enable_diarization: bool = False
    num_speakers: int | None = Field(default=None, ge=1, le=20)
    min_speakers: int | None = Field(default=None, ge=1, le=20)
    max_speakers: int | None = Field(default=None, ge=1, le=20)
    translate_to: str | None = Field(default=None, max_length=16)
    model_size: str | None = Field(default=None, max_length=32)
    initial_prompt: str | None = Field(default=None, max_length=500)
    hotwords: list[str] | None = Field(default=None, max_length=50)
    audio_track: int = Field(default=0, ge=0, le=32)
    reuse: Literal["auto", "force"] = "auto"

    @model_validator(mode="after")
    def _validate_speaker_options(self) -> JobOptions:
        has_speaker_hints = any(
            v is not None for v in (self.num_speakers, self.min_speakers, self.max_speakers)
        )
        if has_speaker_hints and not self.enable_diarization:
            raise ValueError("Speaker count options require enable_diarization=true.")
        if self.num_speakers is not None and (
            self.min_speakers is not None or self.max_speakers is not None
        ):
            raise ValueError("num_speakers cannot be combined with min_speakers or max_speakers.")
        if (
            self.min_speakers is not None
            and self.max_speakers is not None
            and self.min_speakers > self.max_speakers
        ):
            raise ValueError("min_speakers cannot exceed max_speakers.")
        return self


class JobSummary(BaseModel):
    id: str
    status: str
    stage: str | None = None
    progress_pct: int
    original_filename: str
    media_type: str | None = None
    created_at: datetime
    updated_at: datetime


class JobErrorInfo(BaseModel):
    code: str
    message: str


class JobDetail(JobSummary):
    options: dict[str, Any]
    file_size_bytes: int
    duration_seconds: float | None = None
    detected_language: str | None = None
    language_probability: float | None = None
    queue_position: int | None = None
    eta_seconds: float | None = None
    attempts: int
    engine: dict[str, Any] | None = None
    metrics: dict[str, Any] | None = None
    warnings: list[dict[str, Any]] = Field(default_factory=list)
    error: JobErrorInfo | None = None
    started_at: datetime | None = None
    completed_at: datetime | None = None
    input_sha256: str | None = None
    reuse: dict[str, Any] | None = None
    depends_on_job_id: str | None = None


class JobListResponse(BaseModel):
    items: list[JobSummary]
    total: int


class HealthResponse(BaseModel):
    status: str = "ok"


class AuthVerifyResponse(BaseModel):
    valid: bool = True
    label: str
