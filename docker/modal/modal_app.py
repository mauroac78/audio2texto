"""Audio2text en Modal (parte 2). Guía: docs/modal.md. Plan: docs/superpowers/plans/2026-12-18-modal.md.

Partes:
- ``web``: la API y la interfaz en CPU. Un solo contenedor (el límite de pedidos se lleva en
  memoria), que se apaga sin uso. No monta el Volume de datos: usa su API con una copia local.
- ``process_queue``: la GPU. Toma trabajos hasta vaciar la cola y termina. La enciende la web
  cuando un trabajo queda listo; hay hasta ``MAX_GPUS`` a la vez, con un trabajo cada una.
- ``check_queue``: cada 30 minutos recupera trabajos interrumpidos, aplica la retención y
  enciende la GPU si quedó algo en la cola.
- ``download_models`` y ``migrate``: se corren a mano al publicar.

Antes de publicar (desde la raíz del repositorio; Modal exige una tarjeta cargada para la GPU):
    cd web; npm run build; cd ..
    python -m modal run docker/modal/modal_app.py::download_models   # una vez
    python -m modal run docker/modal/modal_app.py::migrate           # en cada versión nueva
    python -m modal deploy docker/modal/modal_app.py

El Secret ``a2t-secretos`` (lo crea el dueño en Modal, nunca pasa por el repositorio) lleva:
    DATABASE_URL         cadena «pooled» de Neon (la de la app)
    DATABASE_URL_DIRECT  la directa, sin «-pooler» (la de las migraciones)
    HF_TOKEN             token de Hugging Face (para descargar pyannote)
    BOOTSTRAP_API_KEY    la clave del administrador, generada en la PC del dueño
    DEEPSEEK_API_KEY     opcional: con ella aparece «Resumen» en cada transcripción
"""

from __future__ import annotations

from pathlib import Path

import modal

APP_NAME = "audio2text"
GPU = "L4"
# Cuántos audios se procesan a la vez, cada uno en su GPU. Se paga por el tiempo que cada una está
# prendida: subirlo no encarece cada audio, pero sube lo máximo que se puede gastar por hora
MAX_GPUS = 2
DATA_VOLUME = "a2t-datos"
MODELS_VOLUME = "a2t-modelos"
SECRET = "a2t-secretos"

# Modelos que se descargan al Volume y los que la app ofrece
MODELS = [
    "whisper-small",
    "whisper-large-v3-turbo",
    "pyannote-speaker-diarization-community-1",
    "argos-opus",
    "hy-mt3-1.8b",
]

COMMON_ENV = {
    "PYTHONUNBUFFERED": "1",
    # El código de la app (también para el proceso hijo que transcribe cada trabajo)
    "PYTHONPATH": "/app/backend",
    "MODELS_DIR": "/models",
    "ARGOS_PACKAGES_DIR": "/models/translation/argos-opus",
    "HF_HUB_OFFLINE": "1",
    "EMBEDDED_WORKER": "false",
    # Fijos en Modal: cada clave ve solo sus trabajos, y hay límite de pedidos (sección 6.4)
    "SCOPE_JOBS_BY_KEY": "true",
    "RATE_LIMIT_ENABLED": "true",
    # Modal ya entrega la IP real de cada persona en la conexión (verificado); los encabezados
    # X-Real-IP y Forwarded los puede inventar quien llama, así que no se les cree
    "TRUST_PROXY_HEADERS": "false",
    "ALLOWED_MODELS": "small,large-v3-turbo",
    "DEFAULT_WHISPER_MODEL": "large-v3-turbo",
    "TRANSLATOR_BACKEND": "hymt3",
    "DEFAULT_DIARIZATION_MODEL": "pyannote-community-1",
    "KEEP_ORIGINAL_MEDIA": "false",
    "KEEP_PLAYBACK_AUDIO": "true",
    "EXTRACT_VIDEO_FRAMES": "true",
    "DEPLOYMENT": "modal",
    "MODAL_VOLUME_NAME": DATA_VOLUME,
    "MODAL_APP_NAME": APP_NAME,
    "MODAL_GPU_FUNCTION": "process_queue",
}
# La web y la revisión periódica: copia local, Volume por API, GPU encendida a pedido
WEB_ENV = {
    "DATA_DIR": "/tmp/a2t-data",
    "FILE_SYNC": "modal-api",
    "JOB_DISPATCHER": "modal",
    "MODAL_MAX_GPUS": str(MAX_GPUS),
    "WEB_DIST_DIR": "/app/web/dist",
    # Modal limita cada conexión a ~0,3 MB/s: el navegador sube por 8 WebSocket a la vez
    "UPLOAD_CHANNELS": "8",
}
# La GPU: Volume montado; el audio de trabajo, en su propio disco
GPU_ENV = {
    "DATA_DIR": "/data",
    "FILE_SYNC": "modal-mount",
    "WORK_DIR": "/tmp/a2t-work",
    "DEVICE": "cuda",
    "COMPUTE_TYPE": "float16",
    "ASR_MODE": "sequential",
    "GPU_MEMORY_MODE": "sequential",
    "DIARIZATION_CPU_FALLBACK": "true",
    "USE_HUB_KERNELS": "NO",
}

BACKEND_IGNORE = ["**/__pycache__", "**/*.pyc", "data", "tests", ".env", ".venv", "*.egg-info"]

if modal.is_local():
    ROOT = Path(__file__).resolve().parents[2]
    BACKEND = ROOT / "backend"
    WEB_DIST = ROOT / "web" / "dist"
    if not (WEB_DIST / "index.html").is_file():
        raise SystemExit("Falta la interfaz compilada: corré 'npm run build' en web/ antes de publicar.")
else:  # dentro del contenedor: donde quedaron copiados
    ROOT = Path("/app")
    BACKEND = ROOT / "backend"
    WEB_DIST = ROOT / "web" / "dist"

web_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install_from_pyproject(str(BACKEND / "pyproject.toml"), optional_dependencies=["api", "postgres"])
    .env({**COMMON_ENV, **WEB_ENV})
    .workdir("/app/backend")
    .add_local_dir(WEB_DIST, "/app/web/dist")
    .add_local_dir(BACKEND, "/app/backend", ignore=BACKEND_IGNORE)
)

gpu_image = (
    modal.Image.from_registry("nvidia/cuda:12.8.1-cudnn-runtime-ubuntu22.04", add_python="3.11")
    .apt_install("ffmpeg", "libsndfile1")
    .pip_install(
        "torch>=2.8,<3", "torchaudio>=2.8,<3", index_url="https://download.pytorch.org/whl/cu128"
    )
    .pip_install_from_pyproject(
        str(BACKEND / "pyproject.toml"),
        optional_dependencies=["api", "postgres", "worker-gpu", "diarization", "translation-llm"],
    )
    .pip_install("sentencepiece>=0.2.0,<1.0.0")
    .env({**COMMON_ENV, **GPU_ENV})
    .workdir("/app/backend")
    .add_local_dir(BACKEND, "/app/backend", ignore=BACKEND_IGNORE)
)

app = modal.App(APP_NAME)
data_volume = modal.Volume.from_name(DATA_VOLUME, create_if_missing=True, version=2)
models_volume = modal.Volume.from_name(MODELS_VOLUME, create_if_missing=True)
secrets = [modal.Secret.from_name(SECRET)]


@app.function(
    image=web_image,
    secrets=secrets,
    volumes={"/models": models_volume.read_only()},
    max_containers=1,
    scaledown_window=15 * 60,
    timeout=60 * 60,
)
# Cada WebSocket de una subida ocupa un lugar (8 por archivo)
@modal.concurrent(max_inputs=120)
@modal.asgi_app()
def web():
    from app.core.config import get_settings
    from app.core.worker_info import write_worker_info
    from app.main import create_app

    # La web corre sin placa y no ve los archivos de la GPU: «Acerca de» → «Servidor» muestra lo que
    # se deja acá, que es con lo que se enciende process_queue
    gpu_settings = {key.lower(): GPU_ENV[key] for key in ("DEVICE", "COMPUTE_TYPE", "ASR_MODE")}
    write_worker_info(get_settings().model_copy(update=gpu_settings), gpu_name=f"NVIDIA {GPU}")
    return create_app()


@app.function(
    image=gpu_image,
    gpu=GPU,
    secrets=secrets,
    volumes={"/data": data_volume, "/models": models_volume.read_only()},
    max_containers=MAX_GPUS,
    timeout=24 * 60 * 60,
)
def process_queue() -> int:
    from app.core.config import get_settings
    from app.db.session import create_db_engine
    from app.worker.supervisor import WorkerSupervisor

    settings = get_settings()
    engine = create_db_engine(settings.resolved_database_url)
    try:
        return WorkerSupervisor(settings=settings, engine=engine).run_until_empty()
    finally:
        engine.dispose()


@app.function(image=web_image, secrets=secrets, schedule=modal.Period(minutes=30), timeout=10 * 60)
def check_queue() -> dict:
    """Red de seguridad. Cada revisión despierta la base de Neon unos 5 minutos: con 30 minutos
    son unas 4 horas por día, dentro de las 100 horas gratis por mes."""
    from app.core.config import get_settings
    from app.db.session import create_db_engine
    from app.queue.factory import create_job_queue
    from app.services.dispatcher import start_gpus
    from app.services.retention import RetentionService
    from app.services.storage import StorageService

    settings = get_settings()
    engine = create_db_engine(settings.resolved_database_url)
    try:
        storage = StorageService(settings)
        queue = create_job_queue(
            engine=engine,
            lease_duration_seconds=settings.lease_duration_seconds,
            max_attempts=settings.job_max_attempts,
        )
        reaped = queue.reap_expired_leases(storage)
        maintenance = RetentionService(settings, engine, storage).run_maintenance()
        ready = queue.ready_length()
        started = start_gpus(process_queue, ready, MAX_GPUS)
        return {"reaped": reaped, "ready": ready, "gpus_started": started, **maintenance}
    finally:
        engine.dispose()


@app.function(image=web_image, secrets=secrets, timeout=10 * 60)
def migrate() -> None:
    """alembic upgrade head contra la cadena directa (el pooler no sirve para migrar)."""
    import os
    import subprocess

    env = dict(os.environ)
    env["DATABASE_URL"] = os.environ.get("DATABASE_URL_DIRECT") or os.environ["DATABASE_URL"]
    subprocess.run(["alembic", "upgrade", "head"], cwd="/app/backend", env=env, check=True)


@app.function(image=gpu_image, secrets=secrets, volumes={"/models": models_volume}, timeout=3 * 60 * 60)
def download_models() -> None:
    import os
    import subprocess

    env = dict(os.environ, HF_HUB_OFFLINE="0", ALLOW_NONCOMMERCIAL_MODELS="false")
    subprocess.run(
        ["python", "scripts/download_models.py", "--models", *MODELS],
        cwd="/app/backend",
        env=env,
        check=True,
    )
    models_volume.commit()


@app.function(image=web_image, secrets=secrets, timeout=120)
def check_secret() -> dict:
    """Revisa el Secret sin mostrar ningún valor: qué falta y si la base responde."""
    import os

    from sqlalchemy import text

    from app.core.config import Settings
    from app.db.session import create_db_engine

    names = ["DATABASE_URL", "DATABASE_URL_DIRECT", "HF_TOKEN", "BOOTSTRAP_API_KEY"]
    out: dict = {"faltan": [n for n in names if not os.environ.get(n, "").strip()]}
    pooled = os.environ.get("DATABASE_URL", "").strip()
    direct = os.environ.get("DATABASE_URL_DIRECT", "").strip()
    out["pooled_tiene_pooler"] = "-pooler." in pooled
    out["directa_sin_pooler"] = bool(direct) and "-pooler." not in direct
    out["directa_igual_salvo_pooler"] = bool(direct) and pooled.replace("-pooler.", ".") == direct
    out["clave_empieza_con_a2t"] = os.environ.get("BOOTSTRAP_API_KEY", "").startswith("a2t_")
    out["clave_largo_ok"] = len(os.environ.get("BOOTSTRAP_API_KEY", "")) >= 32
    out["resumenes_configurados"] = bool(os.environ.get("DEEPSEEK_API_KEY", "").strip())
    out["hf_token_empieza_con_hf"] = os.environ.get("HF_TOKEN", "").startswith("hf_")
    for label, url in (("base_pooled", pooled), ("base_directa", direct)):
        if not url:
            continue
        try:
            engine = create_db_engine(Settings(database_url=url).resolved_database_url)
            with engine.connect() as conn:
                version = conn.execute(text("show server_version")).scalar()
            engine.dispose()
            out[label] = f"responde (Postgres {version})"
        except Exception as exc:  # noqa: BLE001
            out[label] = f"ERROR {type(exc).__name__}"
    import json

    print("REVISION_SECRETO " + json.dumps(out, ensure_ascii=False))
    return out
