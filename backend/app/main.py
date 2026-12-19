from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.api.routes import admin, auth, dedup, health, jobs, uploads
from app.core.config import Settings, get_settings
from app.core.errors import AppError, register_error_handlers
from app.version import app_version
from app.core.logging import configure_logging, get_logger
from app.core.rate_limit import (
    SlidingWindowRateLimiter,
    classify_rate_limit_bucket,
    extract_client_ip,
)
from app.core.security import bootstrap_api_key_if_empty
from app.db.session import create_db_engine, create_session_factory, init_db
from app.models.manager import ModelManager
from app.queue.factory import create_job_queue
from app.services.dispatcher import create_job_dispatcher, may_make_a_job_ready
from app.services.storage import StorageService
from app.worker.supervisor import WorkerSupervisor

logger = get_logger("app.main")

API_DESCRIPTION = """La misma API que usa la página de Audio2text, para usarla desde otra aplicación.

Tocá **Authorize** y pegá tu clave para probar los pedidos desde acá. Son pedidos de verdad: lo que
mandes, cambies o borres queda hecho.

[Guía con ejemplos](https://github.com/mauroac78/audio2texto/blob/master/docs/api.md)"""

API_TAGS = [
    {"name": "jobs", "description": "Mandar un audio, ver cómo va y bajar el texto"},
    {"name": "uploads", "description": "Subir archivos grandes por partes"},
    {"name": "dedup", "description": "Reutilizar un archivo que ya se transcribió"},
    {"name": "auth", "description": "Comprobar una clave"},
    {"name": "system", "description": "Estado del servidor, modelos e idiomas"},
    {"name": "admin", "description": "Claves y cola de procesamiento (solo administradores)"},
]


class _ImmutableStaticFiles(StaticFiles):
    """Vite build assets carry a content hash in their filename, so they can be cached forever."""

    async def get_response(self, path, scope):  # type: ignore[override]
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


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
        job_queue = create_job_queue(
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
        app.state.dispatcher = create_job_dispatcher(
            cfg.job_dispatcher,
            cfg.modal_app_name,
            cfg.modal_gpu_function,
            ready_jobs=job_queue.ready_length,
            max_gpus=cfg.modal_max_gpus,
        )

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

    # FastAPI's own /docs loads its files from another site, which the CSP below blocks
    app = FastAPI(
        title="API de Audio2text",
        description=API_DESCRIPTION,
        version=app_version(),
        openapi_tags=API_TAGS,
        docs_url=None,
        redoc_url=None,
        lifespan=lifespan,
    )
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
    app.include_router(admin.router, prefix="/api/v1")

    if cfg.rate_limit_enabled:
        limiter = SlidingWindowRateLimiter(
            limits_per_minute={
                "auth": cfg.rate_limit_auth_per_minute,
                "write": cfg.rate_limit_write_per_minute,
                "chunk": cfg.rate_limit_chunk_per_minute,
            }
        )

        @app.middleware("http")
        async def rate_limit_middleware(request: Request, call_next):
            bucket = classify_rate_limit_bucket(request.method, request.url.path)
            if bucket is not None:
                client_ip = extract_client_ip(request, cfg.trust_proxy_headers)
                allowed, retry_after = limiter.allow(bucket, client_ip)
                if not allowed:
                    return JSONResponse(
                        status_code=429,
                        content={
                            "error": {
                                "code": "RATE_LIMITED",
                                "message": "Too many requests; please slow down and retry later.",
                                "details": {
                                    "bucket": bucket,
                                    "retry_after_seconds": retry_after,
                                },
                            }
                        },
                        headers={"Retry-After": str(retry_after)},
                    )
            return await call_next(request)

    @app.middleware("http")
    async def dispatch_middleware(request: Request, call_next):
        response = await call_next(request)
        if may_make_a_job_ready(request.method, request.url.path, response.status_code):
            dispatcher = getattr(request.app.state, "dispatcher", None)
            if dispatcher is not None:
                dispatcher.notify()
        return response

    @app.middleware("http")
    async def security_headers_middleware(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "worker-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; "
            "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
        )
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        return response

    web_dist = cfg.resolved_web_dist_dir
    index_html = web_dist / "index.html"
    if index_html.is_file():
        assets_dir = web_dist / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", _ImmutableStaticFiles(directory=str(assets_dir)), name="web-assets")

        # index.html must always be revalidated so a rebuilt UI shows up on the next load
        no_cache = {"Cache-Control": "no-cache"}

        api_docs_html = web_dist / "api-docs.html"
        if api_docs_html.is_file():

            @app.get("/docs", include_in_schema=False)
            def serve_api_docs() -> FileResponse:
                return FileResponse(api_docs_html, headers=no_cache)

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_spa(full_path: str) -> FileResponse:
            if full_path == "api" or full_path.startswith("api/"):
                raise AppError("NOT_FOUND", "API endpoint not found.", status_code=404)
            if full_path:
                candidate = (web_dist / full_path).resolve()
                if web_dist in candidate.parents and candidate.is_file():
                    return FileResponse(candidate, headers=no_cache)
            return FileResponse(index_html, headers=no_cache)

    return app


app = create_app()
