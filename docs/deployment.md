# Audio2text — Guía de Despliegue con Docker y PostgreSQL (Etapa 2)

Esta guía describe cómo desplegar **Audio2text** en contenedores Docker con **PostgreSQL 16** (cola `FOR UPDATE SKIP LOCKED`), caché de modelos montada en solo lectura (`HF_HUB_OFFLINE=1`), *rate limiting* activo y acceso remoto seguro.

---

## 1. Arquitectura de contenedores

| Servicio | Imagen / Dockerfile | Rol | Librerías ML |
|---|---|---|---|
| `db` | `postgres:16-alpine` | Base de datos y cola transaccional (`FOR UPDATE SKIP LOCKED`) | No |
| `api` | [docker/Dockerfile.api](../docker/Dockerfile.api) | FastAPI + Web SPA compilada (`web/dist`) + `ffprobe`/Alembic | **No** (imagen slim) |
| `worker-cpu` | [docker/Dockerfile.worker-cpu](../docker/Dockerfile.worker-cpu) | Procesa jobs en CPU (`int8` + diarización + Argos) | Sí (CPU) |
| `worker-gpu` | [docker/Dockerfile.worker-gpu](../docker/Dockerfile.worker-gpu) | Procesa jobs en GPU NVIDIA (`CUDA 12.8 + cuDNN 9`, `float16`; driver ≥ 570, incluye RTX 50) | Sí (CUDA) |
| `caddy` | `caddy:2-alpine` + [docker/Caddyfile](../docker/Caddyfile) | Reverse proxy HTTPS automático (perfil `--profile https`) | No |

> **Importante sobre SQLite WAL (§5):** SQLite en modo WAL requiere un sistema de archivos local. En despliegues multi-contenedor con Docker se recomienda siempre **PostgreSQL 16** (`db`), que ya viene preconfigurado en [docker/docker-compose.yml](../docker/docker-compose.yml).

---

## 2. Preparación de modelos offline en el host

Los contenedores montan `MODELS_HOST_DIR` en `/models:ro` (solo lectura) con `HF_HUB_OFFLINE=1`. Antes del primer arranque descargá los modelos en el host (o dentro de un contenedor puntual con acceso de escritura a `/models`):

```bash
# Opción A: desde backend/.venv en el host Linux
cd backend
python scripts/download_models.py --models tiny base small medium large-v3-turbo
python scripts/download_models.py --models argos --argos-pairs es-en en-es es-pt pt-es
# Diarización (modelos con acceso restringido): requiere HF_TOKEN en backend/.env tras aceptar sus condiciones en Hugging Face.
# Por defecto se usa community-1 (pyannote.audio 4, CC-BY-4.0); sus rutas internas son relativas y funcionan en el contenedor sin cambios.
python scripts/download_models.py --models pyannote-community-1
# Opcional, modelo anterior (también requiere aceptar segmentation-3.0):
python scripts/download_models.py --models pyannote-3.1
```

> **Nota para diarización en contenedores (solo pyannote-3.1):** `pyannote-speaker-diarization-3.1/config.yaml` referencia rutas locales a `segmentation/pytorch_model.bin` y `embedding/pytorch_model.bin`. Si descargaste los modelos fuera del contenedor, verificá que `embedding:` y `segmentation:` en `config.yaml` apunten a `/models/diarization/pyannote-speaker-diarization-3.1/embedding/pytorch_model.bin` y `/models/diarization/pyannote-speaker-diarization-3.1/segmentation/pytorch_model.bin`.

---

## 3. Arranque rápido (CPU o GPU NVIDIA)

1. Copiá la plantilla de entorno dentro de `docker/`:
   ```bash
   cp docker/.env.docker.example docker/.env
   ```
   Editá `POSTGRES_PASSWORD` (obligatorio cambiar la clave por defecto) y `MODELS_HOST_DIR`. Opcional: `DATA_HOST_DIR` guarda los trabajos procesados en una carpeta del host en lugar del volumen `app_data`.

2. **Perfil solo CPU:**
   ```bash
   docker compose -f docker/docker-compose.yml --env-file docker/.env --profile cpu up -d --build
   ```

3. **Perfil GPU NVIDIA** *(requiere NVIDIA Driver + `nvidia-container-toolkit` instalado en el host Linux)*:
   En `docker/.env`, ajustá `ALLOWED_MODELS=tiny,base,small,medium,large-v3,large-v3-turbo` y `DEFAULT_WHISPER_MODEL=large-v3-turbo`, luego ejecutá:
   ```bash
   docker compose -f docker/docker-compose.yml --env-file docker/.env --profile gpu up -d --build
   ```

4. **Creá la primera API Key de administración:**
   ```bash
   docker compose -f docker/docker-compose.yml exec api python -m app.cli keys create --label prod-web
   ```
   Guardá la clave `a2t_...` (se muestra una única vez).

---

## 4. Acceso remoto seguro

### Opción A — VPN privada (Tailscale / WireGuard, **recomendado**)
- Dejá `API_BIND_IP=127.0.0.1` (o la IP de la interfaz Tailscale/WireGuard del servidor) y `TRUST_PROXY_HEADERS=false`.
- El puerto `8000` queda accesible solo dentro de tu red privada sin exponer el servicio a internet.
- En la app web o móvil apuntá directamente a `http://<IP-Tailscale-o-WireGuard>:8000` (o HTTPS vía `tailscale serve`).

### Opción B — Dominio público con Caddy HTTPS (`--profile https`)
1. Apuntá el DNS de tu dominio (`A` / `AAAA`) al servidor y asegurate de abrir los puertos `80` y `443`.
2. En `docker/.env`, configurá:
   - `AUDIO2TEXT_DOMAIN=audio2text.tu-dominio.com`
   - `TRUST_PROXY_HEADERS=true` *(para que el rate limiter distinga clientes reales vía `X-Forwarded-For` de Caddy)*
   - `RATE_LIMIT_ENABLED=true`
3. Levantá el stack con Caddy incluido:
   ```bash
   docker compose -f docker/docker-compose.yml --env-file docker/.env --profile gpu --profile https up -d --build
   ```
4. Caddy emitirá y renovará certificados Let's Encrypt automáticamente, permitiendo subidas directas de hasta `220 MB` y chunks reanudables de hasta `5 GB`.

---

## 5. Verificación operativa

```bash
# Estado de contenedores
docker compose -f docker/docker-compose.yml ps

# Healthcheck mínimo público
curl -fsS http://127.0.0.1:8000/api/v1/health

# Inventario de licencias vigentes (§10.4)
docker compose -f docker/docker-compose.yml exec api python -m app.cli licenses report
```
