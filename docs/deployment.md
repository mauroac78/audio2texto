# Audio2text — Guía de Despliegue con Docker y PostgreSQL (Etapa 2)

Esta guía describe cómo desplegar **Audio2text** en contenedores Docker con **PostgreSQL 16** (cola `FOR UPDATE SKIP LOCKED`), caché de modelos montada en solo lectura (`HF_HUB_OFFLINE=1`), *rate limiting* activo y acceso remoto seguro. Para publicarla en internet sin una PC prendida, ver la [guía de Modal](modal.md).

---

## 1. Arquitectura de contenedores

| Servicio | Imagen / Dockerfile | Rol | Librerías ML |
|---|---|---|---|
| `db` | `postgres:16-alpine` | Base de datos y cola transaccional (`FOR UPDATE SKIP LOCKED`) | No |
| `api` | [docker/Dockerfile.api](../docker/Dockerfile.api) | FastAPI + Web SPA compilada (`web/dist`) + `ffprobe`/Alembic | **No** (imagen slim) |
| `worker-cpu` | [docker/Dockerfile.worker-cpu](../docker/Dockerfile.worker-cpu) | Procesa jobs en CPU (`int8` + diarización + Argos) | Sí (CPU) |
| `worker-gpu` | [docker/Dockerfile.worker-gpu](../docker/Dockerfile.worker-gpu) | Procesa jobs en GPU NVIDIA (`CUDA 12.8 + cuDNN 9`, `float16`; driver ≥ 570, compute capability ≥ 7.5: de RTX 20 / GTX 16 a RTX 50) | Sí (CUDA) |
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
# Traductor de mejor calidad (Hy-MT3 1.8B, Apache-2.0, ~3,6 GB; ~4 GB de VRAM en GPU):
python scripts/download_models.py --models hymt3
# Diarización (modelos con acceso restringido): requiere HF_TOKEN en backend/.env tras aceptar sus condiciones en Hugging Face.
# Por defecto se usa community-1 (pyannote.audio 4, CC-BY-4.0); sus rutas internas son relativas y funcionan en el contenedor sin cambios.
python scripts/download_models.py --models pyannote-community-1
# Opcional, modelo anterior (también requiere aceptar segmentation-3.0):
python scripts/download_models.py --models pyannote-3.1
```

**Traductores.** Cada transcripción puede elegir entre los traductores descargados: Argos (rápido, más literal) y Hy-MT3 (más natural, tarda unos minutos por hora de audio; pensado para GPU). `TRANSLATOR_BACKEND` define el que viene elegido; si no está descargado, se usa el primero que sí. El instalador de Windows baja Hy-MT3 y lo deja por defecto en el modo GPU; en CPU queda Argos. Comparación medida en una RTX 5080 (COMET sobre 200 oraciones de noticias por dirección): Argos 81,3 en→es y 84,2 es→en; Hy-MT3 86,4 y 87,2.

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
   docker compose -f docker/docker-compose.yml exec api python -m app.cli keys create --label prod-web --admin
   ```
   Guardá la clave `a2t_...` (se muestra una única vez). Las demás se crean desde la app, en **Usuarios**. Para que cada persona vea solo sus trabajos, poné `SCOPE_JOBS_BY_KEY=true` en `docker/.env` antes de compartirla.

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

---

## 6. Instalador de Windows (una PC nueva, GPU o CPU)

Para instalar Audio2text en otra PC con Windows 10 22H2 o Windows 11 (x64) sin hacer los pasos anteriores a mano. Es una herramienta personal: no está firmada ni se distribuye a terceros. Diseño completo: [spec del instalador](superpowers/specs/2026-12-11-instalador-windows-docker-design.md).

**Uso:** copiá [install/Instalar-Audio2text.bat](../install/Instalar-Audio2text.bat) a la PC y ejecutalo con doble clic. Si `install.ps1` no está al lado, el `.bat` lo descarga de `master` en GitHub, junto con sus módulos, en `%LOCALAPPDATA%\Audio2text\installer`. El instalador pide permisos de administrador (UAC) y:

1. Detecta si hay una GPU NVIDIA utilizable y elige el modo **GPU** o **CPU**, explicando por qué. La placa tiene que ser de generación Turing o posterior (compute capability ≥ 7.5: RTX 20, GTX 16 y más nuevas), porque la imagen de GPU no trae código para las anteriores (GTX 10 / Pascal, Volta): con una de esas instala para CPU, aunque el driver esté al día. Con una placa compatible hace falta driver ≥ 570; si falta, abre la página oficial de NVIDIA u ofrece seguir en CPU.
2. Pregunta la carpeta de instalación (sugerida `C:\Audio2text`) y verifica espacio, RAM, virtualización e internet.
3. Instala WSL2 y Docker Desktop si faltan. Si hace falta reiniciar, sigue solo al volver a iniciar sesión.
4. Baja el código, construye las imágenes del modo, descarga los modelos, levanta la app en `http://127.0.0.1:8000`, crea la API key y corre una prueba de rendimiento.

Pide una sola cosa en el medio: el token de Hugging Face para la identificación de hablantes (pyannote). Se puede dejar vacío. El token no se guarda en disco ni en el log.

| En la carpeta elegida | Contenido |
|---|---|
| `app\` | Código, con `app\docker\.env` (configuración del modo; se conserva al reinstalar) |
| `models\` | Modelos de Whisper, pyannote y Argos |
| `data\` | Trabajos procesados (`DATA_HOST_DIR`). La base de datos queda en el volumen `pg_data` de Docker |
| `benchmarks\` | Informes de la prueba de rendimiento (`.md`, `.csv` y resumen) |
| `api-key.txt` | API key creada por el instalador, legible solo por el usuario |

Estado en `%LOCALAPPDATA%\Audio2text\install-state.json` y logs en `%LOCALAPPDATA%\Audio2text\logs\`. Si una etapa falla, el instalador muestra el comando, las últimas líneas de su salida y la ruta del log. Al volver a ejecutarlo, retoma desde esa etapa.

**Opciones** (se pasan al `.bat` o a `install\install.ps1`):

```powershell
# Simulación: detecta el modo, corre las verificaciones y muestra el plan, sin instalar nada
.\Instalar-Audio2text.bat -DryRun -InstallDir C:\Audio2text

# Forzar el modo o la carpeta
.\Instalar-Audio2text.bat -Mode Cpu -InstallDir D:\Audio2text

# Repetir solo la prueba de rendimiento sobre una instalación existente
.\Instalar-Audio2text.bat -Benchmark

# Instalar desde otra rama (instalador y código): variable A2T_REF o -Ref
$env:A2T_REF = 'feat/instalador-windows'; .\Instalar-Audio2text.bat
```

Códigos de salida: `0` bien, `1` falló una etapa (ver el log), `2` cancelado, `3` no pasó las verificaciones previas.

**Detener, iniciar y desinstalar** (desde la carpeta de instalación):

```powershell
docker compose -p audio2text -f app\docker\docker-compose.yml --env-file app\docker\.env --profile gpu stop    # o --profile cpu
docker compose -p audio2text -f app\docker\docker-compose.yml --env-file app\docker\.env --profile gpu up -d
docker compose -p audio2text -f app\docker\docker-compose.yml --env-file app\docker\.env --profile gpu down -v # y después borrar la carpeta
```

> El instalador descarga el código de `master` (o de la rama indicada): los cambios de Docker que necesita tienen que estar en esa rama.

## 7. Resúmenes con DeepSeek (opcional)

Con una clave de DeepSeek, cada transcripción terminada tiene un botón **Resumen**. Trae siempre un párrafo, los puntos principales con su minuto y una descripción corta para la lista; en un cuadro se puede pedir cualquier otra cosa sobre el texto. Al usarlo se manda a DeepSeek el texto de esa transcripción, con los nombres de los hablantes, y lo que se pidió; el audio y el nombre del archivo, no. Lo cobra DeepSeek en tu cuenta, y el resumen queda guardado.

1. Abrí la configuración con el Bloc de notas (en la instalación de Windows; si elegiste otra carpeta, cambiá la ruta):

   ```powershell
   notepad C:\Audio2text\app\docker\.env
   ```

2. Agregá una línea con tu clave, sin comillas ni espacios, y guardá: `DEEPSEEK_API_KEY=tu_clave`. El actualizador la conserva.
3. Aplicá el cambio:

   ```powershell
   docker compose -p audio2text -f C:\Audio2text\app\docker\docker-compose.yml --env-file C:\Audio2text\app\docker\.env up -d api
   ```

Para apagarlo, dejá la línea vacía (`DEEPSEEK_API_KEY=`) y repetí el paso 3. Con `SUMMARY_BASE_URL` y `SUMMARY_MODEL` se puede usar otro servicio compatible con OpenAI.

## 8. Actualizar una instalación y volver a la versión anterior

Para pasar una instalación hecha con el instalador a una versión publicada en [GitHub Releases](https://github.com/mauroac78/audio2texto/releases). Diseño completo: [spec del actualizador](superpowers/specs/2026-12-13-actualizador-design.md).

**Uso:** menú Inicio → **Actualizar Audio2text** (o `app\install\Actualizar-Audio2text.bat` en la carpeta de instalación) y elegí:

1. **Actualizar a la última versión.** Muestra la versión instalada, la última publicada y qué cambia entre las dos, y pide confirmación. Después:
   - Respalda la base de datos y `app\docker\.env` en `respaldos\<fecha>_<versión>\` (se guardan los últimos 3).
   - Guarda el código actual en `app-anterior\` y las imágenes con la etiqueta `:anterior`.
   - Baja la versión por su etiqueta (`vX.Y.Z`), baja modelos solo si cambió la lista de modelos y construye las imágenes. La app vieja sigue funcionando mientras tanto; el corte es de menos de un minuto, al final.
   - Verifica que la app informe la versión nueva, que la base esté en la última migración y que sigan todas las transcripciones.
   - **Si algo falla después del respaldo, vuelve sola a la versión anterior** (imágenes, código y base) y lo informa.
2. **Volver a la versión anterior.** Vuelve a la versión que había antes de la última actualización, con la base de ese momento. Antes de confirmar avisa cuántas transcripciones se crearon o corrigieron desde entonces, porque esos cambios dejan de aparecer (los archivos de `data\` no se borran). Se puede usar una vez por actualización.

No actualiza si hay una transcripción procesándose: avisa y termina sin tocar nada (las que están en cola no impiden actualizar). No hace falta ser administrador.

**Opciones** (se pasan al `.bat` o a `install\install.ps1`):

```powershell
# Ver qué haría, sin cambiar nada
.\Actualizar-Audio2text.bat -Update -DryRun

# Una versión publicada en particular, sin preguntas
.\Actualizar-Audio2text.bat -Update -Version 0.3.0 -Yes

# Volver a la versión anterior
.\Actualizar-Audio2text.bat -Rollback

# Solo para pruebas: instalar una rama en lugar de una versión publicada
.\Actualizar-Audio2text.bat -Update -Ref mi-rama
```

> **Hasta la 0.7.0, el acceso del menú Inicio falla** («No se puede mover el elemento porque está en uso»). Para salir de esas versiones, corré `Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update` en PowerShell.

> Una instalación 0.2.0 o anterior no tiene el actualizador en su carpeta: bajá [Actualizar-Audio2text.bat](../install/Actualizar-Audio2text.bat) y ejecutalo; descarga el resto de `master`. Desde la 0.3.0, el acceso del menú Inicio queda creado y se mantiene en cada actualización.

**Publicar una versión** (para que el actualizador la ofrezca):

1. Subir el número en `backend/pyproject.toml` y `web/package.json` (la API y la web lo leen de ahí) agregar la entrada en `CHANGELOG.md` y contar lo nuevo, en palabras simples, en `web/src/lib/releaseNotes.ts` (es lo que muestra «Acerca de»; una prueba falla si falta). El README no lleva número de versión.
2. Unir a `master`, crear la etiqueta `vX.Y.Z` sobre el commit unido y publicar el release en GitHub con las notas del `CHANGELOG`. Los borradores y las versiones preliminares no se ofrecen.
3. Si la app está publicada en Modal, publicarla también ahí: [docs/modal.md](modal.md#5-actualizar).

## 9. Usuarios, administrador y trabajos privados

- **Roles.** Un *administrador* ve, pausa, cancela, edita y borra los trabajos de todos, pausa el procesamiento y crea o anula claves en **Usuarios**. Un *usuario* maneja los suyos. La primera clave de una instalación nueva es de administrador.
- **Dar una clave a otra persona.** En la app, **Usuarios**. La clave se muestra una sola vez.
- **Si perdiste la única clave de administrador**, creá otra desde la PC donde está instalada, con Audio2text en marcha:

  ```powershell
  docker exec audio2text-api-1 python -m app.cli keys create --label administrador --admin
  ```

  Sin Docker, desde `backend/`: `.\.venv\Scripts\python.exe -m app.cli keys create --label administrador --admin`. En Modal, la primera es la que pusiste en `BOOTSTRAP_API_KEY`.
- **Trabajos privados.** Por defecto (`SCOPE_JOBS_BY_KEY=false`) todas las claves ven todos los trabajos. Con `SCOPE_JOBS_BY_KEY=true` en `backend/.env` (o `docker/.env`) y un reinicio, cada clave ve solo los suyos. Los trabajos de una clave anulada los ve solo el administrador.
- **Si actualizás desde la 0.5.1 o anterior**, tus claves quedan como usuario y no hay ningún administrador. Elegí una, desde `backend/`:

  ```powershell
  .\.venv\Scripts\python.exe -m app.cli keys list
  .\.venv\Scripts\python.exe -m app.cli keys set-role <KEY_UUID> admin
  ```

  Con Docker: `docker compose -f docker/docker-compose.yml exec api python -m app.cli keys set-role <KEY_UUID> admin`.
- **Pausar** una transcripción que se está procesando la detiene; al reanudar conserva las etapas ya terminadas (texto, hablantes) y rehace la que estaba en curso. Pausar todo el procesamiento deja terminar las que ya empezaron.
