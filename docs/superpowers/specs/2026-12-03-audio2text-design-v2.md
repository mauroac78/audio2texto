# Especificación de Diseño — Audio2text (v3)

**Fecha:** 2026-12-03
**Estado:** Borrador v3 para revisión del usuario. Agrega a la v2 la **detección de archivos ya procesados y la reutilización de resultados** (§3.6). Las referencias `[D1]`, `[D2]`, etc. remiten a ese cambio. El detalle está en el Apéndice B. También incorpora la **posible comercialización futura** como requisito: control de licencias de modelos y backends de traducción aptos para uso comercial (referencias `[L1]`, `[L2]`, etc.; detalle en el Apéndice C).
**Arquitectura elegida:** Monolito modular en Python. API FastAPI versionada (`/api/v1`), cola respaldada en base de datos y **worker supervisor con un proceso hijo por job**. Pipeline: `faster-whisper` (ASR + timestamps por palabra) + `pyannote.audio` (diarización) + traducción por bloques (Argos; MADLAD-400 o TranslateGemma en GPU). Configuración por defecto apta para uso comercial. Evolución en 3 etapas.

> Las referencias `[C1]`, `[A4]`, etc. remiten a los hallazgos del documento de evaluación `2026-12-02-audio2text-design-review.md`.

---

## 1. Objetivo y alcance

Plataforma propia y privada (costo $0 por minuto de audio en hardware propio, **operación offline una vez descargados los modelos**) que recibe **audio y video locales de minutos a varias horas**, detecta el idioma y devuelve salidas configurables por trabajo:

1. **Idioma detectado + texto completo** (`.txt` / JSON)
2. **Marcas de tiempo por segmento y por palabra** (`.srt` / `.vtt` / JSON). Siempre se capturan.
3. **Identificación de hablantes / diarización** (opcional por trabajo)
4. **Traducción automática a un idioma destino** (opcional por trabajo)

**Comercialización futura [L1]:** el proyecto empieza como herramienta personal, pero **no se descarta comercializarlo** (como servicio o como app distribuida). Por eso, desde la Etapa 1:
- Todo modelo, dependencia y dataset se elige y se registra con su licencia (§10).
- La configuración por defecto usa **solo componentes aptos para uso comercial**. Los de licencia no comercial quedan disponibles para uso personal mediante una opción explícita (`ALLOW_NONCOMMERCIAL_MODELS`).
- Antes de cualquier lanzamiento comercial se hace una **revisión legal** de la tabla de licencias con las versiones exactas fijadas (§10.3).

### Fuera de alcance (explícito)
- Audio con **varios idiomas mezclados** en un mismo archivo (se transcribe con el idioma dominante y se emite un warning si la confianza es baja).
- Transcripción en tiempo real o streaming.
- Multiusuario con aislamiento de datos (el sistema es *single-tenant*; ver §4.1).
- Uso de modelos con licencia no comercial en una instalación comercial: el sistema lo impide por configuración (ver §10).

### Etapas e hitos

| Etapa | Hito | Alcance |
|---|---|---|
| **1 — Core local** | **1A** | API `/api/v1` (health, auth, jobs), subida directa (≤200 MB), SQLite WAL, cola en BD, worker supervisor + proceso hijo, `MediaProcessor` + `TranscriptionEngine` (faster-whisper), exportadores TXT/SRT/VTT/JSON, CLI de claves, `download_models.py`, tests Nivel 1 |
| | **1B** | Subida por chunks reanudable, interfaz web React/TS completa, cancelación, retry, retención y purgas, **detección de duplicados y reutilización de resultados (§3.6)** |
| | **1C** | Diarización (pyannote), traducción (Argos; MADLAD-400 / TranslateGemma en GPU), `benchmark.py` con métricas de calidad y rendimiento, reportes CPU y GPU |
| **2 — Docker, servidor GPU, Colab** | — | Imágenes `api` (slim) y `worker` (cpu/gpu), Compose, PostgreSQL con cola `SKIP LOCKED`, acceso privado por VPN (o Caddy con HTTPS público), notebook de benchmarks en Colab |
| **3 — App móvil** | — | Expo (development build) + TypeScript: Share Sheet, subida reanudable en primer plano, subida de fondo vía sesión nativa (tras un spike), historial y exportación |

Cada hito tiene su propio plan de implementación y ciclo de pruebas. [M19]

### Plataformas y hardware soportados [M17]

| Perfil | SO | Configuración | Modelos recomendados |
|---|---|---|---|
| PC solo CPU | Windows 10/11 x64, Linux x86_64 | `DEVICE=cpu`, `COMPUTE_TYPE=int8` | `tiny`, `base`, `small` |
| PC con GPU NVIDIA | Windows 10/11 x64, Linux x86_64 | `DEVICE=cuda`, `COMPUTE_TYPE=float16` (o `int8_float16` si la VRAM es poca o la GPU no tiene buen FP16, como Pascal/GTX 10xx) | `medium`, `large-v3`, `large-v3-turbo` |
| Google Colab GPU | Linux | T4 / L4 / A100, `float16` | Solo benchmarks |
| Servidor Linux GPU | Linux + Docker + NVIDIA Container Toolkit | `float16` | `large-v3`, `large-v3-turbo` |

- **Matriz de versiones fijada y probada** en `docs/compat-matrix.md`: driver NVIDIA, CUDA 12.x, cuDNN 9 (requerido por CTranslate2 ≥ 4.5), versiones de `ctranslate2`, `faster-whisper`, `torch` y `pyannote.audio`. Lockfile obligatorio (`uv.lock` o `requirements-*.txt` con hashes).
- **FFmpeg ≥ 6** en el `PATH` (Windows: build estático; se verifica al arrancar y se reporta en `system/status`).
- Sin Apple Silicon/Metal.

---

## 2. Arquitectura del sistema

```mermaid
flowchart TD
    Web["Web (React + TS, servida por FastAPI)"] -->|"REST + X-API-Key"| API["FastAPI /api/v1 (sin torch / sin CTranslate2)"]
    Mobile["App Movil (Expo - Etapa 3)"] -->|"HTTPS / VPN + X-API-Key"| API

    API -->|"Metadata / Estado / Auth / Cola"| DB[("SQLite WAL (E1) / PostgreSQL (E2)")]
    API -->|"Streaming a disco"| Storage[("DATA_DIR: uploads/, jobs/, models/")]

    Sup["Worker Supervisor (claim atomico + lease + reaper)"] -->|"claim / heartbeat / progreso"| DB
    Sup -->|"spawn / terminate"| Child["Proceso hijo por job"]
    Child -->|"Lee media / escribe result.json atomico"| Storage
    Child -->|"progreso y eventos (cola IPC)"| Sup

    subgraph Pipeline["Pipeline en el proceso hijo (backend/app/pipeline/)"]
        P1["1. ffprobe + FFmpeg seguro: WAV 16 kHz mono"]
        P2["2. ASR faster-whisper + VAD: idioma, segmentos, palabras"]
        P3["3. Diarizacion opcional: pyannote + asignacion por palabra"]
        P4["4. Traduccion opcional por bloques de oraciones"]
        P5["5. Finalizar: result.json + limpieza"]
        P1 --> P2 --> P3 --> P4 --> P5
    end
    Child --> Pipeline
```

### Decisiones clave
- **El proceso de la API nunca importa librerías de ML.** Arranca rápido, consume poca memoria y no lo tira un fallo nativo de inferencia. [C2]
- **Proceso hijo por job** (`multiprocessing`, contexto `spawn`, válido en Windows y Linux): da cancelación dura, aislamiento de fallos y liberación total de RAM y VRAM al terminar. Configurable con `WORKER_REUSE_PROCESS=true` para reutilizar el hijo entre jobs con el mismo modelo. [C1, C2]
- **La cola vive en la base de datos** (interfaz `JobQueue`; `SQLiteJobQueue` en E1 y `PostgresJobQueue` con `FOR UPDATE SKIP LOCKED` en E2). Redis no forma parte del plan base. [B6]
- **Modo embebido** (`EMBEDDED_WORKER=true`): FastAPI lanza el *supervisor* en un hilo, que a su vez lanza procesos hijos. Un **file lock** en `DATA_DIR/worker.lock` garantiza un solo supervisor por instalación local (protege ante `uvicorn --workers N` o `--reload`). Modo separado: `EMBEDDED_WORKER=false` + `python -m app.worker`.

### Estructura del monorepo

```text
Audio2text/
├── backend/
│   ├── app/
│   │   ├── api/            # Rutas: health, system, auth, uploads, jobs; handlers de error
│   │   ├── core/           # Settings (.env), seguridad (X-API-Key), logging estructurado
│   │   ├── db/             # SQLAlchemy 2.x, sesión SQLite WAL, Alembic
│   │   ├── queue/          # JobQueue: SQLiteJobQueue / PostgresJobQueue
│   │   ├── worker/         # Supervisor, runner del proceso hijo, reaper, IPC de progreso
│   │   ├── pipeline/       # media, asr, diarization, alignment (opcional), translation, subtitles, exporters
│   │   ├── models/         # ModelManager: rutas de caché, carga/descarga, capacidades
│   │   ├── services/       # Orquestación de uploads, jobs, retención, espacio en disco
│   │   ├── cli.py          # keys create|list|revoke, jobs purge, doctor
│   │   └── main.py
│   ├── scripts/
│   │   ├── download_models.py   # Prefetch offline de los modelos del registro (con licencia clasificada)
│   │   └── benchmark.py         # Rendimiento + calidad (WER/CER/DER/chrF)
│   ├── tests/              # unit / integration / contract / slow
│   └── pyproject.toml      # extras: api, worker-cpu, worker-gpu, diarization, translation, alignment, bench
├── web/                    # React + TS + Vite + Tailwind
├── docker/                 # E2: Dockerfile.api, Dockerfile.worker-cpu, Dockerfile.worker-gpu, compose, Caddyfile
├── notebooks/              # E2: benchmark_colab.ipynb
├── mobile/                 # E3: Expo + TS
└── docs/
    ├── superpowers/specs/  # Especificaciones
    ├── superpowers/plans/  # Planes por hito
    ├── benchmarks/         # Reportes + datos de referencia (si su licencia lo permite)
    └── compat-matrix.md
```

### Extras de dependencias [M18]

| Extra | Contenido | Lo usa |
|---|---|---|
| `api` | fastapi, uvicorn, sqlalchemy, alembic, pydantic-settings | Proceso API |
| `worker-cpu` / `worker-gpu` | faster-whisper, ctranslate2, nvidia-ml-py (gpu) | Proceso hijo |
| `diarization` | pyannote.audio, torch | Proceso hijo |
| `translation` | argostranslate, ctranslate2, sentencepiece (MADLAD / M2M-100 / NLLB convertidos), transformers solo si se usa TranslateGemma | Proceso hijo |
| `alignment` | whisperx (opcional, aislado) | Proceso hijo |
| `bench` | jiwer, pyannote.metrics, sacrebleu, psutil | `benchmark.py` |

---

## 3. Pipeline de procesamiento

### 3.1 Formatos y límites
- **Audio:** `.mp3`, `.wav`, `.m4a`, `.ogg`, `.opus`, `.flac`, `.aac`, `.wma`, `.webm`
- **Video:** `.mp4`, `.mkv`, `.mov`, `.avi`, `.webm`, `.m4v`
- La extensión es un **filtro previo**. La **validación de verdad es ffprobe**: el `format_name` tiene que estar en una lista de demuxers permitidos y tiene que haber al menos una pista de audio. [C6]

| Variable | Defecto | Significado |
|---|---|---|
| `MAX_DIRECT_UPLOAD_BYTES` | `209715200` (200 MB) | Límite de `POST /jobs` (multipart) [C4] |
| `MAX_UPLOAD_SIZE_BYTES` | `5368709120` (5 GB) | Límite de la subida por chunks |
| `UPLOAD_CHUNK_SIZE_BYTES` | `5242880` (5 MB) | Tamaño sugerido; máximo aceptado = 2× |
| `MAX_MEDIA_DURATION_SECONDS` | `28800` (8 h) | Rechazo tras ffprobe/extracción |
| `MIN_FREE_DISK_BYTES` | `2147483648` (2 GB) | Margen mínimo tras reservar una subida [M11] |
| `UPLOAD_SESSION_TTL_HOURS` | `24` | TTL **deslizante** desde el último chunk [M12] |
| `JOB_MAX_ATTEMPTS` | `2` | Reintentos automáticos tras una interrupción [C3] |

### 3.2 Etapas (interfaces desacopladas)

Cada componente es un `Protocol` con implementación real y fake. Las **pruebas de contrato** (§8) corren la misma batería sobre ambas.

`stage` y rangos de `progress_pct` (se recalculan según las etapas activas del job):

| Etapa (`stage`) | Sin opcionales | Con diarización y/o traducción |
|---|---|---|
| `extracting_audio` | 0–5 | 0–5 |
| `transcribing` | 5–95 | 5–70 |
| `diarizing` | — | 70–85 (o 70–95 si no hay traducción) |
| `translating` | — | 85–95 (o 70–95 si no hay diarización) |
| `finalizing` | 95–100 | 95–100 |

El progreso se persiste **como máximo cada 2 s o cada 1 %**. [M9]

#### 1. Preprocesamiento — `MediaProcessor` (ffprobe + FFmpeg) [C6, A10]
- Ejecución segura: `-nostdin -hide_banner -protocol_whitelist file,pipe`, lista permitida de demuxers (se rechazan `hls`, `concat`, `tee` y otros de playlist o red), **timeouts** (ffprobe 30 s; FFmpeg `duración × 0,5 + 120 s`) y kill del proceso al cancelar.
- Selección de pista: `-map 0:a:{audio_track}` (por defecto `0`). Se informa cuántas pistas de audio hay. Si hay más de una, se emite el warning `MULTIPLE_AUDIO_TRACKS`.
- Salida: **WAV PCM s16le 16 kHz mono** en `jobs/<job_id>/work/audio_16k.wav`, sin filtros de loudness agresivos.
- `duration_seconds`: se toma de ffprobe; si viene `N/A` o es inconsistente, se **calcula del WAV** (`bytes_datos / 32000`).
- Errores: `INVALID_MEDIA`, `NO_AUDIO_TRACK`, `UNSUPPORTED_CONTAINER`, `MEDIA_TOO_LONG`, `MEDIA_PROBE_TIMEOUT`.
- Rutas: el archivo se guarda como `jobs/<job_id>/input/original.<ext>` (extensión normalizada). **Nunca** se usa el nombre provisto por el cliente en rutas.

#### 2. Idioma + transcripción — `TranscriptionEngine` (faster-whisper) [C1, A11, A12]
- `ASR_MODE=sequential` (por defecto) con `WhisperModel.transcribe`, o `batched` (solo GPU) con `BatchedInferencePipeline` y `ASR_BATCH_SIZE`.
- Parámetros por defecto:
  - `vad_filter=True` (Silero VAD), `word_timestamps=True`, `beam_size=5`.
  - `condition_on_previous_text=False` cuando `duration_seconds > 600` (evita bucles de repetición en audios largos).
  - Se conservan `compression_ratio_threshold`, `log_prob_threshold` y `no_speech_threshold` por defecto.
  - `initial_prompt` / `hotwords` desde las opciones del job.
- **Detección de idioma** (si `language=null`): votación sobre `LANG_DETECT_WINDOWS=3` ventanas de 30 s con voz (según el VAD) distribuidas en el archivo. Se usan los parámetros nativos de faster-whisper si la versión fijada los expone; si no, se implementa en el adaptador. Se registran `detected_language` y `language_probability`. Si la probabilidad es menor que `LANG_CONFIDENCE_WARN=0.5`, se emite el warning `LOW_LANGUAGE_CONFIDENCE`.
- **Post-filtro de calidad**: los segmentos con texto repetido más de N veces seguidas o con `avg_logprob` y `no_speech_prob` fuera de umbral se **marcan** (`flags: ["possible_hallucination"]`) sin borrarse, y se agrega el warning `POSSIBLE_HALLUCINATIONS`.
- El progreso se calcula con el `end` del último segmento sobre `duration_seconds`.
- **Persistencia inmediata y atómica**: al terminar se escribe `result.json` (`.tmp` → `fsync` → `os.replace`) antes de las etapas opcionales. [M10]

#### 3. Diarización opcional — `DiarizationEngine` (pyannote.audio) [A1, A2, A3]
- Solo corre si `enable_diarization=true` y `capabilities.diarization=true`.
- Pipeline de pyannote cargado **desde la caché local** (`HF_HUB_OFFLINE=1` en operación). El modelo concreto y su versión se fijan en la matriz de compatibilidad.
- Parámetros: `num_speakers` o `min_speakers`/`max_speakers` desde las opciones.
- **Asignación por palabra**: cada palabra recibe el hablante del turno con mayor solapamiento temporal (o el más cercano si no hay solapamiento). Después se **re-segmenta** en cada cambio de hablante, conservando los ids originales en `source_segment_id`.
- Etiquetas `SPEAKER_00`, `SPEAKER_01`, … ordenadas por primera aparición. Lista `speakers[]` con el tiempo total de habla de cada uno.
- Adaptador opcional de alineación forzada (`ALIGNER_BACKEND=whisperx`, extra `alignment`), apagado por defecto. Si el idioma no tiene modelo de alineación, se omite con el warning `ALIGNMENT_UNAVAILABLE`.
- Un fallo deja el job `completed` con el warning `DIARIZATION_FAILED`. Un OOM en GPU se reintenta una vez en CPU si `DIARIZATION_CPU_FALLBACK=true`.

#### 4. Traducción opcional — `TranslationEngine` [A4]
- Corre si `translate_to` no es nulo y es distinto del idioma de origen (forzado o detectado). Si son iguales, se emite el warning `TRANSLATION_SKIPPED_SAME_LANGUAGE`.
- **Traducción por bloques con contexto**: los segmentos se agrupan en oraciones o bloques (puntuación + pausas ≥ 0,7 s, hasta `TRANSLATION_MAX_TOKENS`), se traduce cada bloque y el resultado se **reparte** en los segmentos originales (por límites de oración y, dentro de una oración, proporcional a los caracteres). Se preservan timestamps y hablantes. Los bloques no cruzan cambios de hablante.
- Backends (`TRANSLATOR_BACKEND`) [L2]:

| Backend | Modelo | Licencia | Uso comercial | Hardware | Rol |
|---|---|---|---|---|---|
| `argos` | Argos Translate (paquetes OPUS-MT) | Librería MIT/CC0; modelos en general CC-BY 4.0 (verificar cada paquete) | Sí, con atribución | CPU | **Por defecto** |
| `madlad` | MADLAD-400 3B MT (vía CTranslate2) | Apache 2.0 | Sí | GPU recomendada | **Calidad en GPU (preferido)** |
| `translategemma` | TranslateGemma 4B / 12B | Términos de uso de Gemma | Sí, con obligaciones (trasladar las restricciones de uso a los términos del servicio) | GPU | Alternativa si gana en benchmarks y lo aprueba la revisión legal |
| `m2m100` | M2M-100 418M / 1.2B | MIT | Sí | CPU/GPU | Respaldo liviano |
| `nllb` | NLLB-200 (vía CTranslate2) | **CC-BY-NC 4.0** | **No** | GPU | Solo uso personal; requiere `ALLOW_NONCOMMERCIAL_MODELS=true` |

- La elección entre `madlad` y `translategemma` se hace con el **chrF de los benchmarks** sobre los pares de idiomas reales del proyecto (como mínimo es↔en y es↔pt).
- Mapeo de códigos por backend en `pipeline/translation/lang_codes.py`: ISO-639-1 → FLORES-200 para NLLB (`es` → `spa_Latn`), etiqueta `<2es>` para MADLAD, códigos ISO para M2M-100 y prompt con nombre de idioma para TranslateGemma. Los pares Argos que pivotean por inglés se informan en `capabilities.translation_pairs[].pivot`.
- Validación: si `language` viene forzado, el par se valida **al crear el job** (`400 TRANSLATION_PAIR_UNSUPPORTED`). Con autodetección, se valida en ejecución y, si el par no está soportado, se emite el warning `TRANSLATION_PAIR_UNSUPPORTED`.
- Un fallo deja el job `completed` con el warning `TRANSLATION_FAILED`.

#### 5. Finalización y exportadores [A5, B3]
- Se escribe el `result.json` final (atómico), se calculan las métricas, se aplica la política de retención y el job pasa a `completed`.
- Los exportadores son **determinísticos** desde `result.json` y nunca reprocesan audio:
  - `txt`: texto plano; con hablantes, un párrafo por turno con el prefijo `[SPEAKER_00]`.
  - `srt` / `vtt`: construidos con el **segmentador de subtítulos** a partir de las palabras:
    - `SUB_MAX_CHARS_PER_LINE=42`, `SUB_MAX_LINES=2`, `SUB_MIN_DURATION=1.0`, `SUB_MAX_DURATION=7.0`.
    - Cortes preferentes en puntuación o pausas y un bloque nuevo en cada cambio de hablante.
    - En SRT, el hablante va como prefijo `[SPEAKER_00]`; en VTT, con voice tag `<v SPEAKER_00>`.
    - Variante `translated`: se segmenta por los límites de los segmentos (no hay palabras traducidas con tiempo).
  - `json`: `result.json` completo.

### 3.3 Gestión de modelos — `ModelManager` [A13]
- Caché en `MODELS_DIR` (Whisper, pyannote y modelos de traducción del registro). `scripts/download_models.py` descarga todo con conexión. En operación, `HF_HUB_OFFLINE=1`. [A3]
- `ALLOWED_MODELS` configurable por servidor (por ejemplo, en CPU solo `tiny,base,small`). `DEFAULT_WHISPER_MODEL`.
- `GPU_MEMORY_MODE=sequential` (por defecto): cada modelo se libera al terminar su etapa. `resident`: se conservan si el hijo se reutiliza.
- **Registro de modelos con licencia** [L3]: cada modelo descargable se declara en `app/models/registry.yaml` con `id`, `revision` fijada, `license`, `commercial_use: true|false|conditional`, `attribution` y `obligations`. `download_models.py` solo descarga modelos del registro.
- **Control al arrancar**: si `ALLOW_NONCOMMERCIAL_MODELS=false` (por defecto), el `ModelManager` **se niega a cargar** cualquier modelo con `commercial_use: false` y lo excluye de las capacidades; si `.env` lo configura como backend, el arranque falla con un mensaje claro. Los modelos `conditional` se cargan pero se listan en `system/status.licenses` con sus obligaciones.
- **Capacidades** calculadas al arrancar y expuestas en `system/status`: modelos ASR en caché, `diarization` (pipeline en caché o descargable con token válido), `translation_pairs`, `ffmpeg_version`, `device`.

### 3.4 Worker, cola y resiliencia [C1, C2, C3, M13]
- **Claim atómico**:
  - SQLite: `BEGIN IMMEDIATE` + `UPDATE … WHERE id = (SELECT … WHERE status='queued' ORDER BY created_at LIMIT 1) RETURNING`.
  - PostgreSQL: `FOR UPDATE SKIP LOCKED`.
  - Se fijan `status=running`, `worker_id`, `lease_expires_at = now + 60 s` y se hace `attempts += 1`.
- **Heartbeat** cada 10 s, que renueva el lease. El hijo reporta progreso por IPC y el supervisor lo persiste.
- **Reaper** (al arrancar y cada 60 s): todo job `running`/`cancelling` con lease vencido se considera huérfano:
  - Si `attempts < JOB_MAX_ATTEMPTS` y el original existe → vuelve a `queued` (`stage=null`, `progress_pct=0`) con el warning `RETRIED_AFTER_INTERRUPTION`.
  - Si no → `failed` con `WORKER_INTERRUPTED`, y se limpian los temporales de `work/`.
- **Cancelación**:
  - Un job `queued` pasa a `cancelled` de inmediato.
  - Uno `running` pasa a `cancelling`: el supervisor envía `terminate()` al hijo (y `kill()` tras 10 s), mata FFmpeg si está activo, limpia `work/` y marca `cancelled`.
- **OOM en ASR** (detectado por excepción o por la salida del hijo con un error CUDA OOM): se reintenta en un **nuevo proceso hijo** con la escalera `batched→sequential`, después `float16→int8_float16`. Si vuelve a fallar → `failed` con `OOM_ERROR`. Los parámetros efectivos quedan en `metrics.effective_config`.
- **Timeout de job**: `JOB_TIMEOUT_FACTOR × duración + JOB_TIMEOUT_BASE` → `failed` con `JOB_TIMEOUT`.

### 3.5 Almacenamiento y retención
Rutas en la BD **relativas a `DATA_DIR`**. [M6]

```text
DATA_DIR/
├── app.db
├── worker.lock
├── uploads/<upload_id>.part
├── jobs/<job_id>/input/original.<ext>
├── jobs/<job_id>/work/audio_16k.wav
├── jobs/<job_id>/playback.opus        # opcional
└── jobs/<job_id>/result.json
```

- `KEEP_ORIGINAL_MEDIA=false` (por defecto): al pasar a `completed` se borran `input/` y `work/`.
- Jobs `failed` o `cancelled`: `work/` se borra siempre; `input/` se conserva `FAILED_MEDIA_RETENTION_HOURS=48` h para permitir `retry` y después se purga.
- `KEEP_PLAYBACK_AUDIO=false` (opcional): conserva una copia Opus de 32 kbps (~15 MB/h) para el reproductor sincronizado de la web.
- Purga periódica: subidas vencidas (`expires_at < now`), medios de jobs fallidos vencidos y, opcionalmente, `JOB_RETENTION_DAYS` (por defecto sin límite).
- **Pre-chequeo de espacio** al crear una subida o un job directo: `libre ≥ tamaño × 1,2 + MIN_FREE_DISK_BYTES`; si no, `507 INSUFFICIENT_STORAGE`. [M11]
- La reutilización de resultados (§3.6) depende de `result.json` y de los hashes guardados en la BD, **no** del original. Funciona igual con `KEEP_ORIGINAL_MEDIA=false`. Si se borra un job, sus capas dejan de estar disponibles para reutilizar.

### 3.6 Archivos ya procesados: detección y reutilización [D1–D8]

**Objetivo:** no volver a subir ni a procesar un archivo que ya se procesó, reutilizando todo lo que se pueda del resultado anterior.

#### 3.6.1 Identificación del archivo [D1]
Se guardan tres identificadores por job:

| Identificador | Cómo se calcula | Quién lo calcula | Para qué sirve |
|---|---|---|---|
| `input_size_bytes` | Tamaño exacto del archivo | Cliente y servidor | Filtro previo trivial |
| `input_quick_hash` | Algoritmo `a2t-qh-v1` (definición exacta abajo) | Cliente (opcional) y servidor | Detección **barata** de posibles duplicados **antes de subir**. Solo indica un candidato |
| `input_sha256` | SHA-256 del archivo completo | **Servidor** siempre, en streaming mientras recibe. Cliente solo para confirmar un candidato | Identidad **confirmada** |

**Algoritmo `a2t-qh-v1` (normativo, igual en servidor, web y móvil):**

```text
Constantes: S = 1048576 (1 MiB), K = 5, TAG = bytes ASCII "a2t-qh-v1"
Entrada:    archivo de N bytes (N = tamaño exacto)

h = SHA-256()
h.update(TAG)
h.update(N como entero sin signo de 64 bits, big-endian)
si N <= K * S:
    h.update(los N bytes del archivo)
si no:
    para i en 0..K-1:
        offset_i = floor(i * (N - S) / (K - 1))    # aritmética entera
        h.update(bytes[offset_i : offset_i + S])
resultado = "v1:" + hex en minúsculas de h
```

- La primera muestra empieza en el byte 0 y la última termina en el último byte. Como `N > 5 MiB`, las muestras nunca se superponen.
- En JavaScript, `i * (N - S)` entra en un `Number` sin pérdida para archivos de hasta ~2 PB (límite de 2^53), muy por encima de `MAX_UPLOAD_SIZE_BYTES`.
- El prefijo de versión (`v1:`) permite cambiar el algoritmo en el futuro: la búsqueda solo compara hashes de la misma versión y el servidor puede recalcular la versión nueva leyendo las muestras de los originales que conserve.
- **Vectores de prueba** en `docs/specs/quick-hash-vectors.json`: archivos de contenido determinístico (`byte j = (j*31+7) % 251`) con tamaños 0, 1, 1000, 5 MiB, 5 MiB + 1, 10 MiB + 12345 y 73 MiB + 999, con su `quick_hash` y su `sha256` esperados. **Las tres implementaciones (Python del servidor, TypeScript de la web y el módulo nativo del móvil) deben pasar los mismos vectores en sus tests.** Un cambio que rompa un vector es un cambio de versión del algoritmo.
- **El servidor nunca confía en los valores del cliente**: al cerrar la subida calcula su propio `quick_hash` (lee 5 muestras del archivo ya escrito) y su propio `sha256`, y esos son los que guarda. Si el `quick_hash` del cliente no coincide, se registra el evento `CLIENT_QUICK_HASH_MISMATCH` en el log (indica un bug en el cliente), sin afectar el job.

- El `quick_hash` lee ~5 MiB sin importar el tamaño del archivo, así que tarda menos de un segundo incluso en el celular. Por sí solo **no alcanza** para reutilizar un resultado: un archivo editado en una zona no muestreada tendría el mismo `quick_hash`.
- El servidor calcula ambos hashes **mientras escribe** el archivo (subida directa o chunks), sin una segunda lectura. En la subida por chunks, el SHA-256 incremental se guarda como estado serializable en la sesión (`hash_state`) para sobrevivir a reinicios. Si la librería no permite serializar el estado, al reanudar se rehashea el `.part` hasta `received_bytes` (lectura local, rápida).
- Alcance: detecta archivos **idénticos byte a byte**. El mismo audio recomprimido, convertido de formato o con los metadatos editados se considera un archivo distinto (ver §3.6.6).

#### 3.6.2 Capas reutilizables y claves de caché [D2]
El resultado se reutiliza **por capas**. Cada capa tiene una clave determinística (SHA-256 del JSON canónico de sus componentes):

| Capa | Componentes de la clave |
|---|---|
| `asr` | `input_sha256`, `audio_track`, `model_size` efectivo, `language` pedido (`null` = auto), `initial_prompt`, `hotwords`, `beam_size`, `ASR_PARAMS_VERSION`, `engine_version`* |
| `diarization` | clave `asr` + `num_speakers`, `min_speakers`, `max_speakers`, modelo de diarización, `ALIGNER_BACKEND` |
| `translation` | clave `asr` (o `diarization` si hubo diarización, porque la re-segmentación cambia los segmentos) + `translate_to`, `TRANSLATOR_BACKEND`, modelo de traducción |

\* `engine_version` (versiones de faster-whisper y CTranslate2) entra en la clave solo si `REUSE_ACROSS_ENGINE_VERSIONS=false`. Por defecto vale `true`: actualizar la librería no invalida resultados viejos. `ASR_PARAMS_VERSION` es un entero que se incrementa a mano cuando cambian parámetros por defecto que afectan la salida (por ejemplo, `condition_on_previous_text`).

`compute_type` y `device` **no** forman parte de la clave por defecto (el resultado de `float16` y de `int8` es equivalente a efectos prácticos). Se puede cambiar con `REUSE_STRICT_COMPUTE=true`.

Cada job registra sus claves y de qué job tomó cada capa (`job_layers`, §5).

#### 3.6.3 Flujo [D3]
1. **Antes de subir (opcional, cliente)**: `POST /api/v1/dedup/lookup` con `{size, quick_hash, options}`.
   - Si no hay candidatos → `{"match": "none"}` → subida normal.
   - Si hay candidatos → `{"match": "candidate", "candidates": [...]}`. El cliente calcula el **SHA-256 completo** (§3.6.5) y repite el lookup con `sha256`.
   - Si el `sha256` coincide → `{"match": "confirmed", "reusable_layers": ["asr", "diarization"], "missing_layers": ["translation"], "source_job_id": "…"}`. El cliente crea el job con `POST /api/v1/jobs/from-existing` **sin subir el archivo**.
2. **Durante o después de subir (siempre, servidor)**: al cerrar la subida (`complete` o `POST /jobs`), el servidor busca por `input_sha256`. Esto cubre a los clientes que no hicieron el lookup.
3. **Resolución por capas** (con `reuse=auto`):
   - Todas las capas pedidas existen → el job **nace `completed`**, con el resultado armado a partir de las capas reutilizadas. Ni siquiera se extrae el audio.
   - Existe `asr` pero falta una capa opcional → el job se encola con `reused_layers=["asr"]` y el worker ejecuta solo las etapas faltantes. **Diarizar necesita el audio**: si el original fue subido en este request se usa; si el job se creó sin subir (`from-existing`) y el original ya no está, la API responde `409 MEDIA_REQUIRED` indicando que hay que subirlo (la traducción, en cambio, no necesita el audio).
   - No existe `asr` → procesamiento completo.
4. **Duplicado en curso**: si hay un job **activo** con la misma clave `asr` y las mismas capas pedidas, se devuelve ese job (`200`, `duplicate_of_active=true`) en lugar de crear otro. Si pide capas adicionales, el nuevo job queda `queued` con `depends_on_job_id` y se ejecuta al terminar el anterior, reutilizando su `asr`.
5. Con `reuse=force` se ignora la caché y se procesa todo (útil para benchmarks o para comparar modelos).

#### 3.6.4 Materialización del resultado [D4]
- El job nuevo recibe una **copia propia** de `result.json` (son pocos MB), con `reused_from` en los metadatos de cada capa. Así el borrado de un job nunca rompe a otro.
- `metrics` registra `reused_layers` y el tiempo ahorrado estimado (suma de los tiempos de etapa del job origen).
- La web lo indica: *"Este archivo ya se procesó el 15/11 con large-v3 — se reutilizó la transcripción"*, con el botón **Reprocesar igual** (crea un job con `reuse=force`).

#### 3.6.5 Cálculo del hash en el cliente [D5]
- **Siempre opcional.** El servidor siempre calcula el hash al recibir, así que un cliente que no hashea solo pierde el ahorro de la subida, no la deduplicación.
- **Dos fases para no pagar el costo completo en cada subida**: el `quick_hash` (~5 MiB leídos) se calcula siempre que se pueda; el SHA-256 completo **solo** cuando el servidor informa un candidato, lo que en la práctica es raro.
- **Umbral**: con archivos pequeños (`< DEDUP_CLIENT_MIN_BYTES`, por defecto 25 MB, como las notas de voz) el cliente no hace lookup previo: subir cuesta lo mismo que verificar.
- **Web**: hash incremental por bloques (`File.slice` + implementación incremental de SHA-256 en WebAssembly o JS), en un Web Worker para no bloquear la UI, con barra de progreso "Verificando archivo…" y opción de omitirlo.
- **Móvil**: ver §9 (Etapa 3). El hash completo debe hacerse en código nativo; sin ese camino, se omite el lookup previo para archivos grandes.

#### 3.6.6 Límites y extensiones futuras [D6]
- No se detectan **recompresiones** (por ejemplo, un audio reenviado por mensajería) ni conversiones de formato.
- Extensión posible (fuera de alcance de la v3): hash del PCM decodificado (`audio_pcm_sha256`, calculado tras la extracción) para reconocer el mismo audio en otro contenedor o con otros metadatos. Solo evita el reprocesamiento, no la subida.
- Huella acústica (tipo Chromaprint) para casi-duplicados: solo como **sugerencia** en la UI, nunca para reutilizar automáticamente.

#### 3.6.7 Privacidad [D7]
- Mientras el sistema sea *single-tenant*, la búsqueda abarca todos los jobs.
- Si se activa `SCOPE_JOBS_BY_KEY=true`, el lookup y la reutilización se limitan a los jobs del mismo `owner_key_id` (si no, el lookup revelaría que otro usuario subió el mismo archivo).

---

## 4. Contrato de la API REST (`/api/v1`)

### 4.1 Autenticación y seguridad [A9, B5, M8]
- Header único `X-API-Key: <clave>` para la web y el móvil.
- Formato de clave: `a2t_` + `secrets.token_urlsafe(32)` (≥ 256 bits). Se guarda solo su **SHA-256** (adecuado para claves aleatorias de alta entropía) y la búsqueda se hace por hash.
- **Gestión por CLI**: `python -m app.cli keys create --label web-local`, `keys list` y `keys revoke <id>`. La clave en texto plano se muestra una sola vez.
- **Bootstrap**: si no hay claves activas, se crea una desde `BOOTSTRAP_API_KEY`, o se genera y se imprime una sola vez en consola. Se recomienda borrar `BOOTSTRAP_API_KEY` del `.env` después del primer arranque.
- `last_used_at` se actualiza como máximo cada 5 min.
- *Single-tenant*: toda clave activa ve todos los jobs. Se registra `owner_key_id` para auditoría y para una separación futura (`SCOPE_JOBS_BY_KEY=false`).
- `GET /health` es el único endpoint público y devuelve `{"status":"ok"}`.
- Web: CSP estricta (`default-src 'self'`), sin `dangerouslySetInnerHTML` (las transcripciones son texto no confiable).
- E2: rate limit en `/auth/verify` y en los endpoints de escritura cuando la API se expone fuera de localhost.

### 4.2 Endpoints

| Método | Ruta | Descripción | Éxito |
|---|---|---|---|
| `GET` | `/health` | Healthcheck público mínimo | `200` |
| `GET` | `/system/status` | Dispositivo, GPU, versiones, `capabilities`, modelos permitidos, espacio libre, largo de la cola | `200` |
| `POST` | `/auth/verify` | Valida `X-API-Key` | `200 {"valid":true,"label":"…"}` |
| `POST` | `/jobs` | Subida directa multipart (`file` + campo `options` en JSON), ≤ `MAX_DIRECT_UPLOAD_BYTES`. Acepta `Idempotency-Key` | `202 JobSummary` |
| `POST` | `/dedup/lookup` | Busca un archivo ya procesado: `{size, quick_hash, sha256?, options}`. Ver §3.6.3 | `200 {match, candidates?, source_job_id?, reusable_layers?, missing_layers?, media_available?}` |
| `POST` | `/jobs/from-existing` | Crea un job sin subir el archivo, a partir de un `sha256` confirmado: `{sha256, filename, options}`. Acepta `Idempotency-Key` | `201 JobSummary` (`completed`), `202 JobSummary` (faltan capas que no requieren audio) o `409 MEDIA_REQUIRED` |
| `POST` | `/uploads` | Inicia una sesión de chunks (`filename`, `total_size`, `options`, `sha256?`, `quick_hash?`). Valida opciones, capacidades y espacio. Si se envía un `sha256` que coincide con un resultado reutilizable completo, responde sin abrir sesión | `201 {upload_id, chunk_size, max_chunk_size, expires_at}` o `200 {dedup: {match: "confirmed", …}}` |
| `GET` | `/uploads/{id}` | Estado para reanudar | `200 {status, received_bytes, total_size, expires_at, job_id?}` |
| `PATCH` | `/uploads/{id}` | Chunk binario (`Content-Type: application/offset+octet-stream`, `X-Chunk-Offset`, `X-Chunk-SHA256?`) | `200 {received_bytes, next_offset}` |
| `DELETE` | `/uploads/{id}` | Aborta y borra el temporal | `204` |
| `POST` | `/uploads/{id}/complete` | Verifica el tamaño (y el `sha256` si se envió) y encola. **Idempotente**: si ya se completó, devuelve el mismo job | `202 JobSummary` |
| `GET` | `/jobs` | Historial (`limit`, `offset`, `status`, `q` sobre el nombre de archivo) | `200 {items, total}` |
| `GET` | `/jobs/{id}` | `JobDetail` | `200` |
| `GET` | `/jobs/{id}/result` | `JobResult` | `200` |
| `GET` | `/jobs/{id}/export` | `format=txt\|srt\|vtt\|json`, `variant=original\|translated`, `include_speakers=bool` | `200` adjunto |
| `GET` | `/jobs/{id}/playback` | Audio Opus (si `KEEP_PLAYBACK_AUDIO`), con soporte de `Range` | `200/206` |
| `POST` | `/jobs/{id}/cancel` | Cancela un job `queued` o `running` | `200 JobSummary` |
| `POST` | `/jobs/{id}/retry` | Reencola un job `failed`/`cancelled` cuyo original sigue disponible | `202 JobSummary` |
| `DELETE` | `/jobs/{id}` | Borra un job terminal y sus archivos | `204` |

**Semántica de `PATCH /uploads/{id}`** [A7]:
- Hay un lock por sesión: un segundo `PATCH` concurrente recibe `409 UPLOAD_BUSY`.
- Si `offset == received_bytes`: se escribe en el `.part`, se hace `fsync` y después se actualizan `received_bytes` y `expires_at`.
- Si `offset + len ≤ received_bytes`: `200` sin cambios (reintento de un chunk ya recibido).
- En otro caso: `409 OFFSET_MISMATCH` con `details.expected_offset`.
- Si el chunk supera `max_chunk_size` → `413`; si supera `total_size` → `400`; si el checksum no coincide → `400 CHUNK_CHECKSUM_MISMATCH`.
- Al reanudar tras una caída, el servidor trunca el `.part` a `received_bytes`.

**Subida directa** [C4]: se rechaza por `Content-Length` antes de leer, se cuentan los bytes en streaming y se corta al superar el límite (`413 USE_CHUNKED_UPLOAD`). Se escribe directo en `jobs/<id>/input/` y se borra ante cualquier error.

**Descargas desde la web** [A8]: la web usa `fetch` con header → `Blob` → `URL.createObjectURL`. No se usan enlaces `<a href>` directos.

**Reglas de estado** [M3]:

| Operación | Estado no válido | Respuesta |
|---|---|---|
| `cancel` | `completed`, `failed`, `cancelled` | `409 JOB_NOT_CANCELLABLE` |
| `DELETE` | `queued`, `running`, `cancelling` | `409 JOB_ACTIVE` (cancelar primero) |
| `result` / `export` | ≠ `completed` | `409 JOB_NOT_READY` |
| `export variant=translated` | sin traducción | `409 TRANSLATION_NOT_AVAILABLE` |
| `retry` | original ya purgado | `409 MEDIA_NOT_AVAILABLE` |

### 4.3 Opciones de creación de job [M4, M5]

```json
{
  "language": null,
  "enable_diarization": false,
  "num_speakers": null,
  "min_speakers": null,
  "max_speakers": null,
  "translate_to": null,
  "model_size": null,
  "initial_prompt": null,
  "hotwords": null,
  "audio_track": 0,
  "reuse": "auto"
}
```

- `language`: `null` (autodetección) o código ISO-639-1 soportado por Whisper.
- `enable_diarization`: requiere `capabilities.diarization=true`; si no, `400 DIARIZATION_UNAVAILABLE`.
- `num_speakers` excluye a `min_speakers`/`max_speakers`; rango 1–20; solo válido con diarización.
- `translate_to`: `null` o ISO-639-1. Se valida según §3.2-4.
- `model_size`: `null` (usa `DEFAULT_WHISPER_MODEL`) o un valor de `ALLOWED_MODELS`; si no, `400 MODEL_NOT_ALLOWED`.
- `initial_prompt` (≤ 500 caracteres) y `hotwords` (≤ 50 términos): vocabulario de dominio.
- `audio_track`: índice de la pista de audio (0 por defecto).
- `reuse`: `"auto"` (por defecto; reutiliza las capas disponibles según §3.6) o `"force"` (ignora la caché y procesa todo). [D3]
- El formato de exportación preferido es una **preferencia de la UI** (se guarda en el cliente), no una opción del job.

### 4.4 Esquemas [M2, B2]

**`JobSummary`**
```json
{
  "id": "uuid", "status": "running", "stage": "transcribing", "progress_pct": 42,
  "original_filename": "entrevista.mp4", "media_type": "video",
  "created_at": "2026-12-02T18:00:00Z", "updated_at": "2026-12-02T18:05:12Z"
}
```

**`JobDetail`** = `JobSummary` +
```json
{
  "options": { "...": "..." }, "file_size_bytes": 812345678, "duration_seconds": 3612.4,
  "detected_language": "en", "language_probability": 0.98,
  "queue_position": null, "eta_seconds": 540, "attempts": 1,
  "engine": { "asr": "faster-whisper 1.x", "model": "large-v3", "device": "cuda", "compute_type": "float16" },
  "metrics": { "stage_seconds": { "extracting_audio": 21.3, "transcribing": 410.0 }, "model_load_seconds": 6.2, "rtf": 0.12 },
  "warnings": [ { "code": "LOW_LANGUAGE_CONFIDENCE", "message": "…" } ],
  "error": null, "started_at": "…", "completed_at": null,
  "input_sha256": "9f2c…",
  "reuse": { "layers": { "asr": "job-uuid-origen", "diarization": null }, "saved_seconds_estimate": 1840.5 },
  "depends_on_job_id": null
}
```
`eta_seconds` se estima con el RTF histórico del modelo y dispositivo (o `null` si no hay datos).

**`JobResult`** (`result.json`) [B4]
```json
{
  "schema_version": 1,
  "job_id": "uuid",
  "detected_language": "en",
  "language_probability": 0.98,
  "duration_seconds": 3612.4,
  "translated_to": "es",
  "translation_backend": "argos",
  "full_text": "...",
  "translated_full_text": "...",
  "speakers": [ { "id": "SPEAKER_00", "total_speech_seconds": 1820.5 } ],
  "warnings": [],
  "segments": [
    {
      "id": 0,
      "source_segment_id": 0,
      "start": 0.42,
      "end": 4.85,
      "speaker": "SPEAKER_00",
      "text": "Hello everyone...",
      "translated_text": "Hola a todos...",
      "avg_logprob": -0.21,
      "no_speech_prob": 0.01,
      "flags": [],
      "words": [ { "start": 0.42, "end": 0.80, "word": "Hello", "probability": 0.97, "speaker": "SPEAKER_00" } ]
    }
  ]
}
```
`words` se incluye siempre en `result.json`. `GET /result?include_words=false` (valor por defecto en la web) lo omite para aliviar el payload.

### 4.5 Errores [M1, M2]

Formato único, incluidas las validaciones (handler propio para `RequestValidationError` y `HTTPException`):

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "…", "details": { "fields": [] } } }
```

| Código | HTTP | Cuándo |
|---|---|---|
| `UNAUTHORIZED` | 401 | Falta la clave o es inválida o está revocada |
| `VALIDATION_ERROR` | 422 | Cuerpo o parámetros inválidos |
| `UNSUPPORTED_EXTENSION` | 400 | Extensión fuera de la lista |
| `DIARIZATION_UNAVAILABLE` | 400 | Diarización pedida sin capacidad |
| `TRANSLATION_PAIR_UNSUPPORTED` | 400 | Par no soportado (con idioma forzado) |
| `MODEL_NOT_ALLOWED` | 400 | `model_size` fuera de `ALLOWED_MODELS` |
| `CHUNK_CHECKSUM_MISMATCH` / `UPLOAD_SIZE_MISMATCH` | 400 | Integridad |
| `NOT_FOUND` | 404 | Job o subida inexistente |
| `OFFSET_MISMATCH` / `UPLOAD_BUSY` / `UPLOAD_EXPIRED` | 409 | Protocolo de chunks |
| `JOB_NOT_CANCELLABLE` / `JOB_ACTIVE` / `JOB_NOT_READY` / `TRANSLATION_NOT_AVAILABLE` / `MEDIA_NOT_AVAILABLE` | 409 | Reglas de estado |
| `MEDIA_REQUIRED` | 409 | `from-existing` pide una capa que necesita el audio (diarización) y el original ya no está: hay que subirlo |
| `DEDUP_NOT_FOUND` | 404 | `from-existing` con un `sha256` sin resultados reutilizables |
| `USE_CHUNKED_UPLOAD` / `FILE_TOO_LARGE` / `CHUNK_TOO_LARGE` | 413 | Límites |
| `INSUFFICIENT_STORAGE` | 507 | Sin espacio |

Códigos de fallo de job (`jobs.error_code`): `INVALID_MEDIA`, `NO_AUDIO_TRACK`, `UNSUPPORTED_CONTAINER`, `MEDIA_TOO_LONG`, `MEDIA_PROBE_TIMEOUT`, `OOM_ERROR`, `JOB_TIMEOUT`, `WORKER_INTERRUPTED`, `INTERNAL_ERROR`.
Códigos de warning: `LOW_LANGUAGE_CONFIDENCE`, `POSSIBLE_HALLUCINATIONS`, `MULTIPLE_AUDIO_TRACKS`, `DIARIZATION_FAILED`, `ALIGNMENT_UNAVAILABLE`, `TRANSLATION_FAILED`, `TRANSLATION_PAIR_UNSUPPORTED`, `TRANSLATION_SKIPPED_SAME_LANGUAGE`, `RETRIED_AFTER_INTERRUPTION`.

---

## 5. Modelo de datos (SQLite WAL → PostgreSQL) [A6, M6, M7]

SQLAlchemy 2.x + Alembic. Tipos portables: `JSON` (JSONB en PostgreSQL), `DateTime(timezone=True)` en UTC y enums como `String` + `CHECK`.
Pragmas SQLite al abrir cada conexión: `journal_mode=WAL`, `busy_timeout=5000`, `foreign_keys=ON`, `synchronous=NORMAL`.
**Restricción**: SQLite WAL requiere que `app.db` esté en un **filesystem local** (no NFS/SMB), incluso entre contenedores del mismo host.

### `jobs`
| Columna | Tipo | Notas |
|---|---|---|
| `id` | TEXT PK (UUID) | |
| `status` | TEXT CHECK | `queued, running, cancelling, completed, failed, cancelled` |
| `stage` | TEXT NULL CHECK | `extracting_audio, transcribing, diarizing, translating, finalizing` |
| `progress_pct` | INTEGER 0–100 | |
| `cancel_requested` | BOOLEAN | default `false` |
| `attempts` | INTEGER | default `0` |
| `worker_id` | TEXT NULL | |
| `lease_expires_at` | TIMESTAMP NULL | |
| `owner_key_id` | TEXT FK → `api_keys.id` | `ON DELETE SET NULL` |
| `upload_source` | TEXT CHECK | `direct, chunked` |
| `original_filename` | TEXT | solo para mostrar |
| `media_type` | TEXT CHECK NULL | `audio, video` (se fija tras ffprobe) |
| `file_size_bytes` | INTEGER | |
| `duration_seconds` | REAL NULL | |
| `options` | JSON | |
| `detected_language`, `language_probability` | TEXT NULL, REAL NULL | |
| `engine` | JSON NULL | asr, model, device, compute_type, versiones |
| `metrics` | JSON NULL | tiempos por etapa, carga de modelo, rtf, config efectiva |
| `warnings` | JSON | default `[]` |
| `error_code`, `error_message` | TEXT NULL | |
| `input_relpath`, `result_relpath`, `playback_relpath` | TEXT NULL | relativos a `DATA_DIR` |
| `created_at`, `updated_at`, `started_at`, `completed_at` | TIMESTAMP | |
| `input_size_bytes` | INTEGER NULL | [D1] |
| `input_quick_hash` | TEXT NULL | [D1] |
| `input_sha256` | TEXT NULL | [D1]; se fija al cerrar la subida |
| `reuse_mode` | TEXT CHECK | `auto, force` |
| `depends_on_job_id` | TEXT FK NULL | job activo del que se espera la capa `asr` [D3] |

Índices: `(status, created_at)`, `(lease_expires_at)` parcial para `status='running'`, `(created_at DESC)`, `(input_sha256)`, `(input_size_bytes, input_quick_hash)`.

### `job_layers` [D2]
Una fila por capa producida o reutilizada por cada job.

| Columna | Tipo | Notas |
|---|---|---|
| `job_id` | TEXT FK → `jobs.id` | `ON DELETE CASCADE` |
| `layer` | TEXT CHECK | `asr, diarization, translation` |
| `cache_key` | TEXT | SHA-256 del JSON canónico de componentes |
| `cache_key_components` | JSON | para auditoría y depuración |
| `source_job_id` | TEXT NULL | job del que se reutilizó (`NULL` = se produjo en este job) |
| `stage_seconds` | REAL NULL | tiempo de producción original (para estimar el ahorro) |
| `created_at` | TIMESTAMP | |

PK: `(job_id, layer)`. Índice: `(layer, cache_key)` para la búsqueda. Solo cuentan como reutilizables las capas de jobs `completed` cuyo `result.json` existe.

### `upload_sessions`
| Columna | Tipo | Notas |
|---|---|---|
| `id` | TEXT PK (UUID) | |
| `owner_key_id` | TEXT FK | |
| `filename` | TEXT | solo para mostrar |
| `total_size_bytes`, `received_bytes`, `chunk_size_bytes` | INTEGER | |
| `sha256` | TEXT NULL | hash esperado del archivo completo |
| `options` | JSON | ya validadas |
| `temp_relpath` | TEXT | |
| `status` | TEXT CHECK | `uploading, completed, expired, aborted` |
| `job_id` | TEXT FK NULL | se fija en `complete` (idempotencia) |
| `quick_hash` | TEXT NULL | enviado por el cliente (opcional) |
| `client_sha256` | TEXT NULL | enviado por el cliente; se verifica contra el hash del servidor |
| `hash_state` | BLOB NULL | estado incremental del SHA-256 del servidor (§3.6.1) |
| `created_at`, `updated_at`, `expires_at` | TIMESTAMP | `expires_at` deslizante |

Índice: `(status, expires_at)`.

### `api_keys`
`id`, `label`, `key_hash` (UNIQUE), `key_prefix` (primeros 8 caracteres, para identificarla en `keys list`), `is_active`, `created_at`, `last_used_at`, `revoked_at`.

### `idempotency_keys`
`key` + `owner_key_id` (PK compuesta), `request_hash`, `job_id`, `created_at`. Se purga a las 24 h. Si llega la misma clave con otro cuerpo → `409 IDEMPOTENCY_CONFLICT`.

---

## 6. Interfaz web (Etapa 1B)

SPA en React + TypeScript + Vite + Tailwind.
- **En producción la sirve FastAPI** desde `web/dist` en el mismo origen (sin CORS). En desarrollo, el proxy de Vite redirige `/api` al backend. `CORS_ORIGINS` solo hace falta para orígenes extra. [M15]

1. **Acceso**: ingreso de la clave, validación con `/auth/verify`, guardado en `localStorage` y botón de cerrar sesión.
2. **Nuevo trabajo**:
   - Drag-and-drop. Subida directa si el archivo pesa ≤ 20 MB; por chunks si pesa más.
   - Barra de progreso de subida, pausa y reanudación. Para reanudar tras recargar la página, se guardan `{upload_id, name, size, lastModified}` y se pide **volver a seleccionar el archivo**, verificando que coincida. [M14]
   - Opciones: idioma (Automático o lista), modelo (según `ALLOWED_MODELS`), diarización (con número de hablantes opcional), traducir a (pares según `capabilities`), vocabulario o prompt (avanzado). Las opciones no disponibles se muestran deshabilitadas con una explicación.
   - El formato de descarga preferido se guarda en `localStorage`.
   - **Detección de duplicados** [D5]: para archivos ≥ 25 MB, el cliente calcula el `quick_hash` y hace `POST /dedup/lookup`. Si hay un candidato, muestra "Verificando archivo…" mientras calcula el SHA-256 en un Web Worker (cancelable). Si se confirma, ofrece **Usar resultado existente** (por defecto) o **Reprocesar igual**. Si el lookup falla o el usuario lo omite, se sube normalmente.
3. **Historial y visor**:
   - Lista con estado, etapa, progreso, posición en la cola y ETA. Polling cada 2 s solo mientras haya jobs activos (con backoff si la pestaña está oculta).
   - Botones de cancelar, reintentar y eliminar según las reglas de estado.
   - Detalle con pestañas *Texto*, *Segmentos* y *Traducción*. **Lista virtualizada** y búsqueda dentro de la transcripción. Si existe `playback`, reproductor sincronizado (clic en un segmento → seek; resaltado del segmento activo). [M16]
   - Warnings visibles (por ejemplo, posibles alucinaciones marcadas en el texto), métricas y descargas vía `fetch` → `Blob`.

---

## 7. Manejo de errores y resiliencia

| Escenario | Comportamiento |
|---|---|
| Archivo corrupto, sin audio, contenedor no permitido o playlist | ffprobe seguro falla en la etapa 1 → `failed` (`INVALID_MEDIA` / `NO_AUDIO_TRACK` / `UNSUPPORTED_CONTAINER`) sin cargar modelos |
| ffprobe/FFmpeg colgado | Timeout → `failed` `MEDIA_PROBE_TIMEOUT` / `INTERNAL_ERROR` |
| Diarización pedida sin capacidad | `400 DIARIZATION_UNAVAILABLE` al crear |
| Fallo en etapa opcional | `result.json` del ASR ya persistido → `completed` + warning |
| CUDA OOM en ASR | Nuevo proceso hijo con la escalera `batched→sequential→int8_float16`; si persiste → `OOM_ERROR` |
| CUDA OOM en diarización | Reintento en CPU (si está habilitado) o warning `DIARIZATION_FAILED` |
| Caída del hijo (segfault, kill del SO) | El supervisor detecta el exit code, registra el error y aplica la política de reintentos |
| Caída del supervisor o de la API | Lease vencido → el reaper reencola o marca `WORKER_INTERRUPTED` |
| Cancelación | `terminate`/`kill` del hijo y de FFmpeg, limpieza de `work/` → `cancelled` |
| Subida abandonada | TTL deslizante vencido → `expired` y se borra el `.part` |
| Cliente reintenta `complete` o `POST /jobs` | Idempotencia: devuelve el mismo job |
| Disco lleno durante la subida o la extracción | `507` en la subida; `failed` `INTERNAL_ERROR` en el job, limpiando parciales |

Observabilidad: logs JSON estructurados con `job_id`, `upload_id` y `worker_id`; métricas por etapa en `metrics`.

---

## 8. Estrategia de pruebas y benchmarks

### Nivel 1 — Automáticas rápidas (pytest, sin GPU, en cada commit)
- **Unitarias**: validación de opciones y capacidades; hashing y CLI de claves; máquina de estados de jobs (transiciones válidas e inválidas); segmentador de subtítulos (límites de caracteres, duración, cambios de hablante); exportadores TXT/SRT/VTT/JSON (golden files); asignación de hablantes por solapamiento; reagrupado y reparto de traducción; mapeo de códigos de idioma; cálculo de duración desde el WAV; retención y purgas.
- **Contrato**: la misma batería se corre sobre `Fake*Engine` y sobre los motores reales (los reales marcados `slow`).
- **Integración** (FastAPI `TestClient` + SQLite temporal + FFmpeg real + fakes):
  - Subida directa (incluido el corte por tamaño).
  - Chunks: reanudación, offsets fuera de orden, chunk repetido, carrera concurrente, checksum, `complete` idempotente, abortar, expiración.
  - Fallo en etapa opcional con conservación del resultado.
  - Cancelación de un job en cola y de uno en ejecución (hijo terminado).
  - Reaper: lease vencido → reencolado y después `failed`.
  - Archivo HLS disfrazado de `.mp4` → rechazado.
  - WebM sin duración → progreso correcto.
  - Formato de error en los 422.
  - **Deduplicación** [D8]:
    - El hash del servidor coincide con `hashlib.sha256` del archivo, también tras reanudar una subida por chunks interrumpida.
    - Mismo archivo con las mismas opciones → el job nace `completed` sin invocar al worker.
    - Mismo archivo con diarización nueva → solo corre la etapa faltante.
    - Mismo archivo con otro `model_size` → procesamiento completo.
    - `reuse=force` → procesamiento completo.
    - Duplicado mientras el original está activo → se devuelve el job activo.
    - Borrar el job origen no afecta al job que reutilizó su resultado.
    - Un `quick_hash` que coincide pero un `sha256` distinto (archivo editado en una zona no muestreada) **no** reutiliza.
    - `from-existing` con diarización faltante y original purgado → `409 MEDIA_REQUIRED`.
    - Un `client_sha256` que no coincide con el hash del servidor → `400 CHUNK_CHECKSUM_MISMATCH` en `complete` (archivo corrupto en tránsito).
  - Unitarias de `cache_key`: estabilidad del JSON canónico y que cada componente cambie la clave.
  - **Vectores de `a2t-qh-v1`**: el mismo `quick-hash-vectors.json` se verifica en pytest (servidor), Vitest (web) y en los tests nativos del módulo móvil (iOS/Android). También se prueba el cálculo por lectura en muestras sobre un archivo real en disco, no solo en memoria.
- **Web**: Vitest (lógica de subida y reanudación) + un smoke de Playwright (login → subir WAV de 5 s → ver resultado → descargar SRT).

### Nivel 1b — Smoke real (`pytest -m slow`, CPU)
Modelo `tiny` real sobre una muestra corta con referencia: verifica la integración real de faster-whisper, el idioma y que el WER esté por debajo de un umbral amplio.

### Nivel 2 — Benchmarks (`scripts/benchmark.py`) [C7, A14]
Muestras con **transcripción de referencia** (y RTTM para diarización). Se documentan origen y licencia de cada una:

| Muestra | Contenido | Métricas de calidad |
|---|---|---|
| 1 | 1–2 min, 1 hablante | WER/CER |
| 2 | 3–5 min, otro idioma | Acierto de idioma, WER/CER, chrF de la traducción (opcional) |
| 3 | 5–10 min, 2+ hablantes | WER, **DER** (`pyannote.metrics`), precisión del número de hablantes |
| 4 | Video de 1 a 2+ h | WER sobre fragmentos de referencia, warnings de alucinación, estabilidad de memoria |

Métricas de rendimiento por corrida:
- Duración del audio, tiempo por etapa, **carga del modelo** (frío y caliente) separada de la inferencia, tiempo total.
- **RTF** (`tiempo_procesamiento / duración_audio`; menor es mejor).
- **Pico de RAM** (`psutil`, proceso + hijos).
- **Pico de VRAM** muestreado con **NVML** (`nvidia-ml-py`).

Cada fila registra: modelo, `compute_type`, `ASR_MODE`, dispositivo, GPU, driver, y versiones de CTranslate2, faster-whisper y pyannote. Salida en Markdown + CSV en `docs/benchmarks/`.

Normalización de texto para el WER: minúsculas, sin puntuación y con números normalizados (definida en `bench/normalize.py`).

**Orden de ejecución**:
1. **PC CPU**: Nivel 1 + 1b + muestras 1–3 con `base`/`small` (`int8`) + muestra 4 solo con subida y extracción.
2. **PC GPU NVIDIA**: las 4 muestras con `medium`, `large-v3` y `large-v3-turbo` (`float16` e `int8_float16`), con diarización.
3. **Colab GPU / servidor Docker GPU**: batería completa para elegir la configuración de producción con el criterio **calidad primero, RTF después**.

---

## 9. Etapas 2 y 3

### Etapa 2 — Docker, servidor GPU y Colab [M18, B6, B7, B8]
- **Imágenes**:
  - `api`: Python 3.11 slim + FFmpeg (solo para ffprobe), sin torch.
  - `worker-cpu`: Python 3.11 + FFmpeg + extras `worker-cpu`, `diarization`, `translation`.
  - `worker-gpu`: base NVIDIA CUDA 12 + cuDNN 9 runtime con los mismos extras; GPU por `deploy.resources.reservations.devices`.
- **Servicios**: `api` (sirve también `web/dist`), `worker` (supervisor + hijos) y `db` (PostgreSQL 16, recomendado al separar contenedores; SQLite WAL solo si API y worker comparten un volumen local).
- **Volúmenes**: `models_cache` (montado de solo lectura en operación, con `HF_HUB_OFFLINE=1`) y `app_data`.
- **Acceso remoto**: **recomendado por VPN privada** (Tailscale/WireGuard). Alternativa: `caddy` con HTTPS automático (dominio público + puertos 80/443, o desafío DNS), rate limiting y límites de cuerpo alineados con `UPLOAD_CHUNK_SIZE_BYTES`.
- **Colab** (`notebooks/benchmark_colab.ipynb`): instala `backend/[worker-gpu,diarization,translation,bench]` y ejecuta `benchmark.py`. Las sesiones son efímeras y tienen límites de uso; hay que revisar los términos vigentes de Colab antes de exponer cualquier servicio. **No se usa como backend del móvil.**

### Etapa 3 — App móvil (Android e iOS) [C5]
- **Stack**: React Native + Expo + TypeScript con **development build** (necesario para recibir archivos del Share Sheet mediante un config plugin; Expo Go no alcanza).
- **Credenciales**: `serverUrl` y `apiKey` en `expo-secure-store`.
- **Entrada**: selector de archivos + Share Sheet (notas de voz y videos de mensajería o de la galería).
- **Subida**:
  - **Primer plano**: cliente de chunks reanudable (`POST /uploads` → `PATCH` → `complete`), que reanuda ante cortes de red y al volver a la app.
  - **Segundo plano**: se evalúa en un **spike inicial** una sesión de subida nativa en segundo plano del SO contra un endpoint de cuerpo completo (`PUT /api/v1/uploads/{id}/content`, streaming a disco, no reanudable por chunks). Se decide según el resultado del spike.
- **Detección de duplicados en el teléfono** [D5]:
  - El `quick_hash` lee ~5 MiB del archivo, así que es barato en cualquier teléfono.
  - El **SHA-256 completo se calcula solo si el servidor informa un candidato**, y siempre con **código nativo** que lea el archivo en bloques (los SoC ARM modernos aceleran SHA-256 por hardware; el límite real es la lectura del almacenamiento). **No** se hashea en JS pasando bloques por el bridge (base64): es lento, consume batería y memoria.
  - Si la versión de Expo fijada no ofrece hash SHA-256 incremental de archivos, se agrega un módulo nativo mínimo (Expo Modules API: `CC_SHA256` en iOS, `MessageDigest` en Android). Hay que verificarlo en el spike de la Etapa 3.
  - Mientras no exista el camino nativo, la app solo hace el lookup previo con archivos < 25 MB o lo omite, y la deduplicación ocurre en el servidor al terminar la subida.
  - El hash se calcula en primer plano antes de iniciar la subida. Si el usuario sale de la app, se cancela y se sube directamente.
- **Seguimiento**: polling de progreso en primer plano (las notificaciones push quedan como mejora futura), historial y exportación o copia de `.txt` y `.srt` (descarga con header).
- **Red**: iOS exige HTTPS con un certificado válido (ATS). Por eso se usa VPN o Caddy con un certificado público, sin autofirmados.

---

## 10. Licencias y comercialización futura [B9, L1–L5]

### 10.1 Política
- **Por defecto, solo componentes aptos para uso comercial** (`ALLOW_NONCOMMERCIAL_MODELS=false`). Una instalación personal puede activar los no comerciales de forma explícita, y queda registrado en `system/status`.
- Todo modelo nuevo entra al proyecto **solo a través del registro** (`registry.yaml`, §3.3) con su licencia clasificada. Un PR que agrega un modelo sin clasificar no se acepta.
- Las licencias de los **datasets de benchmark** también se registran (`docs/benchmarks/DATASETS.md`): los de licencia NC pueden usarse para medir, pero no para entrenar ni ajustar modelos que se distribuyan.

### 10.2 Inventario

| Componente | Licencia | Uso comercial | Obligaciones / notas |
|---|---|---|---|
| Whisper (pesos) | MIT | Sí | Conservar el aviso de licencia |
| faster-whisper / CTranslate2 | MIT | Sí | Ídem |
| Silero VAD | MIT | Sí | Incluido en faster-whisper |
| pyannote.audio (código) | MIT | Sí | — |
| Modelo de diarización de pyannote | Condiciones propias en Hugging Face (modelo *gated*) | **A verificar** | Revisar las condiciones del modelo y la versión exacta elegidos antes de comercializar. Si no son compatibles, buscar un modelo alternativo o un acuerdo |
| WhisperX (opcional) | BSD-2 | Sí | Los modelos de alineación wav2vec2 tienen licencias propias por idioma: verificar cada uno |
| Argos Translate (librería) | MIT / CC0 | Sí | — |
| Paquetes Argos / OPUS-MT | En general CC-BY 4.0 | Sí | **Atribución** visible (pantalla "Acerca de" + documentación); verificar cada paquete instalado |
| MADLAD-400 | Apache 2.0 | Sí | Incluir el aviso de licencia; el model card lo presenta como modelo de investigación, así que hay que validar la calidad antes de producción |
| TranslateGemma | Términos de uso de Gemma | Condicional | Incorporar las restricciones de uso de Gemma en los términos del servicio; entregar copia de los términos a quien reciba el modelo; ofrecerlo como servicio cuenta como distribución |
| M2M-100 | MIT | Sí | — |
| NLLB-200 | CC-BY-NC 4.0 | **No** | Solo con `ALLOW_NONCOMMERCIAL_MODELS=true` |
| FFmpeg | LGPL o GPL según el build | Sí | Usar un build **LGPL** en imágenes o binarios que se distribuyan, o cumplir las obligaciones GPL (código fuente disponible) |
| React, FastAPI, Expo y otras dependencias de código | Mayormente MIT / BSD / Apache | Sí | Generar el inventario automático (SBOM) en CI |

### 10.3 Checklist previo a un lanzamiento comercial [L4]
1. **Revisión legal** de esta tabla con las versiones y revisiones exactas fijadas en `registry.yaml` y `compat-matrix.md` (no soy abogado: esta tabla es un punto de partida, no un dictamen).
2. Arrancar con `ALLOW_NONCOMMERCIAL_MODELS=false` y verificar que `system/status.licenses` no liste ningún modelo `commercial_use: false`.
3. SBOM de dependencias (por ejemplo, `pip-licenses`, `license-checker` para npm) sin licencias incompatibles (AGPL, NC, etc.).
4. Pantalla "Acerca de / Licencias de terceros" en la web y la app con las atribuciones requeridas.
5. Si se usa TranslateGemma: restricciones de uso de Gemma incorporadas en los términos del servicio.
6. Revisión de privacidad de datos (las grabaciones de clientes pueden tener datos personales): retención, borrado y ubicación de los datos.

### 10.4 Control automático [L5]
- Test en CI: carga el registro y falla si un backend por defecto apunta a un modelo `commercial_use: false`, o si falta la licencia de algún modelo.
- `python -m app.cli licenses report` genera el inventario vigente (modelos + dependencias) en Markdown para la revisión legal.

---

## 11. Decisiones abiertas

1. Protocolo de subida: propio (como está especificado) o **tus**. Decidir antes del hito 1B.
2. Activar la alineación forzada (WhisperX) según los resultados de DER y WER del hito 1C.
3. Traductor de calidad en GPU: **MADLAD-400** (licencia más simple) o **TranslateGemma** (posiblemente mejor calidad, licencia con obligaciones). Decidir con el chrF de los benchmarks del hito 1C y la revisión legal.
4. Acceso remoto en la Etapa 2: VPN o HTTPS público.
5. `KEEP_PLAYBACK_AUDIO` por defecto (`false` en v2).
6. Estrategia de subida de fondo en el móvil (resultado del spike de la Etapa 3).
7. `REUSE_ACROSS_ENGINE_VERSIONS` por defecto (`true` en v3): ¿una actualización de faster-whisper debe invalidar los resultados viejos?
8. Implementar en la v3 o más adelante el hash del PCM decodificado (§3.6.6) para reconocer el mismo audio en otro contenedor.

---

## Apéndice A — Trazabilidad de hallazgos

| Hallazgo | Dónde se resuelve en v2 |
|---|---|
| C1 OOM | §3.2-2 (`ASR_MODE`), §3.4 (escalera en un nuevo hijo) |
| C2 Worker en hilo | §2 (decisiones), §3.4 |
| C3 Claim y lease | §3.4, §5 (`worker_id`, `lease_expires_at`, `attempts`) |
| C4 Subida directa | §3.1, §4.2 |
| C5 Móvil de fondo | §9 (Etapa 3) |
| C6 FFmpeg seguro | §3.1, §3.2-1 |
| C7 Calidad en benchmarks | §8 Nivel 2 |
| A1 WhisperX | §2, §3.2-3 (adaptador opcional) |
| A2 Hablante por palabra | §3.2-3, §4.4 (`words`) |
| A3 Capacidades / offline | §3.3, §4.3 |
| A4 Traducción | §3.2-4, §10 |
| A5 Subtítulos | §3.2-5 |
| A6 Estado / etapa | §5 `jobs` |
| A7 Protocolo de chunks | §4.2, §5 `upload_sessions`, `idempotency_keys` |
| A8 Descargas web | §4.2, §6 |
| A9 Claves | §4.1 |
| A10 Duración | §3.2-1 |
| A11 Alucinaciones | §3.2-2 |
| A12 Idioma | §3.2-2 |
| A13 Modelos en memoria | §3.3 |
| A14 VRAM | §8 |
| M1–M19 | §3.1, §3.5, §4.1–4.5, §5, §6, §1, §2 |
| B1–B9 | §11, §4.4, §3.2-5, §4.1, §2, §9, §10 |

---

## Apéndice B — Cambios de la v3 (detección y reutilización)

| ID | Cambio | Secciones |
|---|---|---|
| D1 | Identificación del archivo con tamaño, `quick_hash` (algoritmo normativo `a2t-qh-v1` con vectores de prueba) y SHA-256 completo calculado por el servidor en streaming | §3.6.1, §5 `jobs`, `upload_sessions` |
| D2 | Caché por capas (`asr`, `diarization`, `translation`) con claves determinísticas y tabla `job_layers` | §3.6.2, §5 |
| D3 | Flujo de lookup previo, deduplicación en el servidor, resolución por capas, duplicado en curso, opción `reuse` | §3.6.3, §4.2, §4.3 |
| D4 | Copia propia de `result.json`, metadatos de reutilización y ahorro estimado | §3.6.4, §4.4 |
| D5 | Hash en el cliente opcional y en dos fases; Web Worker en la web; código nativo en el móvil | §3.6.5, §6, §9 |
| D6 | Límites (recompresiones) y extensiones futuras (hash del PCM, huella acústica) | §3.6.6, §11 |
| D7 | Alcance de la búsqueda según `SCOPE_JOBS_BY_KEY` | §3.6.7 |
| D8 | Pruebas de deduplicación | §8 |

Nuevas variables de configuración: `DEDUP_ENABLED=true`, `DEDUP_CLIENT_MIN_BYTES=26214400`, `REUSE_ACROSS_ENGINE_VERSIONS=true`, `REUSE_STRICT_COMPUTE=false`, `ASR_PARAMS_VERSION=1`.

---

## Apéndice C — Cambios de la v3 (comercialización futura)

| ID | Cambio | Secciones |
|---|---|---|
| L1 | La comercialización futura pasa a ser un requisito de diseño; por defecto, solo componentes aptos para uso comercial | §1, §10.1 |
| L2 | NLLB deja de ser el traductor de calidad: se reemplaza por MADLAD-400 (preferido) o TranslateGemma; M2M-100 como respaldo; NLLB solo para uso personal | §3.2-4 |
| L3 | Registro de modelos con licencia y bloqueo de carga de modelos no comerciales | §3.3 |
| L4 | Inventario de licencias ampliado con columna de uso comercial y checklist previo al lanzamiento | §10.2, §10.3 |
| L5 | Controles automáticos en CI y reporte de licencias por CLI | §10.4 |

Nueva variable de configuración: `ALLOW_NONCOMMERCIAL_MODELS=false`. Nuevos valores de `TRANSLATOR_BACKEND`: `madlad`, `translategemma`, `m2m100`.
