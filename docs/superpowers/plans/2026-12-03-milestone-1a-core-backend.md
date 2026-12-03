# Milestone 1A — Audio2text Core Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the complete Milestone 1A local backend for Audio2text: versioned FastAPI `/api/v1` API with direct streaming uploads (≤200 MB), SQLite WAL persistence and DB-backed job queue, supervisor + spawned child-process worker, safe `ffprobe`/`FFmpeg` media preprocessing, `faster-whisper` ASR engine with `FakeTranscriptionEngine` contract tests, subtitle segmenter and deterministic TXT/SRT/VTT/JSON exporters, license-governed `ModelManager`, CLI, `download_models.py`, and full Level 1 automated test suite.

**Architecture:** Modular Python monolith under `backend/`. The FastAPI API process never imports ML libraries (`torch`, `ctranslate2`, `faster-whisper`). Jobs are queued in SQLite (WAL mode) with atomic claims and leases; a supervisor (guarded by `DATA_DIR/worker.lock`) spawns one child process per job (`multiprocessing` `spawn` context) to guarantee crash isolation, clean cancellation, and full RAM/VRAM release.

**Tech Stack:** Python 3.11+, FastAPI, Uvicorn, Pydantic v2 + pydantic-settings, SQLAlchemy 2.x + Alembic, SQLite 3.45+ (WAL), PyYAML, FFmpeg/ffprobe ≥ 6, faster-whisper (worker extra), pytest + httpx.

**Spec:** [2026-12-03-audio2text-design-v2.md](file:///C:/Users/20264606080/Downloads/Audio2text/docs/superpowers/specs/2026-12-03-audio2text-design-v2.md)

## Global Constraints

- Python 3.11+ on Windows 10/11 x64 and Linux x86_64; FFmpeg ≥ 6 available on `PATH`.
- API process MUST NEVER import `torch`, `ctranslate2`, `faster_whisper`, `pyannote`, or `whisperx`.
- `ALLOW_NONCOMMERCIAL_MODELS=false` by default; `ModelManager` refuses to load models with `commercial_use: false` and fails fast at startup if configured as default backend.
- All errors (including 422 `RequestValidationError` and `HTTPException`) use the exact JSON envelope: `{"error": {"code": "...", "message": "...", "details": {...}}}`.
- SQLite connections ALWAYS execute `PRAGMA journal_mode=WAL`, `PRAGMA busy_timeout=5000`, `PRAGMA foreign_keys=ON`, `PRAGMA synchronous=NORMAL`.
- All stored paths in DB are relative to `DATA_DIR`; client-supplied filenames are NEVER used in filesystem paths (`jobs/<job_id>/input/original.<ext>`).
- Atomic file writes for `result.json` (`.tmp` → `fsync` → `os.replace`).
- `GET /api/v1/health` is the only unauthenticated endpoint and returns strictly `{"status": "ok"}`.
- Direct upload limit `MAX_DIRECT_UPLOAD_BYTES = 209715200` (200 MB); `MIN_FREE_DISK_BYTES = 2147483648` (2 GB); `MAX_MEDIA_DURATION_SECONDS = 28800` (8 h); `JOB_MAX_ATTEMPTS = 2`.
- Normative quick-hash algorithm `a2t-qh-v1` must match `docs/specs/quick-hash-vectors.json` exactly.

---

## File Structure Map

| File | Responsibility |
|---|---|
| `.gitignore` | Ignore venv, caches, local data dir, model caches, temp files |
| `docs/compat-matrix.md` | Pinned compatibility matrix (Python, FFmpeg, CUDA, cuDNN, CTranslate2, faster-whisper) |
| `docs/specs/quick-hash-vectors.json` | Normative test vectors for `a2t-qh-v1` shared across backend, web, mobile |
| `backend/pyproject.toml` | Package config & extras (`api`, `worker-cpu`, `worker-gpu`, `diarization`, `translation`, `alignment`, `bench`, `dev`) |
| `backend/.env.example` | Documented environment configuration template |
| `backend/app/core/config.py` | `Settings` (pydantic-settings) and `get_settings()` |
| `backend/app/core/errors.py` | `AppError` hierarchy, error code constants, FastAPI exception handlers |
| `backend/app/core/logging.py` | Structured JSON logger with `job_id`, `upload_id`, `worker_id` context |
| `backend/app/core/security.py` | API key generation (`a2t_` + 256-bit), SHA-256 hashing, DB verification, throttled `last_used_at`, bootstrap |
| `backend/app/db/base.py` | SQLAlchemy `Base` declarative class |
| `backend/app/db/models.py` | ORM tables: `ApiKey`, `Job`, `JobLayer`, `UploadSession`, `IdempotencyKey` |
| `backend/app/db/session.py` | Engine creation, SQLite WAL pragmas, `SessionLocal`, `init_db()` |
| `backend/alembic.ini` & `backend/alembic/` | Alembic config & initial migration creating all 5 tables + indexes |
| `backend/app/models/registry.yaml` | License-classified model registry (Whisper, pyannote, Argos, MADLAD-400, M2M-100, TranslateGemma, NLLB) |
| `backend/app/models/manager.py` | `ModelManager`: registry validation, commercial policy guard, capabilities, cache paths |
| `backend/app/services/hashing.py` | Normative `compute_quick_hash_v1` (`a2t-qh-v1`) + streaming SHA-256 helper |
| `backend/app/services/storage.py` | Safe `DATA_DIR` path resolution, free disk pre-check, media/work cleanup |
| `backend/app/pipeline/types.py` | Shared dataclasses (`MediaInfo`, `WordTiming`, `Segment`, `TranscriptionOutput`, `JobResultPayload`) |
| `backend/app/pipeline/media.py` | `MediaProcessor` protocol + `FFmpegMediaProcessor` (safe `ffprobe`/`ffmpeg`, allowlist, timeouts, WAV duration fallback) |
| `backend/app/pipeline/subtitles.py` | Word-level subtitle segmenter (42 chars/line, 2 lines, 1–7s, speaker splits) |
| `backend/app/pipeline/exporters.py` | Deterministic `export_txt`, `export_srt`, `export_vtt`, `export_json` |
| `backend/app/pipeline/result_store.py` | Atomic `write_result_json` (`.tmp` → `fsync` → `os.replace`) + `read_result_json` |
| `backend/app/pipeline/asr.py` | `TranscriptionEngine` protocol, `FakeTranscriptionEngine`, `FasterWhisperEngine` (lazy import) |
| `backend/app/queue/base.py` | `JobQueue` protocol and `ClaimedJob` dataclass |
| `backend/app/queue/sqlite_queue.py` | `SQLiteJobQueue`: atomic `BEGIN IMMEDIATE` claim, heartbeat, progress updates, reaper |
| `backend/app/worker/lock.py` | Cross-platform `WorkerLock` (`msvcrt` on Windows, `fcntl` on POSIX) |
| `backend/app/worker/child.py` | Child-process job runner (`run_job_in_child`) + IPC progress/event emission + OOM ladder |
| `backend/app/worker/supervisor.py` | `WorkerSupervisor`: file lock, polling loop, heartbeat, reaper, child spawn/terminate |
| `backend/app/worker/__main__.py` | Standalone worker entrypoint (`python -m app.worker`) |
| `backend/app/api/schemas.py` | Pydantic request/response schemas (`JobOptions`, `JobSummary`, `JobDetail`, `HealthResponse`, etc.) |
| `backend/app/api/deps.py` | FastAPI dependencies (`get_db`, `require_api_key`, `get_model_manager`) |
| `backend/app/services/jobs.py` | Job creation, options/capabilities validation, streaming direct upload, idempotency, state transitions |
| `backend/app/api/routes/health.py` | `GET /api/v1/health`, `GET /api/v1/system/status` |
| `backend/app/api/routes/auth.py` | `POST /api/v1/auth/verify` |
| `backend/app/api/routes/jobs.py` | `POST /jobs`, `GET /jobs`, `GET /jobs/{id}`, `GET /jobs/{id}/result`, `GET /jobs/{id}/export`, `DELETE /jobs/{id}` |
| `backend/app/main.py` | `create_app()` factory with lifespan (DB init, bootstrap key, optional embedded supervisor) |
| `backend/app/cli.py` | `python -m app.cli` (`keys create|list|revoke`, `jobs purge`, `doctor`, `licenses report`) |
| `backend/scripts/download_models.py` | Offline prefetch tool gated by `registry.yaml` & `ALLOW_NONCOMMERCIAL_MODELS` |

---

### Task 1: Project Scaffolding, Settings, Structured Logging, and Error Envelope

**Files:**
- Create: `.gitignore`
- Create: `docs/compat-matrix.md`
- Create: `backend/pyproject.toml`
- Create: `backend/.env.example`
- Create: `backend/app/__init__.py`
- Create: `backend/app/core/__init__.py`
- Create: `backend/app/core/config.py`
- Create: `backend/app/core/errors.py`
- Create: `backend/app/core/logging.py`
- Test: `backend/tests/unit/test_core.py`

**Interfaces:**
- Produces:
  - `Settings` (pydantic-settings BaseSettings) & `get_settings() -> Settings`
  - `AppError(code: str, message: str, status_code: int = 400, details: dict | None = None)`
  - `register_error_handlers(app: FastAPI) -> None`
  - `configure_logging(level: str = "INFO") -> None` & `get_logger(name: str) -> logging.Logger`

- [ ] **Step 1: Create `.gitignore`, `docs/compat-matrix.md`, `backend/.env.example`, and `backend/pyproject.toml`**

Create `backend/pyproject.toml` with extras `api`, `worker-cpu`, `worker-gpu`, `diarization`, `translation`, `alignment`, `bench`, and `dev` (`pytest`, `httpx`), create virtual environment with `uv venv backend/.venv`, and install `backend[api,dev]` editable.

- [ ] **Step 2: Write failing unit tests in `backend/tests/unit/test_core.py`**

```python
import json
import logging
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

from app.core.config import Settings
from app.core.errors import AppError, register_error_handlers
from app.core.logging import JsonFormatter


def test_settings_defaults_enforce_commercial_safe_policy(tmp_path):
    s = Settings(data_dir=tmp_path)
    assert s.allow_noncommercial_models is False
    assert s.max_direct_upload_bytes == 209_715_200
    assert s.max_upload_size_bytes == 5_368_709_120
    assert s.min_free_disk_bytes == 2_147_483_648
    assert s.max_media_duration_seconds == 28_800
    assert s.job_max_attempts == 2
    assert s.embedded_worker is True


def test_error_handlers_format_app_error_and_validation_error():
    app = FastAPI()
    register_error_handlers(app)

    class Body(BaseModel):
        count: int

    @app.get("/boom")
    def boom():
        raise AppError("MODEL_NOT_ALLOWED", "Model rejected", status_code=400, details={"model": "xl"})

    @app.post("/validate")
    def validate(body: Body):
        return body

    client = TestClient(app)

    r1 = client.get("/boom")
    assert r1.status_code == 400
    assert r1.json() == {
        "error": {
            "code": "MODEL_NOT_ALLOWED",
            "message": "Model rejected",
            "details": {"model": "xl"},
        }
    }

    r2 = client.post("/validate", json={"count": "not-an-int"})
    assert r2.status_code == 422
    payload = r2.json()
    assert payload["error"]["code"] == "VALIDATION_ERROR"
    assert isinstance(payload["error"]["details"]["fields"], list)
    assert len(payload["error"]["details"]["fields"]) == 1


def test_json_formatter_includes_structured_ids():
    fmt = JsonFormatter()
    record = logging.LogRecord(
        name="app.test",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg="job started",
        args=(),
        exc_info=None,
    )
    record.job_id = "job-123"
    record.worker_id = "worker-1"
    parsed = json.loads(fmt.format(record))
    assert parsed["message"] == "job started"
    assert parsed["job_id"] == "job-123"
    assert parsed["worker_id"] == "worker-1"
```

- [ ] **Step 3: Run test to verify it fails**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_core.py -v`
Expected: FAIL (`ModuleNotFoundError: No module named 'app.core'`)

- [ ] **Step 4: Implement `config.py`, `errors.py`, and `logging.py`**

Implement `Settings`, `AppError`, `register_error_handlers`, and `JsonFormatter` / `configure_logging`.

- [ ] **Step 5: Run tests to verify they pass and commit**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_core.py -v`
Expected: PASS (3 passed)
Commit: `feat(backend): scaffold project, settings, structured logging, and error envelope`

---

### Task 2: Database Layer (SQLite WAL, SQLAlchemy Models, Alembic Migration)

**Files:**
- Create: `backend/app/db/__init__.py`
- Create: `backend/app/db/base.py`
- Create: `backend/app/db/models.py`
- Create: `backend/app/db/session.py`
- Create: `backend/alembic.ini`
- Create: `backend/alembic/env.py`
- Create: `backend/alembic/script.py.mako`
- Create: `backend/alembic/versions/0001_initial_schema.py`
- Test: `backend/tests/unit/test_db.py`

**Interfaces:**
- Consumes: `Settings` from `app.core.config`
- Produces:
  - `Base` from `app.db.base`
  - ORM models `ApiKey`, `Job`, `JobLayer`, `UploadSession`, `IdempotencyKey` from `app.db.models`
  - `create_db_engine(database_url: str) -> Engine`, `create_session_factory(engine: Engine) -> sessionmaker`, `init_db(engine: Engine) -> None` from `app.db.session`

- [ ] **Step 1: Write failing tests in `backend/tests/unit/test_db.py`**

```python
from sqlalchemy import inspect, text
from app.db.session import create_db_engine, create_session_factory, init_db
from app.db.models import ApiKey, Job


def test_sqlite_engine_enforces_wal_and_pragmas(tmp_path):
    db_file = tmp_path / "test.db"
    engine = create_db_engine(f"sqlite:///{db_file.as_posix()}")
    init_db(engine)

    with engine.connect() as conn:
        assert conn.execute(text("PRAGMA journal_mode")).scalar().lower() == "wal"
        assert conn.execute(text("PRAGMA foreign_keys")).scalar() == 1
        assert conn.execute(text("PRAGMA busy_timeout")).scalar() == 5000

    tables = set(inspect(engine).get_table_names())
    assert {"jobs", "job_layers", "upload_sessions", "api_keys", "idempotency_keys"}.issubset(tables)
    engine.dispose()


def test_job_status_check_constraint_rejects_invalid_status(tmp_path):
    import pytest
    from sqlalchemy.exc import IntegrityError

    db_file = tmp_path / "test.db"
    engine = create_db_engine(f"sqlite:///{db_file.as_posix()}")
    init_db(engine)
    Session = create_session_factory(engine)

    with Session() as session:
        job = Job(
            id="job-1",
            status="bogus_status",
            original_filename="a.wav",
            file_size_bytes=100,
            upload_source="direct",
            options={},
            reuse_mode="auto",
        )
        session.add(job)
        with pytest.raises(IntegrityError):
            session.commit()
    engine.dispose()
```

- [ ] **Step 2: Run test to verify it fails**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_db.py -v`
Expected: FAIL

- [ ] **Step 3: Implement `base.py`, `models.py`, `session.py`, and Alembic migration**

Implement all 5 tables matching §5 of the spec (using unified `client_sha256` on `upload_sessions`, all CHECK constraints, foreign keys, and indexes).

- [ ] **Step 4: Run tests + Alembic upgrade smoke test, then commit**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_db.py -v`
Expected: PASS
Commit: `feat(db): add SQLite WAL engine, ORM models, and Alembic initial migration`

---

### Task 3: API Key Security & Management CLI

**Files:**
- Create: `backend/app/core/security.py`
- Create: `backend/app/cli.py`
- Test: `backend/tests/unit/test_security_and_cli.py`

**Interfaces:**
- Consumes: `ApiKey`, `Job` from `app.db.models`; `Settings` from `app.core.config`
- Produces:
  - `generate_api_key() -> tuple[str, str, str]` (`raw_key`, `key_hash`, `key_prefix`)
  - `hash_api_key(raw_key: str) -> str`
  - `create_api_key(session: Session, label: str, raw_key: str | None = None) -> tuple[ApiKey, str]`
  - `verify_api_key(session: Session, raw_key: str, now: datetime | None = None) -> ApiKey | None`
  - `bootstrap_api_key_if_empty(session: Session, settings: Settings) -> str | None`
  - CLI entrypoint `main(argv: list[str] | None = None) -> int` (`keys create|list|revoke`, `jobs purge`, `doctor`, `licenses report`)

- [ ] **Step 1: Write failing tests in `backend/tests/unit/test_security_and_cli.py`**

Test key prefix `a2t_`, SHA-256 storage (plaintext never stored), `verify_api_key` returning active key and rejecting revoked/missing keys, `last_used_at` throttled to 5 minutes, `bootstrap_api_key_if_empty`, and CLI `keys create/list/revoke`.

- [ ] **Step 2: Run test to verify it fails**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_security_and_cli.py -v`
Expected: FAIL

- [ ] **Step 3: Implement `security.py` and `cli.py`**

- [ ] **Step 4: Run tests to verify they pass and commit**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_security_and_cli.py -v`
Expected: PASS
Commit: `feat(security): add API key management, verification, and CLI`

---

### Task 4: Model Registry, License Enforcement, ModelManager & Offline Download Script

**Files:**
- Create: `backend/app/models/__init__.py`
- Create: `backend/app/models/registry.yaml`
- Create: `backend/app/models/manager.py`
- Create: `backend/scripts/download_models.py`
- Test: `backend/tests/unit/test_models_and_licenses.py`

**Interfaces:**
- Consumes: `Settings` from `app.core.config`, `AppError` from `app.core.errors`
- Produces:
  - `ModelEntry`, `ModelRegistry`, `ModelManager` from `app.models.manager`
  - `ModelManager.validate_startup() -> None`
  - `ModelManager.get_capabilities() -> dict`
  - `ModelManager.get_license_summary() -> list[dict]`
  - `ModelManager.ensure_model_allowed(model_size: str) -> ModelEntry`
  - `ModelManager.generate_licenses_markdown() -> str`

- [ ] **Step 1: Write failing tests in `backend/tests/unit/test_models_and_licenses.py`**

Include the CI license compliance test required by §10.4:
- Every model in `registry.yaml` has `id`, `category`, `revision`, `license`, `commercial_use` in `{true, false, conditional}`.
- Default backends (`faster-whisper`, `argos`) are all `commercial_use != false`.
- With `ALLOW_NONCOMMERCIAL_MODELS=false`, requesting `nllb` raises `AppError` / startup failure.
- With `ALLOW_NONCOMMERCIAL_MODELS=true`, `nllb` is permitted and flagged in `licenses`.
- `ALLOWED_MODELS` restricts selectable Whisper models (`MODEL_NOT_ALLOWED`).

- [ ] **Step 2: Run test to verify it fails**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_models_and_licenses.py -v`
Expected: FAIL

- [ ] **Step 3: Implement `registry.yaml`, `manager.py`, wire `cli.py licenses report`, and implement `scripts/download_models.py`**

- [ ] **Step 4: Run tests to verify they pass and commit**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_models_and_licenses.py -v`
Expected: PASS
Commit: `feat(models): add license-governed model registry, ModelManager, and download script`

---

### Task 5: Safe MediaProcessor (ffprobe + FFmpeg), Storage Service & Normative `a2t-qh-v1` Quick Hash

**Files:**
- Create: `docs/specs/quick-hash-vectors.json`
- Create: `backend/app/services/__init__.py`
- Create: `backend/app/services/hashing.py`
- Create: `backend/app/services/storage.py`
- Create: `backend/app/pipeline/__init__.py`
- Create: `backend/app/pipeline/types.py`
- Create: `backend/app/pipeline/media.py`
- Test: `backend/tests/unit/test_hashing.py`
- Test: `backend/tests/integration/test_media_processor.py`

**Interfaces:**
- Consumes: `Settings`, `AppError`
- Produces:
  - `compute_quick_hash_v1(path: Path) -> str` & `compute_sha256_file(path: Path) -> str`
  - `StorageService` (safe path helpers, `check_free_space(required_bytes)`, `delete_job_dir`, `cleanup_work_dir`)
  - `MediaInfo`, `WordTiming`, `Segment`, `TranscriptionOutput`, `JobResultPayload`
  - `MediaProcessor` protocol & `FFmpegMediaProcessor` (`probe_and_extract(input_path, output_wav, audio_track=0, cancel_event=None) -> MediaInfo`)

- [ ] **Step 1: Write failing tests in `test_hashing.py` and `test_media_processor.py`**

Cover:
- Normative `a2t-qh-v1` vectors (sizes `0`, `1`, `1000`, `5 MiB`, `5 MiB + 1`, `10 MiB + 12345`, `73 MiB + 999`) generated deterministically (`(j*31+7) % 251`) and verified against `docs/specs/quick-hash-vectors.json` using disk seeks.
- Real FFmpeg extraction on synthetic 2-second WAV/MP4 -> 16 kHz mono WAV + accurate duration.
- Real FFmpeg test for WebM without container duration -> WAV byte fallback `data_bytes / 32000`.
- Security test: HLS playlist (`#EXTM3U`) disguised as `.mp4` -> rejected with `UNSUPPORTED_CONTAINER` or `INVALID_MEDIA`.
- Corrupt bytes disguised as `.mp3` -> `INVALID_MEDIA`.
- Video with no audio track -> `NO_AUDIO_TRACK`.
- Multi-audio-track file -> extracts requested track and emits `MULTIPLE_AUDIO_TRACKS` warning.
- `StorageService.check_free_space` raises `AppError("INSUFFICIENT_STORAGE", ..., 507)` when disk free < `size * 1.2 + MIN_FREE_DISK_BYTES`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_hashing.py backend/tests/integration/test_media_processor.py -v`
Expected: FAIL

- [ ] **Step 3: Implement `hashing.py`, generate `docs/specs/quick-hash-vectors.json`, implement `storage.py`, `types.py`, and `media.py`**

- [ ] **Step 4: Run tests to verify they pass and commit**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_hashing.py backend/tests/integration/test_media_processor.py -v`
Expected: PASS
Commit: `feat(media): add safe FFmpeg MediaProcessor, storage checks, and a2t-qh-v1 hashing`

---

### Task 6: Subtitle Segmenter & Deterministic Exporters (TXT / SRT / VTT / JSON)

**Files:**
- Create: `backend/app/pipeline/subtitles.py`
- Create: `backend/app/pipeline/exporters.py`
- Test: `backend/tests/unit/test_exporters.py`

**Interfaces:**
- Consumes: `JobResultPayload`, `Segment`, `WordTiming` from `app.pipeline.types`
- Produces:
  - `SubtitleCue`, `build_subtitle_cues(result: JobResultPayload, variant: str = "original", max_chars_per_line: int = 42, max_lines: int = 2, min_duration: float = 1.0, max_duration: float = 7.0) -> list[SubtitleCue]`
  - `export_result(result: JobResultPayload, fmt: str, variant: str = "original", include_speakers: bool = False) -> tuple[str, str]` (`content`, `media_type`)

- [ ] **Step 1: Write failing tests in `backend/tests/unit/test_exporters.py`**

Cover:
- Word-level cue building respecting 42 chars/line, max 2 lines, 1.0–7.0s bounds, splitting cleanly on speaker changes and punctuation.
- SRT timestamp formatting (`HH:MM:SS,mmm`) and `[SPEAKER_00]` prefix when `include_speakers=True`.
- VTT header (`WEBVTT`), timestamp formatting (`HH:MM:SS.mmm`), and `<v SPEAKER_00>` voice tag when `include_speakers=True`.
- TXT plain text and speaker-grouped paragraphs (`[SPEAKER_00] ...`).
- Translated variant (`variant="translated"`) using segment boundaries; raising `AppError("TRANSLATION_NOT_AVAILABLE", ..., 409)` when result has no translation.
- JSON full deterministic export.

- [ ] **Step 2: Run test to verify it fails**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_exporters.py -v`
Expected: FAIL

- [ ] **Step 3: Implement `subtitles.py` and `exporters.py`**

- [ ] **Step 4: Run tests to verify they pass and commit**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_exporters.py -v`
Expected: PASS
Commit: `feat(export): add word-level subtitle segmenter and TXT/SRT/VTT/JSON exporters`

---

### Task 7: TranscriptionEngine Protocol, FakeEngine, FasterWhisperEngine & Atomic Result Writer

**Files:**
- Create: `backend/app/pipeline/result_store.py`
- Create: `backend/app/pipeline/asr.py`
- Test: `backend/tests/contract/test_asr_contract.py`
- Test: `backend/tests/unit/test_result_store.py`

**Interfaces:**
- Consumes: `TranscriptionOutput`, `Segment`, `WordTiming`, `JobResultPayload` from `app.pipeline.types`
- Produces:
  - `write_result_json(path: Path, payload: JobResultPayload) -> None` (atomic `.tmp` → `fsync` → `os.replace`)
  - `read_result_json(path: Path) -> JobResultPayload`
  - `TranscriptionEngine` protocol, `FakeTranscriptionEngine`, `FasterWhisperEngine` (imports `faster_whisper` lazily inside methods only!), `flag_hallucinations(segments: list[Segment]) -> bool`

- [ ] **Step 1: Write failing tests in `test_result_store.py` and `test_asr_contract.py`**

Cover:
- Atomic write creates valid `result.json` with `schema_version == 1` and leaves no `.tmp` files behind.
- Contract test suite verifying `TranscriptionEngine` output invariants (language, probability, monotonic timestamps, word timings, progress callback invocations, `LOW_LANGUAGE_CONFIDENCE` warning when prob < 0.5, hallucination repetition flagging without deleting segments).
- Explicit test verifying importing `app.pipeline.asr` does **not** import `faster_whisper`, `ctranslate2`, or `torch`.

- [ ] **Step 2: Run test to verify it fails**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_result_store.py backend/tests/contract/test_asr_contract.py -v`
Expected: FAIL

- [ ] **Step 3: Implement `result_store.py` and `asr.py`**

- [ ] **Step 4: Run tests to verify they pass and commit**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/unit/test_result_store.py backend/tests/contract/test_asr_contract.py -v`
Expected: PASS
Commit: `feat(asr): add TranscriptionEngine protocol, Fake/FasterWhisper engines, and atomic result store`

---

### Task 8: DB-Backed SQLiteJobQueue, File Lock, Worker Supervisor & Spawned Child Runner

**Files:**
- Create: `backend/app/queue/__init__.py`
- Create: `backend/app/queue/base.py`
- Create: `backend/app/queue/sqlite_queue.py`
- Create: `backend/app/worker/__init__.py`
- Create: `backend/app/worker/lock.py`
- Create: `backend/app/worker/child.py`
- Create: `backend/app/worker/supervisor.py`
- Create: `backend/app/worker/__main__.py`
- Test: `backend/tests/integration/test_queue_and_worker.py`

**Interfaces:**
- Consumes: `Job` model, `create_db_engine`, `FFmpegMediaProcessor`, `TranscriptionEngine`, `write_result_json`, `StorageService`
- Produces:
  - `JobQueue` protocol & `SQLiteJobQueue` (`claim_next`, `renew_lease`, `update_progress`, `complete_job`, `fail_job`, `reap_expired_leases`, `queue_length`, `queue_position`)
  - `WorkerLock` (cross-platform non-blocking exclusive lock on `DATA_DIR/worker.lock`)
  - `WorkerSupervisor` (`start()`, `stop()`, `process_one()`)
  - `python -m app.worker` standalone entrypoint

- [ ] **Step 1: Write failing tests in `backend/tests/integration/test_queue_and_worker.py`**

Cover:
- Atomic `claim_next` only hands a job to one worker, increments `attempts`, sets `status="running"`, `worker_id`, and `lease_expires_at`.
- `reap_expired_leases` re-queues an expired job when `attempts < JOB_MAX_ATTEMPTS` with warning `RETRIED_AFTER_INTERRUPTION`, and marks `failed` with `WORKER_INTERRUPTED` once `attempts >= JOB_MAX_ATTEMPTS`.
- `WorkerLock` prevents two supervisors from acquiring the same `worker.lock`.
- Full supervisor + spawned child process (`multiprocessing.get_context("spawn")`) executing a real 2-second WAV through real `FFmpegMediaProcessor` + `FakeTranscriptionEngine`, writing `result.json`, recording `metrics`, cleaning `work/` and `input/` (`KEEP_ORIGINAL_MEDIA=false`), and transitioning to `completed`.

- [ ] **Step 2: Run test to verify it fails**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/integration/test_queue_and_worker.py -v`
Expected: FAIL

- [ ] **Step 3: Implement `queue/`, `worker/lock.py`, `worker/child.py`, `worker/supervisor.py`, `worker/__main__.py`**

- [ ] **Step 4: Run tests to verify they pass and commit**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/integration/test_queue_and_worker.py -v`
Expected: PASS
Commit: `feat(worker): add SQLiteJobQueue, file lock, supervisor, and spawned child runner`

---

### Task 9: FastAPI `/api/v1` Endpoints, Direct Streaming Upload, Idempotency & Full Integration Suite

**Files:**
- Create: `backend/app/api/__init__.py`
- Create: `backend/app/api/schemas.py`
- Create: `backend/app/api/deps.py`
- Create: `backend/app/services/jobs.py`
- Create: `backend/app/api/routes/__init__.py`
- Create: `backend/app/api/routes/health.py`
- Create: `backend/app/api/routes/auth.py`
- Create: `backend/app/api/routes/jobs.py`
- Create: `backend/app/main.py`
- Test: `backend/tests/integration/test_api_end_to_end.py`

**Interfaces:**
- Consumes: All modules from Tasks 1–8
- Produces:
  - `create_app(settings: Settings | None = None) -> FastAPI`
  - Endpoints: `GET /api/v1/health`, `GET /api/v1/system/status`, `POST /api/v1/auth/verify`, `POST /api/v1/jobs`, `GET /api/v1/jobs`, `GET /api/v1/jobs/{id}`, `GET /api/v1/jobs/{id}/result`, `GET /api/v1/jobs/{id}/export`, `DELETE /api/v1/jobs/{id}`

- [ ] **Step 1: Write failing integration tests in `backend/tests/integration/test_api_end_to_end.py`**

Cover:
- `GET /api/v1/health` returns `200 {"status": "ok"}` without auth.
- Protected endpoints return `401 UNAUTHORIZED` without valid `X-API-Key`.
- `POST /api/v1/auth/verify` and `GET /api/v1/system/status` (checks capabilities, ffmpeg_version, allowed_models, licenses, queue_length).
- `POST /api/v1/jobs` direct streaming upload with real WAV file -> `202`, computes `input_sha256` & `input_quick_hash`, supports `Idempotency-Key` (same payload returns same job; different payload returns `409 IDEMPOTENCY_CONFLICT`).
- Direct upload exceeding `MAX_DIRECT_UPLOAD_BYTES` -> `413 USE_CHUNKED_UPLOAD` and cleans up partial file.
- Unsupported extension -> `400 UNSUPPORTED_EXTENSION`; disallowed model -> `400 MODEL_NOT_ALLOWED`; diarization when unavailable -> `400 DIARIZATION_UNAVAILABLE`.
- Full E2E flow: `POST /api/v1/jobs` -> worker processes in spawned child -> `GET /api/v1/jobs/{id}` (`completed`, metrics, detected_language) -> `GET /api/v1/jobs/{id}/result?include_words=false` vs `true` -> `GET /api/v1/jobs/{id}/export?format=txt|srt|vtt|json` -> `DELETE /api/v1/jobs/{id}` (`204`).
- State rules: `GET /result` on queued job -> `409 JOB_NOT_READY`; `DELETE` on active job -> `409 JOB_ACTIVE`; `GET /export?variant=translated` without translation -> `409 TRANSLATION_NOT_AVAILABLE`.
- API isolation test: `sys.modules` contains none of `torch`, `ctranslate2`, `faster_whisper`, `pyannote`, `whisperx` after creating and exercising the FastAPI app.

- [ ] **Step 2: Run test to verify it fails**

Run: `backend/.venv/Scripts/pytest.exe backend/tests/integration/test_api_end_to_end.py -v`
Expected: FAIL

- [ ] **Step 3: Implement `schemas.py`, `deps.py`, `services/jobs.py`, routes, and `main.py`**

- [ ] **Step 4: Run entire Level 1 test suite and verify all green**

Run: `backend/.venv/Scripts/pytest.exe backend/tests -v`
Expected: All tests PASS with 0 errors and clean output.

- [ ] **Step 5: Commit**

Commit: `feat(api): add FastAPI v1 endpoints, direct streaming upload, idempotency, and E2E tests`

---

## Self-Review Checklist (Spec Coverage for Milestone 1A)

- [x] API `/api/v1` (`health`, `system/status`, `auth/verify`, `jobs` CRUD/result/export) → Task 9
- [x] Direct upload ≤ 200 MB with streaming size cutoff & disk pre-check → Tasks 5, 9
- [x] SQLite WAL + SQLAlchemy 2.x + Alembic → Task 2
- [x] DB-backed `SQLiteJobQueue` with atomic claim, lease, heartbeat, reaper → Task 8
- [x] Worker supervisor (`worker.lock`) + spawned child process per job + API ML isolation → Tasks 8, 9
- [x] Safe `MediaProcessor` (`ffprobe` + `FFmpeg`, demuxer allowlist, timeouts, WAV duration fallback) → Task 5
- [x] `TranscriptionEngine` (`faster-whisper` + `FakeTranscriptionEngine` + hallucination flagging + atomic `result.json`) → Task 7
- [x] Subtitle segmenter + deterministic TXT/SRT/VTT/JSON exporters → Task 6
- [x] License-governed `ModelManager` + `registry.yaml` + CI test + `download_models.py` → Task 4
- [x] API key security + CLI (`keys`, `jobs purge`, `doctor`, `licenses report`) → Tasks 3, 4
- [x] Normative `a2t-qh-v1` + shared vectors `docs/specs/quick-hash-vectors.json` → Task 5
- [x] Level 1 tests (unit + contract + integration) → Tasks 1–9
