from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator


def _as_utc(value: datetime) -> datetime:
    # SQLite returns naive datetimes that were stored as UTC; make the offset explicit for clients
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


UtcDatetime = Annotated[datetime, AfterValidator(_as_utc)]


class JobOptions(BaseModel):
    language: str | None = Field(default=None, max_length=16)
    enable_diarization: bool = False
    diarization_model: str | None = Field(default=None, max_length=64)
    num_speakers: int | None = Field(default=None, ge=1, le=20)
    min_speakers: int | None = Field(default=None, ge=1, le=20)
    max_speakers: int | None = Field(default=None, ge=1, le=20)
    translate_to: str | None = Field(default=None, max_length=16)
    # Translator for translate_to (an id from capabilities "translators"); None = the server default
    translator: str | None = Field(default=None, max_length=32)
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


class JobErrorInfo(BaseModel):
    code: str
    message: str


class SearchMatch(BaseModel):
    segment_id: int
    start: float
    text: str


class JobSummary(BaseModel):
    id: str
    status: str
    stage: str | None = None
    progress_pct: int
    original_filename: str
    media_type: str | None = None
    model_size: str | None = None
    detected_language: str | None = None
    requested_language: str | None = None
    enable_diarization: bool = False
    diarization_model: str | None = None
    translate_to: str | None = None
    translator: str | None = None
    # A finished transcript being translated into this language (it is queued or running meanwhile)
    translating_to: str | None = None
    device: str | None = None
    compute_type: str | None = None
    created_at: UtcDatetime
    updated_at: UtcDatetime
    started_at: UtcDatetime | None = None
    completed_at: UtcDatetime | None = None
    duplicate_of_active: bool = False
    # With status "queued": waiting until somebody resumes it. With "running": being stopped.
    is_paused: bool = False
    # Label of the key that created the job; filled in only when an administrator lists jobs
    owner_label: str | None = None
    is_favorite: bool = False
    edited_segments: int = 0
    # What the recording is about; None: no summary has been written
    summary_brief: str | None = None
    duration_seconds: float | None = None
    has_playback: bool = False
    word_count: int | None = None
    speaker_count: int | None = None
    rtf: float | None = None
    processing_seconds: float | None = None
    error: JobErrorInfo | None = None
    # Only in the list: whether the key that asks created it, and where the searched words are said
    is_mine: bool | None = None
    matches: list[SearchMatch] = []
    match_count: int = 0


class JobDetail(JobSummary):
    options: dict[str, Any]
    file_size_bytes: int
    language_probability: float | None = None
    queue_position: int | None = None
    eta_seconds: float | None = None
    attempts: int
    engine: dict[str, Any] | None = None
    metrics: dict[str, Any] | None = None
    warnings: list[dict[str, Any]] = Field(default_factory=list)
    input_sha256: str | None = None
    reuse: dict[str, Any] | None = None
    depends_on_job_id: str | None = None


class JobListResponse(BaseModel):
    items: list[JobSummary]
    total: int
    queue_paused: bool = False


class ApiKeyInfo(BaseModel):
    id: str
    label: str
    key_prefix: str
    role: Literal["user", "admin"]
    is_active: bool
    # The key this request was made with
    is_current: bool = False
    created_at: UtcDatetime
    last_used_at: UtcDatetime | None = None
    revoked_at: UtcDatetime | None = None


class ApiKeyListResponse(BaseModel):
    items: list[ApiKeyInfo]


KeyLabel = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class ApiKeyCreateRequest(BaseModel):
    label: KeyLabel
    role: Literal["user", "admin"] = "user"


class ApiKeyCreateResponse(BaseModel):
    key: ApiKeyInfo
    # Shown once: only its hash is stored
    api_key: str


class ApiKeyUpdateRequest(BaseModel):
    """Omitted fields stay as they are."""

    label: KeyLabel | None = None
    role: Literal["user", "admin"] | None = None

    @model_validator(mode="after")
    def _something_to_change(self) -> ApiKeyUpdateRequest:
        if self.label is None and self.role is None:
            raise ValueError("Nothing to change.")
        return self


class QueueStateResponse(BaseModel):
    queue_paused: bool


class HealthResponse(BaseModel):
    status: str = "ok"
    # Lets the updater check which version answered without an API key
    version: str
    # local or modal: the sign-in screen says where audios are processed before anyone signs in
    deployment: str = "local"


class AuthVerifyResponse(BaseModel):
    valid: bool = True
    label: str


class UploadCreateRequest(BaseModel):
    filename: str = Field(min_length=1, max_length=512)
    total_size: int = Field(gt=0)
    options: JobOptions = Field(default_factory=JobOptions)
    sha256: str | None = Field(default=None, min_length=64, max_length=64)
    quick_hash: str | None = Field(default=None, max_length=80)


class UploadCreateResponse(BaseModel):
    upload_id: str
    chunk_size: int
    max_chunk_size: int
    expires_at: UtcDatetime


class UploadStatusResponse(BaseModel):
    id: str
    status: str
    received_bytes: int
    total_size: int
    chunk_size: int
    expires_at: UtcDatetime
    job_id: str | None = None


class UploadPatchResponse(BaseModel):
    received_bytes: int
    next_offset: int


class DedupLookupRequest(BaseModel):
    size: int = Field(ge=0)
    quick_hash: str = Field(min_length=3, max_length=80)
    sha256: str | None = Field(default=None, min_length=64, max_length=64)
    options: JobOptions = Field(default_factory=JobOptions)


class DedupCandidate(BaseModel):
    job_id: str
    original_filename: str
    model_size: str
    detected_language: str | None = None
    created_at: UtcDatetime


class DedupLookupResponse(BaseModel):
    match: Literal["none", "candidate", "confirmed"]
    candidates: list[DedupCandidate] | None = None
    source_job_id: str | None = None
    reusable_layers: list[str] | None = None
    missing_layers: list[str] | None = None
    media_available: bool | None = None
    saved_seconds_estimate: float | None = None


class CreateFromExistingRequest(BaseModel):
    sha256: str = Field(min_length=64, max_length=64)
    filename: str = Field(min_length=1, max_length=512)
    options: JobOptions = Field(default_factory=JobOptions)


class TranslateRequest(BaseModel):
    translate_to: str = Field(min_length=2, max_length=16, description="Idioma al que se traduce, por ejemplo «en»")
    # An id from capabilities "translators"; None = the server default
    translator: str | None = Field(default=None, max_length=32)


class FavoriteUpdateRequest(BaseModel):
    is_favorite: bool


class SpeakerNamesUpdateRequest(BaseModel):
    speaker_names: dict[str, str] = Field(default_factory=dict)
    base_revision: int | None = Field(default=None, ge=0)


class SpeakerNamesUpdateResponse(BaseModel):
    job_id: str
    speaker_names: dict[str, str]
    speakers: list[dict[str, Any]]
    revision: int = 0


class SegmentUpdateRequest(BaseModel):
    """Partial correction of one segment; omitted fields stay as they are."""

    text: str | None = Field(default=None, max_length=4000)
    translated_text: str | None = Field(default=None, max_length=4000)
    speaker: str | None = Field(default=None, max_length=64)
    reviewed: bool | None = None
    # With reviewed=false (undoing "Está bien"): the review marks to put back
    restore_flags: list[Annotated[str, Field(max_length=64)]] | None = Field(default=None, max_length=8)
    discarded: bool | None = None
    base_revision: int | None = Field(default=None, ge=0)


class SpeakerMergeRequest(BaseModel):
    from_speaker: str = Field(alias="from", min_length=1, max_length=64)
    into: str = Field(min_length=1, max_length=64)
    base_revision: int | None = Field(default=None, ge=0)

    model_config = {"populate_by_name": True}


class SpeakerMergeUndoRequest(BaseModel):
    from_speaker: str = Field(alias="from", min_length=1, max_length=64)
    base_revision: int | None = Field(default=None, ge=0)

    model_config = {"populate_by_name": True}


class SpeakerCreateRequest(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    base_revision: int | None = Field(default=None, ge=0)


class RevisionRequest(BaseModel):
    base_revision: int | None = Field(default=None, ge=0)


class TranscriptChangeResponse(BaseModel):
    """Changes that touch many fragments answer with the whole transcript."""

    job_id: str
    revision: int
    result: dict[str, Any]
    speaker_id: str | None = None
    moved_segments: int | None = None
    segment_ids: list[int] | None = None


class SegmentSplitRequest(BaseModel):
    """Give some words of a fragment to another voice; word indexes are inclusive."""

    from_word: int = Field(ge=0)
    to_word: int = Field(ge=0)
    speaker: str = Field(min_length=1, max_length=64)
    base_revision: int | None = Field(default=None, ge=0)


class SegmentRevertRequest(BaseModel):
    base_revision: int | None = Field(default=None, ge=0)


class SegmentUpdateResponse(BaseModel):
    job_id: str
    revision: int
    segment: dict[str, Any]
    full_text: str
    translated_full_text: str | None = None
    speakers: list[dict[str, Any]]
    # Parts of a split fragment that a revert joined back and that no longer exist
    removed_segment_ids: list[int] = Field(default_factory=list)


class AudioPeaksResponse(BaseModel):
    version: int = 1
    peaks_per_second: float
    duration_seconds: float
    peaks: list[float]


class SummaryPoint(BaseModel):
    text: str
    # Second of the recording where it is said; None when it is not known
    start: float | None = None


class SummaryAction(SummaryPoint):
    owner: str | None = None
    due: str | None = None


class TranscriptSummary(BaseModel):
    brief: str
    overview: str
    points: list[SummaryPoint]
    # Only in summaries of 0.9.1 and before; now the tasks are asked for in ``request``
    actions: list[SummaryAction] = []
    # What the person asked for besides the basics ("" for nothing; None: written before one could
    # ask), and the answer: plain lines, with "[12:40]" where something is said
    request: str | None = None
    answer: str | None = None
    provider: str | None = None
    model: str
    created_at: str


class SummaryRequest(BaseModel):
    # Write it again even if the saved one is up to date
    force: bool = False
    # What to ask for besides the basics; None keeps what the saved summary was asked
    request: str | None = Field(default=None, max_length=2000)


class SummaryResponse(BaseModel):
    summary: TranscriptSummary | None
    # The text or the names changed after the summary was written
    stale: bool
