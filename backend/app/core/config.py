from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


AUDIO_EXTENSIONS: frozenset[str] = frozenset(
    {".mp3", ".wav", ".m4a", ".ogg", ".opus", ".flac", ".aac", ".wma", ".webm"}
)
VIDEO_EXTENSIONS: frozenset[str] = frozenset(
    {".mp4", ".mkv", ".mov", ".avi", ".webm", ".m4v"}
)
ALLOWED_EXTENSIONS: frozenset[str] = AUDIO_EXTENSIONS | VIDEO_EXTENSIONS


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Paths & database
    data_dir: Path = Field(default=Path("./data"))
    models_dir: Path | None = Field(default=None)
    web_dist_dir: Path | None = Field(default=None)
    database_url: str | None = Field(default=None)
    # Where the job files live besides DATA_DIR: none (one shared disk), modal-api (the web on
    # Modal: a local copy synced through the Volume API) or modal-mount (the GPU: mounted Volume)
    file_sync: str = Field(default="none", pattern="^(none|modal-api|modal-mount)$")
    modal_volume_name: str = Field(default="a2t-datos")
    # The work audio (16 kHz WAV) goes here instead of next to the job's files, when set
    work_dir: Path | None = Field(default=None)
    # Who starts the worker when a job may be ready: none (it polls the queue) or modal
    job_dispatcher: str = Field(default="none", pattern="^(none|modal)$")
    # Where this server runs: on Modal the web says that audios are processed in Modal's servers
    deployment: str = Field(default="local", pattern="^(local|modal)$")
    modal_app_name: str = Field(default="audio2text")
    modal_gpu_function: str = Field(default="process_queue")
    # How many jobs Modal may process at once, one GPU each
    modal_max_gpus: int = Field(default=1, ge=1)

    # Security
    bootstrap_api_key: str | None = Field(default=None)
    scope_jobs_by_key: bool = Field(default=False)
    cors_origins: str = Field(default="")

    # Upload & media limits
    max_direct_upload_bytes: int = Field(default=209_715_200)
    max_upload_size_bytes: int = Field(default=5_368_709_120)
    upload_chunk_size_bytes: int = Field(default=5_242_880)
    # Connections the browser opens at once for an upload; 0 sends one chunk after another. Useful
    # where each connection is slow (Modal). It needs a single web process.
    upload_channels: int = Field(default=0, ge=0, le=16)
    max_media_duration_seconds: int = Field(default=28_800)
    min_free_disk_bytes: int = Field(default=2_147_483_648)
    upload_session_ttl_hours: int = Field(default=24)

    # Retention
    keep_original_media: bool = Field(default=False)
    keep_playback_audio: bool = Field(default=True)
    extract_video_frames: bool = Field(default=True)
    failed_media_retention_hours: int = Field(default=48)
    job_retention_days: int | None = Field(default=None)

    # Worker & queue
    embedded_worker: bool = Field(default=True)
    worker_reuse_process: bool = Field(default=False)
    job_max_attempts: int = Field(default=2)
    lease_duration_seconds: int = Field(default=60)
    heartbeat_interval_seconds: int = Field(default=10)
    reaper_interval_seconds: int = Field(default=60)
    worker_poll_interval_seconds: float = Field(default=0.5)
    job_timeout_factor: float = Field(default=4.0)
    job_timeout_base_seconds: int = Field(default=300)

    # Models, hardware & licensing
    device: str = Field(default="cpu")
    compute_type: str = Field(default="int8")
    asr_mode: str = Field(default="sequential")
    asr_batch_size: int = Field(default=8)
    asr_backend: str = Field(default="faster-whisper")
    diarization_backend: str = Field(default="pyannote")
    default_diarization_model: str = Field(default="pyannote-community-1")
    default_whisper_model: str = Field(default="small")
    allowed_models: str = Field(default="tiny,base,small")
    allow_noncommercial_models: bool = Field(default=False)
    hf_hub_offline: bool = Field(default=True)
    hf_token: str | None = Field(default=None)
    gpu_memory_mode: str = Field(default="sequential")
    translator_backend: str = Field(default="argos")
    translation_max_tokens: int = Field(default=256)
    argos_packages_dir: Path | None = Field(default=None)
    aligner_backend: str = Field(default="none")
    diarization_cpu_fallback: bool = Field(default=True)

    # ASR quality & dedup
    lang_detect_windows: int = Field(default=3)
    lang_confidence_warn: float = Field(default=0.5)
    dedup_enabled: bool = Field(default=True)
    dedup_client_min_bytes: int = Field(default=26_214_400)
    reuse_across_engine_versions: bool = Field(default=True)
    reuse_strict_compute: bool = Field(default=False)
    asr_params_version: int = Field(default=1)

    # Summaries, written by an outside service only when someone asks for one. Without a key the
    # button does not appear. Another service that speaks the same API works by changing the URL.
    deepseek_api_key: str | None = Field(default=None, repr=False)
    summary_base_url: str = Field(default="https://api.deepseek.com", pattern="^https?://")
    summary_model: str = Field(default="deepseek-flash", min_length=1)
    summary_timeout_seconds: float = Field(default=120.0, gt=0)

    # Subtitles
    sub_max_chars_per_line: int = Field(default=42)
    sub_max_lines: int = Field(default=2)
    sub_min_duration: float = Field(default=1.0)
    sub_max_duration: float = Field(default=7.0)

    # Logging & Rate limiting (§4.1 E2)
    log_level: str = Field(default="INFO")
    rate_limit_enabled: bool = Field(default=False)
    rate_limit_auth_per_minute: int = Field(default=20, ge=1)
    rate_limit_write_per_minute: int = Field(default=120, ge=1)
    rate_limit_chunk_per_minute: int = Field(default=600, ge=1)
    trust_proxy_headers: bool = Field(default=False)

    @field_validator("database_url", "bootstrap_api_key", "hf_token", "deepseek_api_key", "argos_packages_dir", "models_dir", "web_dist_dir", "work_dir", mode="before")
    @classmethod
    def _empty_str_to_none(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("database_url", mode="after")
    @classmethod
    def _postgres_through_psycopg(cls, value: str | None) -> str | None:
        """Neon and others hand out postgresql://...; the app talks to Postgres through psycopg 3."""
        if value:
            for prefix in ("postgresql://", "postgres://"):
                if value.startswith(prefix):
                    return "postgresql+psycopg://" + value[len(prefix):]
        return value

    @property
    def resolved_data_dir(self) -> Path:
        return self.data_dir.resolve()

    @property
    def resolved_models_dir(self) -> Path:
        if self.models_dir is not None:
            return self.models_dir.resolve()
        return (self.resolved_data_dir / "models").resolve()

    @property
    def resolved_web_dist_dir(self) -> Path:
        if self.web_dist_dir is not None:
            return self.web_dist_dir.resolve()
        return (Path(__file__).resolve().parents[3] / "web" / "dist").resolve()

    @property
    def resolved_database_url(self) -> str:
        if self.database_url:
            return self.database_url
        db_path = (self.resolved_data_dir / "app.db").resolve()
        return f"sqlite:///{db_path.as_posix()}"

    @property
    def allowed_models_list(self) -> list[str]:
        return [m.strip() for m in self.allowed_models.split(",") if m.strip()]

    @property
    def cors_origins_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
