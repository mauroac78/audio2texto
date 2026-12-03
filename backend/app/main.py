from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes import auth, dedup, health, jobs, uploads
from app.core.config import Settings, get_settings
from app.core.errors import register_error_handlers
from app.core.logging import configure_logging, get_logger
from app.core.security import bootstrap_api_key_if_empty
from app.db.session import create_db_engine, create_session_factory, init_db
from app.models.manager import ModelManager
from app.queue.sqlite_queue import SQLiteJobQueue
from app.services.storage import StorageService
from app.worker.supervisor import WorkerSupervisor

logger = get_logger("app.main")


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or get_settings()
    configure_logging(cfg.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        storage = StorageService(cfg)
        storage.ensure_dirs()

        model_manager = ModelManager(cfg)
        model_manager.validate_startup()

        engine = create_db_engine(cfg.resolved_database_url)
        init_db(engine)
        session_factory = create_session_factory(engine)
        job_queue = SQLiteJobQueue(
            engine=engine,
            lease_duration_seconds=cfg.lease_duration_seconds,
            max_attempts=cfg.job_max_attempts,
        )

        with session_factory() as session:
            bootstrapped = bootstrap_api_key_if_empty(session, cfg)
            if bootstrapped and not cfg.bootstrap_api_key:
                logger.warning(
                    f"Bootstrap API key created (shown once): {bootstrapped}",
                    extra={"event": "BOOTSTRAP_API_KEY_CREATED"},
                )

        app.state.settings = cfg
        app.state.engine = engine
        app.state.session_factory = session_factory
        app.state.storage = storage
        app.state.model_manager = model_manager
        app.state.job_queue = job_queue

        supervisor: WorkerSupervisor | None = None
        if cfg.embedded_worker:
            supervisor = WorkerSupervisor(settings=cfg, engine=engine)
            supervisor.start_background()
        app.state.supervisor = supervisor

        try:
            yield
        finally:
            if supervisor is not None:
                supervisor.stop()
            engine.dispose()

    app = FastAPI(title="Audio2text API", version="0.1.0", lifespan=lifespan)
    register_error_handlers(app)

    if cfg.cors_origins_list:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=cfg.cors_origins_list,
            allow_credentials=False,
            allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
            allow_headers=["X-API-Key", "Idempotency-Key", "Content-Type", "X-Chunk-Offset", "X-Chunk-SHA256"],
        )

    app.include_router(health.router, prefix="/api/v1")
    app.include_router(auth.router, prefix="/api/v1")
    app.include_router(dedup.router, prefix="/api/v1")
    app.include_router(uploads.router, prefix="/api/v1")
    app.include_router(jobs.router, prefix="/api/v1")
    return app


app = create_app()
