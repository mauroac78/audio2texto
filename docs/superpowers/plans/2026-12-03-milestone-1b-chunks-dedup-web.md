# Milestone 1B — Chunks, Deduplication & Web UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver Milestone 1B of Audio2text: resumable chunked uploads (`POST/GET/PATCH/DELETE /api/v1/uploads` + `POST /complete`), job cancellation & retry, optional Opus playback streaming (`Range`), retention & periodic purges, layered deduplication (`a2t-qh-v1` + `job_layers` + `dedup/lookup` + `jobs/from-existing`), and the React + TypeScript + Vite + Tailwind Web UI served by FastAPI with strict CSP headers.

**Architecture:** Extend `backend/` with isolated service modules (`retention.py`, `uploads.py`, `dedup.py`) and FastAPI route modules while keeping ML libraries completely out of the API process. Provision isolated Node 20/22 LTS inside `backend/.venv` (`nodejs-wheel`) to build and test `web/` without touching the system Node v14 installation.

**Tech Stack:** Python 3.11+, FastAPI, SQLAlchemy 2.x, SQLite WAL, FFmpeg, React 18, TypeScript, Vite, Tailwind CSS, Vitest, `@tanstack/react-virtual`.

**Spec:** [2026-12-03-audio2text-design-v2.md](file:///C:/Users/20264606080/Downloads/Audio2text/docs/superpowers/specs/2026-12-03-audio2text-design-v2.md)

## Global Constraints

- API process MUST NEVER import `torch`, `ctranslate2`, `faster_whisper`, `pyannote`, or `whisperx`.
- Every error (422, HTTPException, AppError) MUST use `{"error": {"code": "...", "message": "...", "details": {...}}}`.
- Client filenames are NEVER used in filesystem paths (`uploads/<upload_id>.part`, `jobs/<job_id>/input/original.<ext>`). All DB paths are relative to `DATA_DIR`.
- Normative `a2t-qh-v1` quick-hash must match `docs/specs/quick-hash-vectors.json` identically in both Python and TypeScript.
- Web UI: strict CSP (`default-src 'self'`), NO `dangerouslySetInnerHTML`, authenticated downloads via `fetch -> Blob -> URL.createObjectURL`.

---

## Steps

1. **Cancel, Retry, Playback (`Range`), Retention & Periodic Purges**
   - Files: `backend/app/services/retention.py`, `storage.py`, `jobs.py`, `routes/jobs.py`, `worker/child.py`, `queue/sqlite_queue.py`, `worker/supervisor.py`, `tests/integration/test_cancel_retry_retention.py`.
2. **Resumable Chunked Uploads**
   - Files: `backend/app/services/uploads.py`, `routes/uploads.py`, `schemas.py`, `main.py`, `tests/integration/test_chunked_uploads.py`.
3. **Layered Deduplication & Result Reuse (`§3.6` + `[D8]`)**
   - Files: `backend/app/services/dedup.py`, `routes/dedup.py`, `schemas.py`, `services/jobs.py`, `services/uploads.py`, `queue/sqlite_queue.py`, `worker/supervisor.py`, `worker/child.py`, `main.py`, `tests/unit/test_cache_keys.py`, `tests/integration/test_dedup.py`.
4. **Static Web Serving & Strict CSP Middleware**
   - Files: `backend/app/core/config.py`, `backend/app/main.py`, `tests/integration/test_static_web.py`.
5. **Provision Node 20/22 LTS & Scaffold `web/`**
   - Install `nodejs-wheel` in `backend/.venv`, scaffold Vite + React + TS + Tailwind + Vitest + typed API client.
6. **Normative `a2t-qh-v1` Quick-Hash, Cancelable Web Worker SHA-256 & Uploader Engine**
   - Files: `web/src/lib/sha256.ts`, `quickHash.ts`, `sha256.worker.ts`, `uploader.ts`, Vitest unit tests against `docs/specs/quick-hash-vectors.json`.
7. **Complete React Web UI, Production Build & Full Verification**
   - Files: `LoginView.tsx`, `UploadPanel.tsx`, `JobList.tsx`, `JobDetailView.tsx`, `App.tsx`, `npm test`, `npm run build`, full `pytest` suite.
