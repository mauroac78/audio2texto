# Audio2text

Plataforma privada y **100 % operativa offline** (una vez descargados los modelos) para transcribir audio y video local (desde minutos hasta grabaciones de varias horas), detectar automáticamente el idioma, identificar hablantes (diarización), traducir por bloques con contexto y exportar en `.txt`, `.srt`, `.vtt` y `.json`.

> **Versión 0.9.0** ([registro de cambios](CHANGELOG.md)): cada punto del resumen lleva al audio, y la lista dice de qué va cada grabación. La 0.8.0 trajo resúmenes opcionales con tu cuenta de DeepSeek. La 0.7.2 trajo una pantalla nueva para el instalador y el actualizador de Windows. La 0.7.1 arregló «Actualizar Audio2text», que fallaba desde el menú Inicio. La 0.7.0 trajo publicación opcional en Modal, reanudar desde la última etapa terminada, porcentaje que avanza en todas las etapas y subidas que se recuperan solas de un corte. La 0.6.0 trajo administrador y pantalla de Usuarios, trabajos privados por clave, y pausar y reanudar transcripciones o todo el procesamiento. La 0.5.1 arregló el formulario que quedaba tapado en la vista por fragmentos. La 0.5.0 trajo el editor pulido, con más espacio para el texto, deshacer en todas las correcciones, qué se corrigió a la vista, mejor uso con teclado y la identidad del logo en toda la app. La 0.4.0 trajo el traductor de mejor calidad (Hy-MT3) y su elección en cada transcripción. La 0.3 trajo el actualizador con respaldo y vuelta atrás automática. La 0.2.0 trajo la corrección a mano en el editor, las acciones sobre el texto seleccionado y el cambio de la cantidad de voces.
>
> **Estado actual:** **Etapa 1 + Etapa 2 completas (Docker, PostgreSQL, Rate Limiting, Google Colab e instalador de Windows)** — Web + API REST `/api/v1` + Worker local o en contenedores (`SQLite` / `PostgreSQL`) con ASR (`faster-whisper`), diarización (`pyannote-community-1` por defecto, `pyannote-3.1` opcional), traducción elegible por transcripción (`Hy-MT3` en GPU, `Argos OPUS-MT` / `CTranslate2`), suite de benchmarks local, notebook GPU en Colab e instalador de un solo archivo para Windows (Docker, GPU NVIDIA o CPU) con actualizador y vuelta atrás, probado en una RTX 5080.

---

## Tabla de contenidos

1. [Qué está implementado hoy (versión 0.9.0)](#qué-está-implementado-hoy-versión-090)
2. [Arquitectura y estructura del proyecto](#arquitectura-y-estructura-del-proyecto)
3. [Cómo reproducirlo en otra computadora](#cómo-reproducirlo-en-otra-computadora)
   - [Requisitos previos](#requisitos-previos)
   - [1. Clonar el repositorio](#1-clonar-el-repositorio)
   - [2. Instalar el backend (CPU o GPU NVIDIA)](#2-instalar-el-backend-cpu-o-gpu-nvidia)
   - [3. Configurar `backend/.env`](#3-configurar-backendenv)
   - [4. Descargar los modelos (o copiarlos offline desde otra PC)](#4-descargar-los-modelos-o-copiarlos-offline-desde-otra-pc)
   - [5. Compilar la interfaz web (`web/dist`)](#5-compilar-la-interfaz-web-webdist)
   - [6. Iniciar la aplicación](#6-iniciar-la-aplicación)
   - [Notas para redes con proxy corporativo](#notas-para-redes-con-proxy-corporativo)
4. [Despliegue con Docker (CPU / GPU NVIDIA) y Google Colab](#despliegue-con-docker-cpu--gpu-nvidia-y-google-colab)
5. [Comandos CLI, tests y benchmarks](#comandos-cli-tests-y-benchmarks)
6. [Política de licencias comerciales](#política-de-licencias-comerciales)
7. [Pasos posteriores (Roadmap pendiente)](#pasos-posteriores-roadmap-pendiente)
8. [Documentación relacionada](#documentación-relacionada)

---

## Qué está implementado hoy (versión 0.9.0)

### Hito 1A — Núcleo backend y pipeline ASR
- API REST versionada bajo `/api/v1` (`FastAPI`) con autenticación `X-API-Key` (claves `a2t_...` almacenadas como hash SHA-256), `GET /api/v1/health`, `GET /api/v1/system/status` y manejo uniforme de errores (`VALIDATION_ERROR`, `MODEL_NOT_ALLOWED`, `INSUFFICIENT_STORAGE`, etc.).
- Cola persistida en SQLite (modo `WAL`) y supervisor de worker con `worker.lock`, *claim* atómico, *leases*, *heartbeat*, *reaper* automático de trabajos huérfanos y **un proceso hijo `spawn` por job** (el proceso de la API **nunca** importa librerías ML como `torch`, `ctranslate2`, `faster_whisper` o `pyannote.audio`).
- Extracción segura con `ffprobe` + `ffmpeg` (whitelist de protocolos y demuxers, detección de pistas múltiples, WAV PCM 16 kHz mono, respaldo de duración desde el tamaño del WAV) y verificación previa de espacio en disco (`libre >= tamaño × 1,2 + MIN_FREE_DISK_BYTES`).
- Transcripción ASR con `faster-whisper` + Silero VAD + timestamps por palabra + votación de idioma + detección de posibles alucinaciones (`flags: ["possible_hallucination"]`) + persistencia atómica inmediata de `result.json` (incluye `options`, `engine`, `metrics`).
- Exportadores determinísticos sin reprocesar audio: `.txt`, `.srt`, `.vtt` y `.json`.

### Hito 1B — Subidas reanudables, deduplicación y Web UI
- Subida directa en streaming (`<= 200 MB`) y **subida por bloques reanudable** (`> 200 MB` hasta `5 GB`: `POST / PATCH / GET / DELETE /api/v1/uploads` + `/complete` idempotente).
- **Deduplicación y reutilización por capas** (§3.6):
  - `input_quick_hash` (`a2t-qh-v1`) verificado con los mismos vectores compartidos entre backend y web (`docs/specs/quick-hash-vectors.json`).
  - Hash SHA-256 en Web Worker en el navegador para archivos grandes (cancelable) y cálculo definitivo en el servidor en streaming.
  - Tabla `job_layers` (`asr`, `diarization`, `translation`) para evitar recalcular etapas ya procesadas.
- Cancelación inmediata (cola o proceso hijo en ejecución), reintento (`POST /jobs/{id}/retry`), audio de reproducción Opus con soporte HTTP `Range` (`KEEP_PLAYBACK_AUDIO`) y política de retención/purga (`RetentionService`).
- Interfaz web SPA en React 18 + TypeScript + Vite + Tailwind servida por FastAPI en el mismo origen con CSP estricta, lista virtualizada (`@tanstack/react-virtual`), buscador interno, badges de configuración usada, historial y descargas seguras mediante `Blob`.

### Hito 1C — Diarización, traducción y benchmarks
- **Diarización (`pyannote.audio` 4: `pyannote/speaker-diarization-community-1` por defecto, `pyannote/speaker-diarization-3.1` opcional, elegible con `DEFAULT_DIARIZATION_MODEL`)**: asignación de hablante por palabra según máximo solapamiento temporal (con fallback al turno más cercano), normalización `SPEAKER_00`, `SPEAKER_01`, ..., re-segmentación preservando `source_segment_id`, resumen de tiempo hablado por hablante, reintento automático GPU→CPU ante OOM y tolerancia a fallos parciales (`DIARIZATION_FAILED` sin perder el ASR base). Incluye adaptador opcional `WhisperXAlignmentEngine` (apagado por defecto).
- **Traducción offline por bloques con contexto**:
  - Agrupa segmentos respetando puntuación, pausas (`>= 0,7 s`), `TRANSLATION_MAX_TOKENS` y **sin cruzar cambios de hablante**, y reparte la traducción por límites de oración o de forma proporcional por caracteres.
  - Motor por defecto en CPU: `ArgosTranslationEngine` ejecutado directamente sobre paquetes `CTranslate2` (`sentencepiece.model` y SubwordNMT `bpe.model`, incluyendo pivote por inglés y decodificación de entidades/contracciones).
  - **Hy-MT3 1.8B** (`hymt3`, Tencent, Apache-2.0): traductor de mejor calidad para GPU, elegible por transcripción (ver versión 0.4.0).
  - Adaptadores implementados para GPU/respaldo: `madlad` (`MADLAD-400`), `m2m100`, `translategemma` (condicional) y `nllb` (no comercial, bloqueado por defecto salvo `ALLOW_NONCOMMERCIAL_MODELS=true`).
  - Validación temprana `400 TRANSLATION_PAIR_UNSUPPORTED` cuando idioma origen y destino vienen fijados.
- **Suite de benchmarks (`backend/scripts/benchmark.py`)**: mide carga fría y caliente separada de la inferencia, RTF, RAM pico, VRAM pico (NVML en GPU), WER, CER, DER (desde RTTM) y chrF, exportando Markdown + CSV en `docs/benchmarks/`.

### Etapa 2 — PostgreSQL, hardening de red, Docker y Google Colab
- **Cola PostgreSQL (`PostgresJobQueue`)**: implementación portable sobre `BaseSQLJobQueue` y factory `create_job_queue` con `FOR UPDATE SKIP LOCKED`, `UPDATE ... RETURNING`, extra opcional `postgres` (`psycopg`) y verificación de DDL Alembic para PostgreSQL 16 (conservando `SQLiteJobQueue` por defecto en local).
- **Rate limiting deslizante por IP**: middleware configurable (`RATE_LIMIT_ENABLED`, `TRUST_PROXY_HEADERS`, límites separados para `auth`, `write` y `chunk`) que responde HTTP `429 RATE_LIMITED` con cabecera `Retry-After` al exponer la API fuera de `localhost`.
- **Stack Docker multi-servicio**: imagen liviana `docker/Dockerfile.api` (sin librerías ML, con `web/dist` y `ffprobe`), `docker/Dockerfile.worker-cpu`, `docker/Dockerfile.worker-gpu` (CUDA 12.8 + cuDNN 9 runtime), `docker/docker-compose.yml` (perfiles `cpu`, `gpu`, `https`), `docker/Caddyfile`, `docker/.env.docker.example` y guía operativa en [docs/deployment.md](docs/deployment.md).
- **Notebook GPU en Google Colab ([notebooks/benchmark_colab.ipynb](notebooks/benchmark_colab.ipynb))**: automatiza la evaluación en GPU (T4 / L4 / A100) de Whisper `medium`, `large-v3` y `large-v3-turbo` (`float16` / `int8_float16`, `sequential` / `batched`), diarización (`pyannote-3.1`) y comparación de traducción offline por `chrF` (`argos`, `madlad`, `m2m100`, `translategemma`).
- **Instalador de Windows ([install/Instalar-Audio2text.bat](install/Instalar-Audio2text.bat))**: un solo archivo deja la app funcionando en Docker en una PC nueva. Elige GPU NVIDIA (RTX 20 / GTX 16 o posterior, driver ≥ 570) o CPU, instala WSL2 y Docker Desktop, descarga el código, construye las imágenes, descarga los modelos (revisando el token de Hugging Face al pegarlo), crea la API key y un acceso directo, y corre una prueba de rendimiento. Muestra avance con tiempo estimado, guarda un log por ejecución y retoma sola tras un reinicio. Detalle en [docs/deployment.md](docs/deployment.md#6-instalador-de-windows-una-pc-nueva-gpu-o-cpu).

### Versión 0.2.0 — Revisión y corrección en el editor
- **Corrección a mano de fragmentos**: doble clic, `E` o el lápiz «Corregir» que aparece al pasar el mouse abren un formulario para cambiar el texto, la traducción y quién habla, o para quitar el fragmento. El original se guarda en el propio `result.json`, así que todo se puede volver a como lo transcribió la app; `Ctrl+Z` / `Ctrl+Mayús+Z` deshacen y rehacen. Al cambiar el texto solo se recalculan los tiempos de las palabras que cambiaron.
- **Acciones sobre el texto seleccionado**: al seleccionar palabras aparece una barra con «Corregir» (también entre varios fragmentos, con un campo por fragmento y un solo deshacer) y «Lo dice…», que parte el fragmento en los tiempos de las palabras y le da esa parte a otra voz. La parte más larga conserva la traducción; las demás quedan en «para revisar» con «Falta traducir esta parte».
- **Cantidad de voces**: «Unir con…» junta una voz con otra (se deshace con «Separar de nuevo»), «Agregar voz» / «Nueva voz…» crean voces, incluso en transcripciones hechas sin separar voces, y una voz sin fragmentos se puede quitar. Las voces sin nombre se muestran como «Voz 1», «Voz 2»…
- **Lista de transcripciones**: un lápiz indica cuántos fragmentos se corrigieron a mano (columna `edited_segments`, migración Alembic `0003`).
- **Pantalla de ingreso** con ayuda para quien no tiene clave y opción «Recordar en este equipo»; mejor manejo con teclado y lector de pantalla en toda la app.
- **API de edición** (cada cambio lleva `base_revision`; una revisión vieja responde `409 RESULT_CONFLICT`):
  - `PATCH /api/v1/jobs/{id}/segments/{segment_id}`, `POST .../segments/{segment_id}/revert` y `POST .../segments/{segment_id}/split`.
  - `POST /api/v1/jobs/{id}/speakers` (crear), `POST .../speakers/merge`, `POST .../speakers/merge/undo` y `POST .../speakers/{speaker_id}/delete`.
- **Para actualizar una instalación existente**: desde la 0.3.0, con el actualizador (ver abajo).

### Versión 0.3.0 — Actualizador
- **Actualizar Audio2text** (menú Inicio, o [install/Actualizar-Audio2text.bat](install/Actualizar-Audio2text.bat)): pasa la instalación a la última versión publicada en GitHub Releases mostrando qué cambia, después de respaldar la base y guardar la versión actual. Si algo falla, vuelve sola a la versión anterior; también se puede volver a mano con «Volver a la versión anterior». No actualiza mientras una transcripción se está procesando. Detalle en [docs/deployment.md](docs/deployment.md#7-actualizar-una-instalación-y-volver-a-la-versión-anterior).
- La versión de la app vive en un solo lugar por lado (`backend/pyproject.toml` y `web/package.json`), y `GET /api/v1/health` la informa.

### Versión 0.3.1 — Arreglo del instalador y el actualizador
- Abiertos desde una terminal de PowerShell 7, el instalador y el actualizador fallaban al descomprimir el código, porque Windows PowerShell cargaba módulos de PowerShell 7. Ahora los `.bat` le pasan su propia lista de módulos y el código se descomprime con .NET. Desde el menú Inicio o con doble clic no pasaba; y como la falla era después del respaldo, el actualizador volvía solo a la versión anterior.

### Versión 0.4.0 — Traductor de mejor calidad y elegible
- **Hy-MT3 1.8B** (Tencent, Apache-2.0) como traductor de mejor calidad. En una prueba con 200 oraciones de noticias por dirección (COMET, RTX 5080) sacó 86,4 en→es y 87,2 es→en, contra 81,3 y 84,2 de Argos; usa ~4 GB de VRAM y traduce una hora de audio en 2 a 5 minutos (más medio minuto para cargar el modelo).
- **Elegir el traductor en cada transcripción**: al subir, con un idioma de destino elegido, aparece «Traductor» con los descargados en el servidor («Mejor calidad · Hy-MT3» o «Rápida · Argos»). La API lo recibe en `options.translator`, lo valida (`400 TRANSLATOR_UNAVAILABLE`) y lo guarda; `GET /api/v1/system/status` lista los traductores instalados con sus pares en `capabilities.translators`.
- El editor muestra con qué traductor se tradujo. Traducir de nuevo con otro traductor reutiliza la transcripción y solo traduce.
- El instalador baja Hy-MT3 y lo deja por defecto en el modo GPU (en CPU sigue Argos). El actualizador lo baja al actualizar.

### Versión 0.5.0 — Editor pulido e identidad visual
- **Deshacer en todo:** Ctrl+Z (y «Deshacer» en el aviso) cubre también «Está bien» y el nombre de una voz. La API acepta `reviewed: false` con `restore_flags` en `PATCH /api/v1/jobs/{id}/segments/{seg}` para devolver solo las marcas de revisión.
- **Qué se corrigió:** «Fragmento corregido a mano» marca las palabras agregadas y quitadas, y el cambio de voz.
- **Más fácil de corregir:** lápiz «Corregir» al pasar el mouse, el doble clic abre el formulario sin mover el audio, resumen antes de exportar (correcciones incluidas, fragmentos para revisar, partes sin traducción).
- **Más espacio para el texto:** la barra de vista va dentro del panel del texto, «Pistas» oculta las pistas de la línea de tiempo y en el teléfono el texto tiene casi el doble de alto.
- **Teclado y contraste:** una parada de Tab por párrafo, «Saltar al reproductor», el foco vuelve a su lugar al cerrar formularios y las marcas de la línea de tiempo se distinguen por forma además de color.
- **Rendimiento:** en una reunión de 2 horas la reproducción pasó de 13 a 58 cuadros por segundo.
- **Identidad:** el violeta del logo en toda la app y la onda del logo en la carga y los estados vacíos. El sistema de diseño está en [`DESIGN.md`](DESIGN.md).

### Versión 0.5.1 — Arreglo del formulario en la vista por fragmentos
- Al abrir el formulario para corregir, a veces los fragmentos siguientes quedaban encima: la lista virtual a veces no se enteraba de que la fila había crecido. Ahora la fila del formulario informa su alto mientras está abierta y al cerrarse.
- La tecla `E` abre el fragmento que tiene el foco, también en la vista por fragmentos.

### Versión 0.6.0 — Administrador, usuarios y pausa
- **Administrador:** ve los trabajos de todos con el nombre de quien los subió y los filtra por usuario. En **Usuarios** crea, renombra o anula claves, cambia el rol y genera una clave nueva si alguien pierde la suya (conserva sus trabajos). El menú muestra con qué usuario entraste.
- **Trabajos privados:** con `SCOPE_JOBS_BY_KEY=true` cada clave ve solo los suyos, también en Docker.
- **Pausar y reanudar** una transcripción o todo el procesamiento (solo el administrador). Una que se estaba procesando empezaba de nuevo al reanudarla; desde la 0.7.0 conserva lo hecho.
- Arreglos: un trabajo que esperaba a un duplicado cancelado o fallido ya no queda en cola para siempre, y una instalación sin Docker que pasó a la 0.5 vuelve a abrir la lista.
- Al actualizar, las claves existentes quedan como usuario: hay que elegir un administrador (ver [Administrador y trabajos privados](#administrador-y-trabajos-privados) más abajo o el [registro de cambios](CHANGELOG.md)).

### Versión 0.7.0 — Publicación en Modal y reanudar por etapas
- **Publicar en Modal (opcional):** la web en CPU y una GPU L4 que se prenden con el uso y se apagan solas, con PostgreSQL en Neon. La app avisa que las grabaciones se procesan en servidores de Modal; la instalación local no cambia. Guía en [docs/modal.md](docs/modal.md).
- **Reanudar desde la última etapa:** una transcripción pausada o cortada conserva el texto y los hablantes ya terminados y rehace solo la etapa en curso.
- **Porcentaje:** avanza también al identificar hablantes y al traducir.
- **Final más corto:** el audio para escuchar se prepara mientras se transcribe. Si no se puede preparar, el texto se conserva (`PLAYBACK_FAILED` como aviso).
- **Subidas:** cada trozo se reintenta solo. Con `UPLOAD_CHANNELS` (0 por defecto, 8 en Modal) el navegador sube por varios WebSockets a la vez; necesita un solo proceso web.

### Versión 0.9.0 — El resumen lleva al audio

- Cada punto y cada tarea del resumen muestran su minuto, y al tocarlo se escucha desde ahí.
- La lista marca las transcripciones «Con resumen» y, al pasar el mouse, dice de qué va cada grabación.

### Versión 0.8.0 — Resúmenes

- Botón **Resumen** en cada transcripción terminada: un párrafo, los puntos principales y las tareas o acuerdos, en español. Queda guardado y avisa si después se corrige el texto.
- Es opcional: aparece solo con una clave de DeepSeek (`DEEPSEEK_API_KEY`). Se manda el texto, nunca el audio, y solo al tocar «Resumir» ([cómo se configura](docs/deployment.md#7-resúmenes-con-deepseek-opcional)).

### Versión 0.7.2 — Pantalla nueva del instalador y el actualizador

- Muestra la lista de pasos, qué se está haciendo, una sola barra con el porcentaje y el tiempo que falta. El detalle técnico de Docker queda en el log.

### Versión 0.7.1 — Arreglo del actualizador
- «Actualizar Audio2text» fallaba al abrirlo desde el menú Inicio, porque bloqueaba la carpeta que tenía que reemplazar. Para pasar a esta versión desde una anterior hay que usar el comando del [registro de cambios](CHANGELOG.md).

---

## Arquitectura y estructura del proyecto

```text
Audio2text/
├── README.md
├── CHANGELOG.md                  # Registro de cambios por versión
├── PRODUCT.md                    # Para quién es la app y cómo debe sentirse (guía de diseño)
├── DESIGN.md                     # Sistema visual: colores, tipografía, componentes y reglas
├── start_audio2text.bat          # Lanzador todo-en-uno para Windows
├── backend/
│   ├── pyproject.toml            # Extras: api, worker-cpu, worker-gpu, postgres, diarization, translation, alignment, bench, dev
│   ├── .env.example              # Plantilla de configuración
│   ├── alembic/                  # Migraciones de esquema BD (SQLite + PostgreSQL 16)
│   ├── app/
│   │   ├── api/                  # FastAPI routes, deps y esquemas Pydantic
│   │   ├── bench/                # Métricas WER/CER/DER/chrF, normalización y monitor de RAM/VRAM
│   │   ├── core/                 # Config (.env), seguridad X-API-Key, rate limiting, errores y logs JSON
│   │   ├── db/                   # Modelos SQLAlchemy 2.x + sesión SQLite WAL / PostgreSQL
│   │   ├── models/               # registry.yaml (licencias) y ModelManager (capacidades)
│   │   ├── pipeline/             # media, asr, diarization, alignment, translation/, subtitles, exporters, result_store
│   │   ├── queue/                # JobQueue, SQLiteJobQueue, PostgresJobQueue y factory
│   │   ├── services/             # uploads, jobs, dedup, hashing, retention, storage, transcript_edits
│   │   ├── worker/               # Supervisor, worker.lock, child runner, IPC
│   │   ├── cli.py                # CLI de administración
│   │   └── main.py               # Entrada FastAPI + static SPA + embedded worker opcional
│   ├── scripts/
│   │   ├── download_models.py    # Descarga offline controlada por registry.yaml (Whisper, pyannote, Argos, Hy-MT3)
│   │   └── benchmark.py          # Batería de rendimiento y calidad
│   └── tests/                    # unit / contract / integration / slow
├── docker/                       # Dockerfile.api, worker-cpu, worker-gpu, docker-compose.yml, Caddyfile, .env.docker.example y modal/ (publicación en Modal)
├── install/                      # Instalador y actualizador de Windows: Instalar-/Actualizar-Audio2text.bat, install.ps1, lib/ y tests/ (Pester)
├── notebooks/
│   └── benchmark_colab.ipynb     # Benchmark GPU en Google Colab (Whisper large-v3/turbo, diarización y chrF)
├── web/                          # Frontend React 18 + TypeScript + Vite + Tailwind (compila en web/dist)
├── .impeccable/shape/            # Planes de diseño de las funciones del editor
└── docs/
    ├── compat-matrix.md          # Matriz de versiones fijadas
    ├── deployment.md             # Guía Docker (CPU/GPU), PostgreSQL, VPN privada, Caddy HTTPS e instalador de Windows
    ├── modal.md                  # Guía para publicar en Modal con la base en Neon
    ├── benchmarks/               # DATASETS.md y reportes CPU generados
    ├── specs/                    # quick-hash-vectors.json
    └── superpowers/              # Especificación de diseño v3 y planes por hito
```

---

## Cómo reproducirlo en otra computadora

### Requisitos previos

- **Sistema operativo:** Windows 10/11 x64 o Linux x86_64 (ver [docs/compat-matrix.md](docs/compat-matrix.md)).
- **Python:** 3.11.x (recomendado `3.11.5`+; en Windows funciona muy bien con Anaconda o python.org).
- **FFmpeg y ffprobe >= 6.0** disponibles en el `PATH` del sistema.
  - Verificá con: `ffmpeg -version` y `ffprobe -version`.
- **Node.js >= 20 LTS** para compilar la interfaz web (`web/`).
  - *(Alternativa si la PC tiene Node viejo y no querés tocarlo globalmente: instalar `nodejs-wheel-binaries` dentro del `.venv` de Python como se explica abajo).*
- **Git**.
- **Opcional (solo para perfil GPU):** GPU NVIDIA de generación Turing o posterior (**compute capability ≥ 7.5**: RTX 20, GTX 16 y más nuevas) con **driver ≥ 570**, **CUDA 12.8** y **cuDNN 9** (CTranslate2 >= 4.5 y PyTorch `cu128`; CUDA 12.8 es la primera con soporte para las RTX 50).
- **Opcional (para benchmarks o instalación rápida):** [`uv`](https://docs.astral.sh/uv/) (o usar `pip` estándar).

---

### 1. Clonar el repositorio

```bash
git clone <URL_DEL_REPO> Audio2text
cd Audio2text
```

---

### 2. Instalar el backend (CPU o GPU NVIDIA)

Creá un entorno virtual con Python 3.11 en `backend/.venv` e instalá los extras según el hardware de la computadora destino.

#### En Windows (PowerShell)

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
```

- **Perfil solo CPU (`int8`, recomendado si no hay GPU NVIDIA):**
  ```powershell
  # Base API + Worker CPU + Tests + Benchmarks (nota: omití `bench` si usás un proxy con bloqueo de wheels de psutil)
  .\.venv\Scripts\pip.exe install -e ".[api,worker-cpu,dev]"

  # Si querés benchmarks (WER/chrF):
  .\.venv\Scripts\pip.exe install "jiwer>=3.0.4,<4.0.0" "sacrebleu>=2.4.0,<3.0.0"

  # Si querés habilitar diarización y traducción offline en CPU (pyannote.audio 4 necesita torch >= 2.8):
  .\.venv\Scripts\pip.exe install --index-url https://download.pytorch.org/whl/cpu "torch>=2.8,<3" "torchaudio>=2.8,<3"
  .\.venv\Scripts\pip.exe install -e ".[api,worker-cpu,diarization,dev]" "sentencepiece>=0.2.0,<1.0.0"
  # (Opcional: para usar la librería argostranslate además del ejecutor directo CTranslate2)
  # .\.venv\Scripts\pip.exe install "argostranslate>=1.9.6,<2.0.0"
  ```

- **Perfil con GPU NVIDIA (driver ≥ 570, CUDA 12.8 + cuDNN 9):**
  ```powershell
  .\.venv\Scripts\pip.exe install --index-url https://download.pytorch.org/whl/cu128 "torch>=2.8,<3" "torchaudio>=2.8,<3"
  .\.venv\Scripts\pip.exe install -e ".[api,worker-gpu,diarization,dev]" "sentencepiece>=0.2.0,<1.0.0"
  ```

#### En Linux (bash)

```bash
cd backend
python3.11 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip

# Perfil CPU:
pip install --index-url https://download.pytorch.org/whl/cpu "torch>=2.8,<3" "torchaudio>=2.8,<3"
pip install -e ".[api,worker-cpu,diarization,bench,dev]" "sentencepiece>=0.2.0,<1.0.0"

# Perfil GPU NVIDIA (driver >= 570, CUDA 12.8 + cuDNN 9):
# pip install --index-url https://download.pytorch.org/whl/cu128 "torch>=2.8,<3" "torchaudio>=2.8,<3"
# pip install -e ".[api,worker-gpu,diarization,bench,dev]" "sentencepiece>=0.2.0,<1.0.0"
```

> `pyannote.audio` 4 (extra `diarization`) usa `torchcodec`, que carga las bibliotecas de FFmpeg 4 a 7 del sistema. Ver [docs/compat-matrix.md](docs/compat-matrix.md).

---

### 3. Configurar `backend/.env`

Copiá [backend/.env.example](backend/.env.example) a `backend/.env` (este último está en `.gitignore` y **no** se sube a Git):

- **Windows PowerShell:** `Copy-Item backend\.env.example backend\.env`
- **Linux:** `cp backend/.env.example backend/.env`

Ajustá según la PC destino:

| Variable | Perfil CPU | Perfil GPU NVIDIA | Notas |
|---|---|---|---|
| `DEVICE` | `cpu` | `cuda` | Dispositivo de inferencia |
| `COMPUTE_TYPE` | `int8` | `float16` (o `int8_float16`) | Precisión en CTranslate2 |
| `ASR_MODE` | `sequential` | `sequential` o `batched` | `batched` aplica solo en GPU |
| `ALLOWED_MODELS` | `tiny,base,small` | `tiny,base,small,medium,large-v3,large-v3-turbo` | Modelos habilitados en API/Web |
| `DEFAULT_WHISPER_MODEL` | `small` | `large-v3-turbo` o `medium` | Modelo por defecto |
| `HF_HUB_OFFLINE` | `1` | `1` | `1` impide conexiones de red en ejecución |
| `HF_TOKEN` | `hf_...` | `hf_...` | Solo para descargar los modelos de `pyannote` (no se usa en ejecución) |
| `DEFAULT_DIARIZATION_MODEL` | `pyannote-community-1` | `pyannote-community-1` | O `pyannote-3.1` |
| `TRANSLATOR_BACKEND` | `argos` | `hymt3` (o `argos`) | Traductor elegido por defecto; cada transcripción puede elegir entre los descargados |
| `DEEPSEEK_API_KEY` | *(vacía)* | *(vacía)* | Opcional: habilita «Resumen» en cada transcripción. Al usarlo se manda el texto, nunca el audio, a DeepSeek ([cómo se configura](docs/deployment.md#7-resúmenes-con-deepseek-opcional)) |
| `KEEP_PLAYBACK_AUDIO` | `false` (o `true` para reproductor web) | `false` / `true` | Guarda copia Opus 32 kbps |

---

### 4. Descargar los modelos (o copiarlos offline desde otra PC)

Ejecutá estos comandos dentro de `backend/` con conexión a internet (una única vez):

1. **Modelos ASR (Whisper):**
   ```powershell
   # En CPU:
   .\.venv\Scripts\python.exe scripts\download_models.py --models tiny base small

   # En GPU NVIDIA (ejemplo):
   # .\.venv\Scripts\python.exe scripts\download_models.py --models small medium large-v3 large-v3-turbo
   ```

2. **Traducción offline (Argos OPUS-MT, sin token):**
   ```powershell
   .\.venv\Scripts\python.exe scripts\download_models.py --models argos --argos-pairs es-en en-es es-pt pt-es
   ```
   Se guardan en `backend/data/models/translation/argos-opus/`.

3. **Diarización (requiere aceptar las condiciones en Hugging Face):**
   - Creá un token **Read** en `https://huggingface.co/settings/tokens` y ponelo en `HF_TOKEN=hf_...` dentro de `backend/.env`. Si el token es *Fine-grained*, activale "Read access to contents of all public gated repos you can access".
   - **`pyannote-community-1` (por defecto, licencia CC-BY-4.0):** aceptá las condiciones en `https://huggingface.co/pyannote/speaker-diarization-community-1` y descargalo:
     ```powershell
     .\.venv\Scripts\python.exe scripts\download_models.py --models pyannote-community-1
     ```
     Queda en `backend/data/models/diarization/pyannote-speaker-diarization-community-1/` con sus submodelos incluidos.
   - **`pyannote-3.1` (opcional):** aceptá las condiciones en `https://huggingface.co/pyannote/speaker-diarization-3.1` y en `https://huggingface.co/pyannote/segmentation-3.0`, descargalo con `--models pyannote-3.1` y definí `DEFAULT_DIARIZATION_MODEL=pyannote-3.1`. Descarga el pipeline + `segmentation-3.0` + `wespeaker-voxceleb-resnet34-LM` en `backend/data/models/diarization/pyannote-speaker-diarization-3.1/` y reescribe su `config.yaml` apuntando a los checkpoints locales.

#### Alternativa: reproducir sin volver a descargar modelos (transferencia USB / carpeta compartida)

Podés copiar toda la carpeta `backend/data/models/` desde tu computadora actual a la otra PC en la misma ubicación (`backend/data/models/`).

> **Importante al mover de PC o de ruta (solo `pyannote-3.1`):** el archivo `backend/data/models/diarization/pyannote-speaker-diarization-3.1/config.yaml` guarda las rutas absolutas a `segmentation/pytorch_model.bin` y `embedding/pytorch_model.bin`. Si en la PC nueva el proyecto queda en otra carpeta distinta, actualizá esas dos rutas (`embedding:` y `segmentation:`) en `config.yaml` para que apunten a la carpeta nueva.

---

### 5. Compilar la interfaz web (`web/dist`)

Desde la raíz `Audio2text/`:

```powershell
cd web
npm ci
npm run build
cd ..
```

*(Si en la otra PC el Node del sistema es anterior a Node 20 y no podés actualizarlo, podés instalar `nodejs-wheel-binaries` en `backend/.venv` y anteponer `backend\.venv\Scripts` al `PATH` antes de correr `npm ci` y `npm run build`.)*

---

### 6. Iniciar la aplicación

#### Opción rápida en Windows
Ejecutá [start_audio2text.bat](start_audio2text.bat) (doble clic o desde consola):
- Compila `web/dist` si falta.
- Verifica si hay API Keys activas en `backend/data/app.db`; si no hay ninguna, crea la clave inicial `"web-local"` y la muestra **una sola vez** para pegarla en el navegador.
- Exporta `MODELS_DIR`, `ARGOS_PACKAGES_DIR`, `HF_HUB_OFFLINE=1`, levanta `uvicorn app.main:app` en `http://127.0.0.1:8000` y abre el navegador.

#### Inicio manual (Windows o Linux)

```bash
cd backend
# Verificá entorno (Python, FFmpeg, ffprobe, disco)
.venv/bin/python -m app.cli doctor        # Windows: .\.venv\Scripts\python.exe -m app.cli doctor

# Creá la primera API Key (guardala; se muestra una sola vez)
.venv/bin/python -m app.cli keys create --label mi-clave

# Iniciá API + UI + Worker embebido
.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Para correr la API y el worker en procesos separados (por ejemplo con varios `--workers`):
- Definí `EMBEDDED_WORKER=false` en `backend/.env`.
- Terminal 1 (API): `uvicorn app.main:app --host 127.0.0.1 --port 8000`
- Terminal 2 (Worker): `python -m app.worker`

---

### Notas para redes con proxy corporativo

Si la otra PC está detrás de un proxy TLS corporativo (con inspección HTTPS o bloqueos por tamaño/dominio):
- `truststore` ya está incluido en `worker-cpu`/`worker-gpu` y [download_models.py](backend/scripts/download_models.py) lo inyecta automáticamente para respetar el almacén de certificados del SO, además de corregir respuestas `HEAD 200 Content-Length: 0` en Hugging Face y reanudar descargas de Argos por HTTP `Range`.
- Si usás `uv`, agregá `--system-certs` (y `--http-proxy` / `HTTP_PROXY` / `HTTPS_PROXY` según corresponda).
- Si un proxy bloquea la descarga de wheels grandes (`torch`, `pandas`, `scipy`, `matplotlib`, `scikit-learn`) que ya tengas en un Python/Anaconda local de la misma versión (3.11), podés copiar sus directorios desde `Lib\site-packages` de Anaconda al `.venv` y completar el resto de dependencias livianas con `pip`/`uv`.

---

## Despliegue con Docker (CPU / GPU NVIDIA) y Google Colab

Para ejecutar el stack completo en contenedores (`PostgreSQL 16` + `API liviana` + `Worker` dedicado, con modelos montados en modo lectura offline `:ro`):

```bash
# 1. Crear archivo de entorno Docker desde la plantilla (definir POSTGRES_PASSWORD)
cp docker/.env.docker.example docker/.env

# 2A. Levantar stack en CPU (sin GPU NVIDIA)
docker compose -f docker/docker-compose.yml --profile cpu up -d --build

# 2B. O levantar stack con GPU NVIDIA (CUDA 12.8 + cuDNN 9 runtime; driver >= 570)
docker compose -f docker/docker-compose.yml --profile gpu up -d --build

# 2C. Opcional: exponer con HTTPS automático vía Caddy (--profile https)
docker compose -f docker/docker-compose.yml --profile gpu --profile https up -d --build
```

- **Instalador de Windows en un solo archivo:** en una PC nueva alcanza con copiar [install/Instalar-Audio2text.bat](install/Instalar-Audio2text.bat) y ejecutarlo con doble clic. Detecta si hay GPU NVIDIA (o instala para CPU), instala WSL2 y Docker Desktop, construye y levanta la app, descarga los modelos, muestra el avance con tiempo restante y corre una prueba de rendimiento. Detalle en [docs/deployment.md](docs/deployment.md#6-instalador-de-windows-una-pc-nueva-gpu-o-cpu).
- **Actualizador:** «Actualizar Audio2text» en el menú Inicio (o [install/Actualizar-Audio2text.bat](install/Actualizar-Audio2text.bat)) pasa una instalación a la última versión publicada en GitHub Releases, con respaldo previo y vuelta atrás automática si algo falla; desde el mismo acceso se vuelve a la versión anterior. Detalle en [docs/deployment.md](docs/deployment.md#7-actualizar-una-instalación-y-volver-a-la-versión-anterior).
- Detalle completo de variables, migración Alembic inicial, VPN privada recomendada (Tailscale / WireGuard), Caddy HTTPS y *rate limiting*: [docs/deployment.md](docs/deployment.md) y [docker/docker-compose.yml](docker/docker-compose.yml).
- **Publicar en Modal** (para compartir la app por internet sin una PC prendida; las grabaciones se procesan en servidores de Modal): [docs/modal.md](docs/modal.md).
- Benchmark GPU remoto en Google Colab: abrí [notebooks/benchmark_colab.ipynb](notebooks/benchmark_colab.ipynb) para medir `medium`, `large-v3` y `large-v3-turbo` en CUDA (`float16` / `int8_float16`, `sequential` / `batched`) y comparar traducción (`argos`, `madlad`, `m2m100`, `translategemma`) por `chrF`.

### Administrador y trabajos privados

- **Roles.** Un *administrador* ve, pausa, cancela, edita y borra los trabajos de todos, pausa el procesamiento y crea o anula claves en **Usuarios**. Un *usuario* maneja los suyos. La primera clave de una instalación nueva es de administrador.
- **Trabajos privados.** Por defecto (`SCOPE_JOBS_BY_KEY=false`) todas las claves ven todos los trabajos. Con `SCOPE_JOBS_BY_KEY=true` en `backend/.env` (o `docker/.env`) y un reinicio, cada clave ve solo los suyos. Los trabajos de una clave anulada los ve solo el administrador.
- **Si actualizás desde la 0.5.1 o anterior**, tus claves quedan como usuario y no hay ningún administrador. Elegí una, desde `backend/`:

  ```powershell
  .\.venv\Scripts\python.exe -m app.cli keys list
  .\.venv\Scripts\python.exe -m app.cli keys set-role <KEY_UUID> admin
  ```

  Con Docker: `docker compose -f docker/docker-compose.yml exec api python -m app.cli keys set-role <KEY_UUID> admin`.
- **Pausar** una transcripción que se está procesando la detiene; al reanudar conserva las etapas ya terminadas (texto, hablantes) y rehace la que estaba en curso. Pausar todo el procesamiento deja terminar las que ya empezaron.

---

## Comandos CLI, tests y benchmarks

Todos los comandos Python se ejecutan dentro de `backend/` usando el intérprete de `.venv`:

```powershell
# Diagnóstico del entorno
.\.venv\Scripts\python.exe -m app.cli doctor

# Gestión de API Keys
.\.venv\Scripts\python.exe -m app.cli keys create --label otro-dispositivo
.\.venv\Scripts\python.exe -m app.cli keys create --label otra-persona --admin
.\.venv\Scripts\python.exe -m app.cli keys set-role <KEY_UUID> admin   # o user
.\.venv\Scripts\python.exe -m app.cli keys list
.\.venv\Scripts\python.exe -m app.cli keys revoke <KEY_UUID>

# Limpieza de jobs terminales antiguos
.\.venv\Scripts\python.exe -m app.cli jobs purge --older-than-days 30

# Inventario de licencias de modelos activos y registrados (§10.4)
.\.venv\Scripts\python.exe -m app.cli licenses report

# Listar modelos declarados en registry.yaml y estado en caché
.\.venv\Scripts\python.exe scripts\download_models.py --list
```

### Tests automatizados

```powershell
# Desde la raíz del repo:
# Suite rápida de backend (unit + contract + integration)
backend\.venv\Scripts\pytest.exe backend/tests -v

# Smoke test real offline con faster-whisper (marcado @pytest.mark.slow)
backend\.venv\Scripts\pytest.exe backend/tests/integration/test_real_whisper_smoke.py -m slow -v

# Tests de la interfaz web (Vitest)
cd web
npm test
cd ..

# Tests del instalador de Windows (Pester 3.4, incluido en Windows PowerShell 5.1)
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Invoke-Pester install/tests"
```

### Benchmarks

```powershell
# Desde la raíz (asegurate de apuntar DATA_DIR a backend/data si corrés desde la raíz):
$env:DATA_DIR = (Resolve-Path backend\data).Path
$env:HF_HUB_OFFLINE = "1"
backend\.venv\Scripts\python.exe backend\scripts\benchmark.py --models tiny small --device cpu --compute-type int8 --out-dir docs/benchmarks --report-name mi-pc-cpu
```

Con `--diarize` mide también la diarización, con el modelo de `DEFAULT_DIARIZATION_MODEL` (o el que indiques con `--diarization-model`).

Métricas reales medidas en CPU (`i7-1165G7`, `int8`, [reporte completo](docs/benchmarks/2026-12-03-cpu-benchmark.md)):
- `tiny` sobre clip de 73,3 s: RTF **0.0488**, WER **0.0894**, CER **0.0362**, carga modelo **0,235 s** (frío) / **0,244 s** (caliente).
- `small` sobre clip de 73,3 s: RTF **0.2196**, WER **0.0503**, CER **0.0302**, carga modelo **1,115 s** (frío) / **1,035 s** (caliente).
- Prueba completa end-to-end (ASR `small` + `pyannote-3.1` + `Argos es→en`) sobre entrevista de 60 s con 2 hablantes: `transcribing` **18,38 s**, `diarizing` **60,28 s**, `translating` **1,84 s**, `SPEAKER_00` + `SPEAKER_01` sin errores.

Métricas medidas por el instalador en GPU (RTX 5080 Laptop, driver 621.47, Docker, `float16`, con diarización `pyannote-community-1`), RTF sobre 10 min de audio en español:
- `large-v3-turbo` **0,05×** · `small` **0,06×** · `medium` **0,09×** · `large-v3` **0,13×** (VRAM pico entre 6,9 y 10,1 GB).

---

## Política de licencias comerciales

Todo modelo descargable se declara en [backend/app/models/registry.yaml](backend/app/models/registry.yaml) con licencia, uso comercial (`true`, `false` o `conditional`) y obligaciones:
- Por defecto `ALLOW_NONCOMMERCIAL_MODELS=false`: modelos no comerciales como `nllb-200` (`CC-BY-NC-4.0`) quedan **bloqueados al arrancar** y excluidos de capacidades.
- `download_models.py` solo descarga modelos declarados en `registry.yaml` y respeta `ALLOW_NONCOMMERCIAL_MODELS`.
- Los datasets de benchmark y sus licencias se registran en [docs/benchmarks/DATASETS.md](docs/benchmarks/DATASETS.md).
- Para cualquier lanzamiento comercial futuro, revisar la checklist de la sección §10.3 del documento de diseño.

---

## Pasos posteriores (Roadmap pendiente)

### Etapa 2 — Docker, servidor GPU NVIDIA y Google Colab *(completada)*
- [x] **Cola PostgreSQL (`PostgresJobQueue`)**: implementación sobre `JobQueue` / `BaseSQLJobQueue` con `FOR UPDATE SKIP LOCKED`, `create_job_queue` y validación de migraciones Alembic en PostgreSQL 16 (manteniendo `SQLiteJobQueue` para desarrollo local).
- [x] **Hardening de red**: *rate limiting* deslizante por IP (`RATE_LIMIT_ENABLED`, `TRUST_PROXY_HEADERS`) en `/api/v1/auth/verify` y endpoints de escritura cuando la API se exponga fuera de `localhost`.
- [x] **Contenedores Docker (`docker/`)**:
  - `Dockerfile.api` (imagen liviana con `web/dist` + `ffprobe`, sin librerías ML).
  - `Dockerfile.worker-cpu` y `Dockerfile.worker-gpu` (base CUDA 12.8 + cuDNN 9 runtime).
  - `docker-compose.yml` con volúmenes `models` (`:ro` offline) y `app_data` (o la carpeta `DATA_HOST_DIR`, si está definida).
  - Acceso remoto seguro: guía VPN privada (Tailscale/WireGuard, recomendado en [docs/deployment.md](docs/deployment.md)) y `Caddyfile` con HTTPS automático.
- [x] **Instalador de Windows (`install/`)**: un solo `.bat` instala WSL2, Docker Desktop, la app y los modelos en GPU NVIDIA o CPU, con avance, logs, reanudación tras reinicio y prueba de rendimiento. Probado de punta a punta en GPU (RTX 5080); el modo CPU solo pasó por la simulación y los tests.
- [x] **Actualizador (`install/Actualizar-Audio2text.bat`, `-Update` / `-Rollback`)**: actualiza a una versión publicada en GitHub Releases con respaldo de la base, guarda la versión anterior y vuelve sola si algo falla. Probado en la instalación GPU real: actualización de 0.2.0 a 0.3.0, vuelta atrás manual y vuelta atrás automática.
- [x] **Google Colab (`notebooks/benchmark_colab.ipynb`)**: batería de benchmarks GPU (T4 / L4 / A100) con `medium`, `large-v3`, `large-v3-turbo` (`float16` / `int8_float16`, `sequential` / `batched`), diarización (DER) y comparación de traductores GPU (`argos`, `madlad`, `m2m100`, `translategemma` por `chrF`) para fijar la configuración de producción.

### Etapa 3 — App móvil (Android e iOS) *(siguiente paso)*
- [ ] Proyecto `mobile/` con **React Native + Expo (development build) + TypeScript**:
  - **Share Sheet**: recibir notas de voz y videos desde mensajería/galería.
  - **Subida**: cliente de chunks reanudable en primer plano (`POST/PATCH/complete`) + spike inicial para evaluar subida nativa en segundo plano (`PUT /api/v1/uploads/{id}/content`).
  - **Deduplicación nativa**: cálculo `a2t-qh-v1` validado contra [docs/specs/quick-hash-vectors.json](docs/specs/quick-hash-vectors.json) y SHA-256 en código nativo (`CC_SHA256` en iOS / `MessageDigest` en Android) cuando exista candidato.
  - Credenciales en `expo-secure-store`, monitoreo de progreso, historial y exportación `.txt`/`.srt`.

---

## Documentación relacionada

- [Registro de cambios](CHANGELOG.md)
- [Sistema de diseño](DESIGN.md) y [producto: para quién es y cómo debe sentirse](PRODUCT.md)
- [Especificación de diseño v3](docs/superpowers/specs/2026-12-03-audio2text-design-v2.md)
- [Guía de despliegue Docker / GPU / HTTPS](docs/deployment.md)
- [Guía de publicación en Modal](docs/modal.md)
- [Actualizador: diseño](docs/superpowers/specs/2026-12-13-actualizador-design.md)
- [Instalador de Windows: diseño](docs/superpowers/specs/2026-12-11-instalador-windows-docker-design.md) y [plan de implementación](docs/superpowers/plans/2026-12-11-instalador-windows-docker.md)
- Planes del editor: [edición de fragmentos](.impeccable/shape/2026-12-12-edicion-de-fragmentos.md) y [voces y selección](.impeccable/shape/2026-12-12-voces-y-seleccion.md)
- [Notebook de benchmark GPU en Google Colab](notebooks/benchmark_colab.ipynb)
- [Matriz de compatibilidad](docs/compat-matrix.md)
- [Inventario y licencias de datasets](docs/benchmarks/DATASETS.md)
- [Reporte benchmark CPU (`benchmark.py`)](docs/benchmarks/2026-12-03-cpu-benchmark.md)
- [Informe detallado Whisper CPU local](docs/benchmarks/2026-12-03-cpu-local-whisper-report.md)
