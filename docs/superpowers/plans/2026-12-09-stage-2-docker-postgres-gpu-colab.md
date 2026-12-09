# Audio2text — Stage 2 Implementation Plan (Docker, PostgreSQL, GPU & Colab)

**Goal:** Implement Stage 2 of [2026-12-03-audio2text-design-v2.md](file:///C:/Users/20264606080/Downloads/Audio2text/docs/superpowers/specs/2026-12-03-audio2text-design-v2.md) (§1 Stage 2, §2, §3.4, §4.1, §5, §8, §9): PostgreSQL queue using `FOR UPDATE SKIP LOCKED`, configurable sliding-window rate limiting for external exposure, slim API + CPU/GPU worker Dockerfiles, Docker Compose with Caddy HTTPS / VPN-ready defaults, deployment documentation, and the Google Colab GPU benchmark notebook.

---

## Step 1 — PostgreSQL Job Queue & Portable Queue Factory (§3.4, §5)
- `backend/app/queue/base.py`: add optional `playback_relpath: str | None = None` to `JobQueue.complete_job`.
- `backend/app/queue/sql_base.py`: `BaseSQLJobQueue` containing shared ORM lifecycle methods (and `FOR UPDATE SKIP LOCKED` in `reap_expired_leases` on PostgreSQL).
- `backend/app/queue/sqlite_queue.py`: `SQLiteJobQueue(BaseSQLJobQueue)` with `BEGIN IMMEDIATE` `claim_next`.
- `backend/app/queue/postgres_queue.py`: `PostgresJobQueue(BaseSQLJobQueue)` with CTE + `FOR UPDATE SKIP LOCKED` + `UPDATE ... RETURNING` `claim_next`.
- `backend/app/queue/factory.py`: `create_job_queue(engine, ...)` selecting PostgreSQL or SQLite by dialect.
- Wire `create_job_queue` and `JobQueue` across `main.py`, `supervisor.py`, `deps.py`, `health.py`, `routes/jobs.py`, and `services/jobs.py`, plus `postgres` optional extra (`psycopg[binary]`) in `backend/pyproject.toml`.
- Tests (TDD): `backend/tests/unit/test_postgres_queue.py` (factory selection, SQL verification for `FOR UPDATE SKIP LOCKED`, JSON dict/str parsing, rollback on exception, Alembic PostgreSQL offline DDL compilation).

## Step 2 — Sliding-Window Rate Limiting (§4.1 E2)
- `backend/app/core/rate_limit.py`: thread-safe `SlidingWindowRateLimiter`, request classifier (`auth`, `chunk`, `write`, exempt `GET`/health/static), and client IP extractor respecting `TRUST_PROXY_HEADERS`.
- `backend/app/core/config.py` & `backend/app/main.py`: opt-in `RATE_LIMIT_ENABLED`, returning `429 RATE_LIMITED` + `Retry-After` in standard error format.
- Tests (TDD): `backend/tests/integration/test_rate_limit.py`.

## Step 3 — Containerization, Reverse Proxy & Deployment Guide (§2, §9)
- `.dockerignore`, `docker/Dockerfile.api` (slim, built SPA, `ffprobe`, zero ML packages), `docker/Dockerfile.worker-cpu`, `docker/Dockerfile.worker-gpu` (CUDA 12.4 + cuDNN), `docker/Caddyfile`, `docker/docker-compose.yml` (`db`, `api`, `worker-cpu`, `worker-gpu`, `caddy`, `:ro` models mount, `HF_HUB_OFFLINE=1`), `docker/.env.docker.example`, `docs/deployment.md`.
- Validate Compose config via `docker compose ... config --quiet`.

## Step 4 — Google Colab GPU Benchmark Notebook & Artifact Tests (§8, §9)
- `notebooks/benchmark_colab.ipynb`: GPU/CUDA check, repo clone & `worker-gpu` install, offline model download, sample manifest, `benchmark.py` runs across `float16`/`int8_float16` (`sequential` & `batched`), `MADLAD-400` vs `Argos` `chrF` comparison, and report export.
- `backend/tests/unit/test_stage2_artifacts.py`: validates notebook JSON, Compose config, Caddyfile, and slim API Dockerfile ML isolation.

## Step 5 — README Update & Complete Verification
- Update `README.md` with Stage 2 status, Docker/Colab sections, and test counts; run full fast pytest suite, slow smoke test, Vitest, and `docker compose config --quiet`.
