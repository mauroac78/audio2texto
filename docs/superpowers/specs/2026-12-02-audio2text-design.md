# Especificación de Diseño — Audio2text

**Fecha:** 2026-12-02  
**Estado:** Borrador para revisión del usuario  
**Arquitectura elegida:** Alternativa A — Monolito Modular en Python con motor unificado (`faster-whisper` / `WhisperX`), API REST versionada y evolución por 3 etapas.

---

## 1. Objetivo y Alcance por Etapas

Construir una plataforma propia (privada, costo $0 por minuto de audio en hardware propio) capaz de recibir **audios y videos locales de minutos hasta varias horas**, detectar automáticamente el idioma y devolver salidas configurables por trabajo:

1. **Idioma detectado + texto completo** (`.txt` / JSON)
2. **Marcas de tiempo por segmento** (`.srt` / `.vtt` / JSON)
3. **Identificación de hablantes / diarización** (opcional por trabajo)
4. **Traducción automática a un idioma destino** (opcional por trabajo)

El proyecto se divide en **3 subproyectos secuenciales** dentro de un mismo monorepo. Cada etapa tendrá su propio plan de implementación y ciclo de pruebas:

| Etapa | Subproyecto | Alcance |
|---|---|---|
| **Etapa 1** *(foco detallado de esta spec)* | **Core Local (Backend API + Pipeline + Web)** | API REST `/api/v1`, subida directa y por chunks reanudables, SQLite (WAL), worker asíncrono local, pipeline modular (FFmpeg + `faster-whisper`/`WhisperX` + diarización + traducción), interfaz web React/TS, tests automatizados y script de benchmarks para pruebas en PC CPU y PC GPU NVIDIA. |
| **Etapa 2** | **Docker, Servidor GPU y Google Colab** | Dockerfiles (perfiles `cpu` y `gpu`), `docker-compose.yml` con Redis + Worker separado + Caddy (HTTPS automático), volúmenes persistentes de modelos y datos, migración opcional a PostgreSQL y notebook para ejecutar la batería de benchmarks o API temporal en Google Colab GPU. |
| **Etapa 3** | **App Móvil (Android e iOS)** | Cliente multiplataforma en React Native (Expo + TypeScript) que consume `/api/v1`, soporta compartir archivos desde otras apps, subida por chunks en segundo plano, guardado seguro de `URL + X-API-Key`, historial y exportación. |

### Ruta de Hardware Validada
Todo el hardware objetivo es homogéneo (sin Apple Silicon / Metal):
1. PC local solo CPU (`DEVICE=cpu`, `COMPUTE_TYPE=int8`, modelos `tiny`/`base`/`small`)
2. PC local con GPU NVIDIA CUDA (`DEVICE=cuda`, `COMPUTE_TYPE=float16`, modelos `medium`/`large-v3`)
3. Google Colab con GPU NVIDIA T4/L4/A100
4. Servidor Linux con GPU NVIDIA y Docker (`NVIDIA Container Toolkit`)

---

## 2. Arquitectura del Sistema

```mermaid
flowchart TD
    Web["Web Local (React + TS - Etapa 1)"] -->|HTTPS / REST + X-API-Key| API["FastAPI (/api/v1)"]
    Mobile["App Movil (Expo Android/iOS - Etapa 3)"] -->|HTTPS / REST + X-API-Key| API

    API -->|"Metadata / Estado / Auth"| DB[("SQLite WAL (Etapa 1) / PostgreSQL (Etapa 2)")]
    API -->|"Streaming / Chunks"| Storage[("Storage Local / Volumen Docker")]
    API -->|"Encolar JobId"| Queue["Interfaz JobQueue (SQLite local -> Redis Etapa 2)"]

    Queue -->|"1 job pesado a la vez"| Worker["Worker de Procesamiento"]
    Worker -->|"Lee/Actualiza progreso"| DB
    Worker -->|"Lee media / Escribe result.json"| Storage

    subgraph Pipeline["Pipeline Modular (backend/pipeline/)"]
        P1["1. FFmpeg: validar + extraer WAV 16kHz mono"]
        P2["2. ASR (faster-whisper + VAD): idioma + texto + timestamps"]
        P3["3. Diarizacion opcional (WhisperX + pyannote)"]
        P4["4. Traduccion opcional por segmento (Argos / NLLB)"]
        P1 --> P2 --> P3 --> P4
    end

    Worker --> Pipeline
```

### Estructura de Monorepo

```text
Audio2text/
├── backend/
│   ├── app/
│   │   ├── api/            # Rutas FastAPI (/health, /auth, /uploads, /jobs)
│   │   ├── core/           # Config (.env), seguridad (X-API-Key), logging
│   │   ├── db/             # SQLAlchemy models, sesión SQLite WAL, migraciones Alembic
│   │   ├── queue/          # Interfaz JobQueue + implementación local SQLite (y Redis en Etapa 2)
│   │   ├── pipeline/       # Interfaces e implementaciones: media, asr, diarizer, translator, exporters
│   │   ├── services/       # Orquestación de uploads, jobs, limpieza de temporales
│   │   └── main.py         # Entrypoint FastAPI
│   ├── scripts/
│   │   └── benchmark.py    # Batería reproducible de pruebas y métricas (RTF, RAM/VRAM)
│   ├── tests/              # Pytest: unitarios + integración con FakeEngine
│   └── pyproject.toml
├── web/                    # Etapa 1: React + TypeScript + Vite + Tailwind
├── docker/                 # Etapa 2: Dockerfile.cpu, Dockerfile.gpu, docker-compose.yml, Caddyfile
├── notebooks/              # Etapa 2: benchmark_colab.ipynb
├── mobile/                 # Etapa 3: React Native (Expo + TypeScript)
└── docs/
    ├── superpowers/specs/  # Especificaciones de diseño
    ├── superpowers/plans/  # Planes de implementación por etapa
    └── benchmarks/         # Reportes comparativos CPU vs NVIDIA vs Colab
```

---

## 3. Pipeline de Procesamiento para Archivos Largos

### Límites y Formatos Soportados
- **Audio:** `.mp3`, `.wav`, `.m4a`, `.ogg`, `.opus`, `.flac`, `.aac`, `.wma`, `.webm`
- **Video:** `.mp4`, `.mkv`, `.mov`, `.avi`, `.webm`, `.m4v`
- **Tamaño máximo configurable:** `MAX_UPLOAD_SIZE_BYTES = 5368709120` (5 GB por defecto).
- **Tamaño de bloque (chunk):** `UPLOAD_CHUNK_SIZE_BYTES = 5242880` (5 MB por defecto).

### Etapas del Pipeline (interfaces desacopladas)
Cada componente expone una interfaz Python explícita (Protocol / ABC) para permitir pruebas sin GPU (`FakeEngine`) y futuros adaptadores (por ejemplo, una API externa de transcripción o traducción):

1. **Preprocesamiento (`MediaProcessor` — `ffprobe` + `FFmpeg`):**
   - Inspecciona el archivo con `ffprobe` para verificar integridad, presencia de pista de audio y duración exacta (`duration_seconds`).
   - Extrae y normaliza el audio a **WAV PCM 16 kHz mono** en un directorio temporal del job (`work/<job_id>/audio_16k.wav`).
   - Actualiza estado a `extracting_audio` (`progress_pct`: 0 → 10%).
2. **Detección de idioma + Transcripción (`TranscriptionEngine` — `faster-whisper`):**
   - Ejecuta `faster-whisper` con **VAD (`vad_filter=True`, Silero VAD)** para evitar alucinaciones en silencios largos y mantener el consumo de memoria acotado en archivos de varias horas.
   - Si el usuario deja `language=null`, detecta automáticamente el idioma y registra `detected_language` + `language_probability`. Si el usuario especifica un código ISO (ej. `"es"`), lo fuerza.
   - Genera segmentos con `start`, `end` y `text`, actualizando `progress_pct` incrementalmente a partir del timestamp procesado respecto a `duration_seconds` (10 → 75% si hay etapas opcionales, o 10 → 95% si no las hay).
   - **Persistencia inmediata:** al terminar el Paso 2 se guarda `result.json` en disco antes de ejecutar pasos opcionales, de modo que nunca se pierda la transcripción base.
3. **Diarización opcional (`DiarizationEngine` — `WhisperX` + `pyannote.audio`):**
   - Solo corre si `enable_diarization=true`.
   - Alinea timestamps y asigna etiquetas de hablante (`SPEAKER_00`, `SPEAKER_01`, ...) a cada segmento.
   - Requiere `HF_TOKEN` configurado en `.env` (validado en la creación del job para fallar rápido con `400`).
4. **Traducción opcional (`TranslationEngine`):**
   - Solo corre si `translate_to` contiene un código de idioma destino (ej. `"es"`, `"en"`, `"pt"`) distinto al `detected_language`.
   - Traduce **segmento por segmento** y guarda `translated_text` en cada segmento y en el texto completo, preservando timestamps y hablantes para poder exportar subtítulos `.srt`/`.vtt` traducidos.
   - Implementación por defecto en Etapa 1: **Argos Translate** (100% offline, liviano en CPU). En GPU/Etapa 2 se puede activar el adaptador **NLLB-200 (CTranslate2)** por configuración (`TRANSLATOR_BACKEND=argos|nllb`).
5. **Exportadores (`exporters.py`):**
   - Generación determinística y sin re-procesamiento desde `result.json` hacia:
     - `txt` (texto plano, con o sin prefijo `[SPEAKER_00]`)
     - `srt` (SubRip con timestamps `HH:MM:SS,mmm`, original o traducido, con o sin hablantes)
     - `vtt` (WebVTT con timestamps `HH:MM:SS.mmm`)
     - `json` (estructura completa con metadatos, métricas y segmentos)

### Modos de Ejecución del Worker (Etapa 1 → Etapa 2)
- **Etapa 1 (desarrollo local simple):** por defecto `EMBEDDED_WORKER=true` levanta un hilo worker dedicado junto con FastAPI (1 solo comando para correr el backend) consumiendo de `LocalSQLiteQueue` con concurrencia 1. También se puede ejecutar como proceso separado (`EMBEDDED_WORKER=false` + `python -m app.worker`) gracias a SQLite WAL.
- **Etapa 2 (Docker / Servidor):** `EMBEDDED_WORKER=false` con contenedor `worker` independiente consumiendo de `RedisQueue`.

### Política de Almacenamiento y Retención
- `KEEP_ORIGINAL_MEDIA=false` (por defecto): al completarse un job, se elimina el archivo multimedia original y el WAV temporal de 16 kHz; se conservan `result.json` y el registro en base de datos.
- Si `KEEP_ORIGINAL_MEDIA=true`, se conserva el archivo original en `data/media/<job_id>/`.
- Las sesiones de subida por chunks incompletas con más de `UPLOAD_SESSION_TTL_HOURS=24` se purgan automáticamente.

---

## 4. Contrato de la API REST (`/api/v1`)

### Autenticación y Seguridad
- **Mecanismo único para Web y Móvil:** header HTTP `X-API-Key: <clave>`.
- En `api_keys` solo se almacena el hash `SHA-256` de cada clave (nunca texto plano). Al iniciar por primera vez sin claves, el backend genera una clave inicial desde `BOOTSTRAP_API_KEY` (en `.env`) o la imprime una sola vez en consola.
- La Web valida la clave ingresada llamando a `POST /api/v1/auth/verify` y la envía en `X-API-Key` en las solicitudes siguientes.
- Único endpoint sin autenticación obligatoria: `GET /api/v1/health` (devuelve únicamente `{"status": "ok"}`, sin exponer detalles internos). La telemetría de hardware/disco vive en `GET /api/v1/system/status` (autenticado).
- Validación estricta de extensión y tipo MIME, CORS restringido por configuración (`CORS_ORIGINS`), y en Etapa 2 terminación **HTTPS obligatoria** vía Caddy.

### Endpoints

| Método | Ruta | Descripción | Respuesta exitosa |
|---|---|---|---|
| `GET` | `/api/v1/health` | Healthcheck público mínimo (`{"status": "ok"}`). | `200 OK` |
| `GET` | `/api/v1/system/status` | Backend activo (`cpu`/`cuda`), GPU detectada, modelo por defecto y espacio libre en disco. | `200 OK` |
| `POST` | `/api/v1/auth/verify` | Verifica que el header `X-API-Key` sea válido (usado al iniciar sesión en Web y Móvil). | `200 OK` (`{"valid": true, "label": "..."}`) |
| `POST` | `/api/v1/jobs` | Subida directa en streaming (`multipart/form-data`: `file` + campos de opciones). | `202 Accepted` (`JobSummary`) |
| `POST` | `/api/v1/uploads` | Inicia una sesión de subida por chunks (`filename`, `total_size`, `options`). | `201 Created` (`upload_id`, `chunk_size`) |
| `GET` | `/api/v1/uploads/{upload_id}` | Consulta estado y `received_bytes` de una subida en curso (para reanudar tras corte). | `200 OK` (`received_bytes`, `total_size_bytes`) |
| `PATCH` | `/api/v1/uploads/{upload_id}` | Sube un bloque binario con header `X-Chunk-Offset` (idempotente sobre offset secuencial). | `200 OK` (`received_bytes`, `next_offset`) |
| `POST` | `/api/v1/uploads/{upload_id}/complete` | Verifica tamaño completo, cierra el archivo y encola el job. | `202 Accepted` (`JobSummary`) |
| `GET` | `/api/v1/jobs` | Historial paginado (`?limit=20&offset=0&status=&q=`). | `200 OK` (`items[]`, `total`) |
| `GET` | `/api/v1/jobs/{job_id}` | Detalle del job: estado, etapa, `progress_pct`, idioma detectado, advertencias y `metrics`. | `200 OK` (`JobDetail`) |
| `GET` | `/api/v1/jobs/{job_id}/result` | Resultado completo en JSON (texto, traducción, segmentos, hablantes). | `200 OK` (`JobResult`) |
| `GET` | `/api/v1/jobs/{job_id}/export` | Descarga directa: `?format=txt\|srt\|vtt\|json&variant=original\|translated&include_speakers=true\|false`. | `200 OK` (`Content-Disposition: attachment`) |
| `POST` | `/api/v1/jobs/{job_id}/cancel` | Solicita cancelación de un job `queued` o en ejecución. | `200 OK` (`JobSummary`) |
| `DELETE` | `/api/v1/jobs/{job_id}` | Elimina el job del historial y borra sus archivos asociados en disco. | `204 No Content` |

### Opciones de Creación de Job (`options`)
```json
{
  "language": null,
  "default_export_format": "txt",
  "enable_diarization": false,
  "translate_to": null,
  "model_size": null
}
```
- `language`: `null` (autodetección) o código ISO-639-1 (ej. `"es"`, `"en"`).
- `default_export_format`: formato preferido de salida (`"txt"`, `"srt"`, `"vtt"` o `"json"`). Los timestamps siempre se capturan en `result.json` sin costo adicional, por lo que podés exportar a cualquier otro formato después sin re-procesar el audio.
- `enable_diarization`: booleano (por defecto `false`).
- `translate_to`: `null` o código ISO-639-1 destino (ej. `"es"`).
- `model_size`: `null` (usa `DEFAULT_WHISPER_MODEL` del servidor) o tamaño permitido (`tiny`, `base`, `small`, `medium`, `large-v3`, `large-v3-turbo`).

### Esquema de Resultado (`GET /api/v1/jobs/{job_id}/result`)
```json
{
  "job_id": "uuid",
  "detected_language": "en",
  "language_probability": 0.98,
  "duration_seconds": 3612.4,
  "translated_to": "es",
  "full_text": "...",
  "translated_full_text": "...",
  "warnings": [],
  "segments": [
    {
      "id": 0,
      "start": 0.42,
      "end": 4.85,
      "speaker": "SPEAKER_00",
      "text": "Hello everyone...",
      "translated_text": "Hola a todos..."
    }
  ]
}
```

### Formato Estándar de Error
```json
{
  "error": {
    "code": "INVALID_MEDIA",
    "message": "El archivo no contiene una pista de audio válida.",
    "details": {}
  }
}
```

---

## 5. Modelo de Datos (SQLite WAL → PostgreSQL)

Se utiliza **SQLAlchemy 2.x + Alembic** para mantener compatibilidad limpia con PostgreSQL en Etapa 2. En SQLite (Etapa 1) se activan obligatoriamente los pragmas al abrir conexión:
- `PRAGMA journal_mode=WAL;` (permite lecturas concurrentes de la API mientras el Worker actualiza progreso)
- `PRAGMA busy_timeout=5000;`
- `PRAGMA foreign_keys=ON;`

### Tablas
1. **`jobs`**
   - `id` (TEXT PK, UUID)
   - `status` (TEXT: `queued`, `extracting_audio`, `transcribing`, `diarizing`, `translating`, `completed`, `failed`, `cancelled`)
   - `progress_pct` (INTEGER, 0–100)
   - `cancel_requested` (BOOLEAN, default `false`)
   - `original_filename` (TEXT)
   - `media_type` (TEXT: `audio` | `video`)
   - `file_size_bytes` (INTEGER)
   - `duration_seconds` (REAL, nullable)
   - `options_json` (TEXT)
   - `detected_language` (TEXT, nullable)
   - `language_probability` (REAL, nullable)
   - `engine_used` (TEXT, nullable)
   - `device_used` (TEXT, nullable)
   - `metrics_json` (TEXT, nullable — tiempos en segundos por etapa y `rtf`)
   - `warnings_json` (TEXT, default `"[]"`)
   - `error_code` (TEXT, nullable)
   - `error_message` (TEXT, nullable)
   - `input_path` (TEXT, nullable)
   - `result_path` (TEXT, nullable)
   - `created_at`, `started_at`, `completed_at` (TIMESTAMP UTC)

2. **`upload_sessions`**
   - `id` (TEXT PK, UUID)
   - `filename` (TEXT)
   - `total_size_bytes` (INTEGER)
   - `received_bytes` (INTEGER, default `0`)
   - `chunk_size_bytes` (INTEGER)
   - `options_json` (TEXT)
   - `temp_path` (TEXT)
   - `status` (TEXT: `uploading`, `completed`, `expired`, `aborted`)
   - `created_at`, `expires_at` (TIMESTAMP UTC)

3. **`api_keys`**
   - `id` (TEXT PK, UUID)
   - `label` (TEXT, ej. `"web-local"`, `"android-personal"`)
   - `key_hash` (TEXT UNIQUE, SHA-256)
   - `is_active` (BOOLEAN, default `true`)
   - `created_at`, `last_used_at` (TIMESTAMP UTC)

---

## 6. Interfaz Web (Etapa 1)

Aplicación SPA en **React + TypeScript + Vite** con 3 vistas principales enfocadas en productividad:

1. **Acceso:** pantalla simple para ingresar y validar la `X-API-Key` contra `/api/v1/auth/verify` (guardada en `localStorage` con botón de cerrar sesión).
2. **Nuevo trabajo (Subida y Opciones):**
   - Zona *drag-and-drop* para audio o video (usa subida por chunks automáticamente para archivos >20 MB con barra de progreso de subida y soporte de reanudación).
   - Selector de las 4 opciones: idioma (`Automático` o lista), checkboxes de *Timestamps* y *Diarización de hablantes*, y selector opcional de *Traducir a*.
3. **Historial y Visor de Resultados:**
   - Lista de jobs con estado en vivo (polling cada 2 s mientras haya jobs activos), barra de progreso por etapa, botón de cancelar y de eliminar.
   - Vista de detalle con pestañas (*Texto completo*, *Segmentos con timestamps/hablantes*, *Traducción*), botón de copiar al portapapeles, métricas de rendimiento del job y botones de descarga (`.txt`, `.srt`, `.vtt`, `.json`).

---

## 7. Manejo de Errores y Resiliencia

| Escenario | Comportamiento del Sistema |
|---|---|
| Archivo corrupto o video sin pista de audio | `ffprobe` falla en Paso 1 → job `failed` con `INVALID_MEDIA` o `NO_AUDIO_TRACK` antes de cargar modelos. |
| Diarización solicitada sin `HF_TOKEN` | La API rechaza al crear el job con `400 DIARIZATION_UNAVAILABLE` (fail fast). |
| Fallo en etapa opcional (diarización o traducción) | `result.json` del Paso 2 ya está guardado; el job finaliza `completed` con entrada en `warnings[]` (`DIARIZATION_FAILED` / `TRANSLATION_FAILED`) sin perder la transcripción. |
| CUDA Out-Of-Memory (GPU sin VRAM suficiente) | El worker libera caché CUDA (`torch.cuda.empty_cache()`), reduce `batch_size` a la mitad y reintenta 1 vez; si vuelve a fallar marca `failed` (`OOM_ERROR`). |
| Caída/reinicio del proceso con job activo | Al iniciar el worker, todos los jobs en estado activo (`extracting_audio`, `transcribing`, `diarizing`, `translating`) se marcan `failed` (`WORKER_INTERRUPTED`) y se limpian temporales. |
| Cancelación por el usuario | El worker comprueba `cancel_requested` antes de cada etapa y durante la iteración de segmentos; termina `FFmpeg` si está activo, limpia temporales y marca `cancelled`. |
| Subida por chunks abandonada | Limpieza periódica borra `upload_sessions` vencidas (`expires_at < now`) y sus archivos temporales en disco. |

---

## 8. Estrategia de Pruebas y Benchmarks

### Nivel 1 — Pruebas Automatizadas Rápidas (`pytest`, sin GPU)
- **Unitarias:** validación de formatos/tamaños, hashing y verificación de `X-API-Key`, generación exacta de `.txt`, `.srt` y `.vtt` (con y sin hablantes/traducción), transiciones de estado del job y políticas de retención.
- **Integración End-to-End:** FastAPI (`TestClient`) + SQLite temporal + `FFmpeg` real sobre un audio WAV sintético de 5 segundos + `FakeTranscriptionEngine` / `FakeDiarizer` / `FakeTranslator`. Cubre subida directa, subida por chunks con reanudación, fallo en etapa opcional con conservación de resultado, cancelación y borrado.

### Nivel 2 — Batería de Benchmarks Reales (`backend/scripts/benchmark.py`)
Script reproducible que ejecuta las mismas **4 muestras de prueba** y genera una tabla comparativa en `docs/benchmarks/` registrando **duración del audio, tiempo por etapa, tiempo total, RTF (`tiempo_total / duración_audio`), pico de RAM y pico de VRAM**:

1. **Muestra 1 (1–2 min, 1 hablante):** verificación funcional completa del pipeline.
2. **Muestra 2 (3–5 min, otro idioma):** verificación de detección automática de idioma + traducción.
3. **Muestra 3 (5–10 min, 2+ hablantes):** verificación de diarización (`SPEAKER_00`, `SPEAKER_01`).
4. **Muestra 4 (video largo de 1 a 2+ horas):** prueba de estrés de subida por chunks, extracción `FFmpeg`, estabilidad de memoria y calidad de VAD.

**Orden de ejecución planificado:**
1. **PC local solo CPU:** pruebas automatizadas + muestras 1–3 con modelos `base`/`small` (`int8`) + prueba de subida/extracción del video largo.
2. **PC local con GPU NVIDIA:** las 4 muestras completas con `medium` y `large-v3` (`float16`), incluyendo diarización y video largo.
3. **Google Colab GPU / Servidor Docker GPU:** repetir la batería completa para elegir la GPU óptima de producción.

---

## 9. Contratos de Transición hacia Etapa 2 y Etapa 3

### Etapa 2 — Docker, Servidor GPU y Colab
- **Perfiles Docker (`docker/docker-compose.yml`):**
  - `cpu`: Python 3.11 + FFmpeg + `faster-whisper` en CPU.
  - `gpu`: imagen base NVIDIA CUDA + cuDNN (`deploy.resources.reservations.devices` para GPU NVIDIA).
- **Servicios en servidor:** `caddy` (HTTPS + estáticos de `web/`) + `api` (FastAPI) + `worker` (procesamiento GPU) + `redis` (implementación `RedisQueue` de `JobQueue`) + `db` (PostgreSQL o volumen SQLite WAL si corre en un solo host).
- **Volúmenes persistentes:** `models_cache` (cache de HuggingFace / Whisper / Argos / NLLB fuera de la imagen) y `app_data` (resultados y base de datos).
- **Google Colab (`notebooks/benchmark_colab.ipynb`):** instala `backend/` en el runtime GPU de Colab para correr `benchmark.py` o levantar la API temporalmente detrás de un túnel seguro para pruebas tempranas desde el celular.

### Etapa 3 — App Móvil (Android e iOS)
- **Stack:** React Native + Expo + TypeScript (`mobile/`).
- **Integración directa con `/api/v1`:**
  - Almacenamiento seguro de `serverUrl` y `apiKey` (`expo-secure-store`).
  - Selector de archivos multimedia + recepción por *Share Sheet* (compartir notas de voz o videos desde WhatsApp/Galería).
  - Cliente de subida por chunks (`POST /api/v1/uploads` + `PATCH` + `complete`) con reanudación ante pérdida de conectividad móvil.
  - Polling de progreso, historial sincronizado y exportación/copiado de `.txt` y `.srt`.
