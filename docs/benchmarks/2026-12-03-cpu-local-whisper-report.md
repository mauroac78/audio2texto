# Informe de Pruebas Locales en CPU — Audio2text (Hito 1A)

**Fecha:** 2026-12-03  
**Alcance evaluado:** Backend Core Local (API FastAPI `/api/v1` + cola SQLite WAL + worker supervisor con proceso hijo por trabajo + extracción segura `FFmpeg` + motor offline `faster-whisper`).

---

## 1. Resumen Ejecutivo

El **Hito 1A** de **Audio2text** quedó implementado y verificado en ejecución local sobre **CPU sin GPU**, operando **100 % offline** una vez descargados los modelos y bajo política por defecto apta para uso comercial (`ALLOW_NONCOMMERCIAL_MODELS=false`, modelos Whisper bajo licencia **MIT**).

Principales resultados observados:
- **Pipeline end-to-end funcional:** subida HTTP (`POST /api/v1/jobs`), verificación de espacio en disco, extracción normalizada a WAV 16 kHz mono con `FFmpeg`, detección automática de idioma, transcripción con timestamps por palabra, persistencia atómica de `result.json` y exportación a `.txt`, `.srt`, `.vtt` y `.json`.
- **Detección de idioma automática precisa:** `es` (probabilidad `0.9163` en clip corto y `0.9985` en narración larga) y `en` (`0.9967`).
- **Velocidad en CPU (`int8`):** con `whisper-small` se obtuvo un **RTF de `0.2933`** (~3,4x más rápido que el tiempo real del audio) sobre una narración técnica de 73,313 s; con `whisper-tiny` se obtuvo **RTF `0.0880`** (~11,4x tiempo real).
- **Calidad en español:** `whisper-small` superó ampliamente a `tiny` en términos técnicos, acentuación y estructura de oraciones, sin emitir advertencias ni alucinaciones (`warnings: []`).
- **Calidad y aislamiento verificados:** 34/34 pruebas automatizadas rápidas + 1/1 prueba real Nivel 1b en verde, confirmando además que el proceso principal de la API nunca importa librerías de ML (`torch`, `ctranslate2`, `faster_whisper`, `pyannote`, `whisperx`).

---

## 2. Entorno de Pruebas

| Componente | Especificación observada |
|---|---|
| **Procesador (CPU)** | `11th Gen Intel(R) Core(TM) i7-1165G7 @ 2.80GHz` (4 núcleos / 8 hilos) |
| **Memoria RAM** | `31.7 GB` |
| **Sistema Operativo** | `Microsoft Windows 11 Pro` |
| **Python / SQLite** | Python `3.11.5` / SQLite `3.45.3` (modo `WAL`) |
| **FFmpeg / ffprobe** | `8.1.2` |
| **Motor ASR** | `faster-whisper 1.2.1` + `ctranslate2 4.9.1` + `onnxruntime 1.32.0` |
| **Configuración de inferencia** | `DEVICE=cpu`, `COMPUTE_TYPE=int8`, `ASR_MODE=sequential`, `HF_HUB_OFFLINE=1` |
| **Modelos descargados (MIT)** | `whisper-tiny` (`model.bin` 75,5 MB) y `whisper-small` (`model.bin` 483,5 MB) |

> **Nota sobre los audios de prueba:** los clips se sintetizaron localmente con voces nativas de Windows (`Microsoft Helena Desktop` `es-ES` y `Microsoft Zira Desktop` `en-US`) para garantizar pruebas reproducibles sin datos sensibles. Al ser voces TTS, ciertos anglicismos o siglas técnicas (por ejemplo `"ffmpeg"`) presentan dicción sintética más exigente que el habla humana natural.

---

## 3. Prueba 1 — Detección de Idioma y Pipeline E2E (`whisper-tiny`, clips cortos)

Se enviaron dos clips con `language=null` (autodetección) a través de `POST /api/v1/jobs` con worker embebido y proceso hijo aislado (`spawn`):

| Muestra | Duración | Idioma detectado (prob.) | Palabras | Carga modelo | Extracción FFmpeg | Transcripción ASR | **RTF** |
|---|---|---|---|---|---|---|---|
| `sample_es.wav` | 12,059 s | **`es`** (`0.9163`) | 27 | 0,288 s | 0,675 s | 2,987 s | **0,3037** |
| `sample_en.wav` | 11,607 s | **`en`** (`0,9967`) | 26 | 0,261 s | 0,149 s | 1,348 s | **0,1290** |

**Transcripciones obtenidas:**
- **`sample_es.wav`:** `"Hola, esta es una prueba real de transcripción automática en España, usando audiodostext en procesador local. El sistema debe detectar el idioma correctamente y generar subtítulos precisos."`
- **`sample_en.wav`:** `"Hello, this is a real automatic speech recognition test in English running locally on CPU. The pipeline should detect English and produce accurate timestamps and subtitles."` *(100 % literal)*.

---

## 4. Prueba 2 — Comparativa en Audio Largo en Español (`whisper-small` vs `whisper-tiny`)

Se generó una narración técnica de **73,313 segundos** (3.233.146 bytes, 179 palabras de referencia en 5 párrafos con pausas de 900 ms) para evaluar autodetección, precisión en español técnico, VAD en pausas, segmentación de subtítulos `.srt` y factor de velocidad (**RTF**).

### Métricas de rendimiento y detección

| Métrica | `whisper-small` (`int8`) | `whisper-tiny` (`int8`) |
|---|---|---|
| Duración del audio | 73,313 s | 73,313 s |
| Idioma detectado (prob.) | **`es`** (`0,9985`) | **`es`** (`0,9642`) |
| Carga de modelo (en frío) | 1,004 s | 0,259 s |
| Extracción FFmpeg (16 kHz mono) | 0,694 s | 0,792 s |
| Tiempo de transcripción ASR | **20,811 s** | **5,660 s** |
| **RTF** (`proceso / duración`) | **0,2933** (~3,4x tiempo real) | **0,0880** (~11,4x tiempo real) |
| Proyección lineal estimada para 1 h de audio* | ~17,6 min | ~5,3 min |
| Palabras / Bloques `.srt` generados | 181 palabras / 18 cues | 184 palabras / 18 cues |
| Warnings reportados | `[]` | `[]` |

*\*Proyección lineal simple (`3600 s × RTF`); la medición real en grabaciones de 1 a 2+ horas con memoria y fragmentación se ejecutará en los benchmarks del Hito 1C.*

### Comparación cualitativa de precisión

| Texto de referencia | `whisper-small` | `whisper-tiny` |
|---|---|---|
| `proyecto Audio2text` | `proyecto Audio 2 Text` | `proyecto audio dos texto` |
| `bloques reanudables` | **`bloques reanudables`** | `bloques realudables` |
| `proceso trabajador aislado` | **`proceso trabajador aislado`** | `proceso trabajadora es lado` |
| `el audio a dieciséis kilohercios` | **`el audio a 16 kHz`** | `la audio a 16 kilóe ercios` |
| `utilizando ffmpeg de forma segura` | `utilizando fmpc de forma segura` *(sigla TTS)* | `utilizando un pec de forma segura` |
| `En audios de varias horas` | `En aadios de varias horas` *(dicción TTS)* | `En adiós de varias horas` |

### Transcripción completa obtenida con `whisper-small`

> Bienvenidos a la reunión técnica de revisión del proyecto Audio 2 Text. Hoy vamos a repasar cómo funciona el flujo completo de procesamiento para grabaciones largas de audio y vídeo. En primer lugar, el sistema recibe el archivo mediante carga directa en streaming o por bloques reanudables cuando supera los 200 megabytes. Antes de encolar el trabajo, verifica el espacio libre en disco y calcula la huella digital para evitar reprocesar archivos idénticos. A continuación, el proceso trabajador aislado extrae el audio a 16 kHz en formato mono utilizando fmpc de forma segura, descartando listas de reproducción externas o contenedores no permitidos. Luego entra en acción el motor de transcripción con detección de actividad de voz. En aadios de varias horas, desactiva la condición sobre el texto previo para impedir bucles de repetición en los silencios prolongados. Finalmente, se generan las marcas de tiempo por palabra y se exportan los resultados en texto plano, subtítulos estándar y formato estructurado. De este modo, las pruebas locales en procesador central nos permiten validar toda la arquitectura antes de pasar a la aceleración gráfica.

### Muestra de subtítulos `.srt` generados por `whisper-small` (primeros 5 bloques)

```srt
1
00:00:00,000 --> 00:00:03,620
Bienvenidos a la reunión técnica de
revisión del proyecto Audio 2 Text.

2
00:00:04,660 --> 00:00:08,900
Hoy vamos a repasar cómo funciona el flujo
completo de procesamiento para grabaciones

3
00:00:08,900 --> 00:00:10,160
largas de audio y vídeo.

4
00:00:11,940 --> 00:00:15,840
En primer lugar, el sistema recibe el
archivo mediante carga directa en

5
00:00:15,840 --> 00:00:19,420
streaming o por bloques reanudables cuando
supera los 200 megabytes.
```

*(Segmentación automática a 42 caracteres por línea y máximo 2 líneas por bloque usando timestamps por palabra).*

---

## 5. Hallazgos de Entorno Corporativo Resueltos

Durante la descarga inicial de modelos desde Hugging Face detrás del proxy HTTP corporativo se detectaron y resolvieron dos incidencias en `backend/scripts/download_models.py` (sin desactivar la verificación TLS):
1. **Certificados TLS internos:** `requests` utilizaba el bundle de `certifi` en lugar del almacén del sistema operativo. Se integró `truststore.inject_into_ssl()` (incluido en `worker-cpu` y `worker-gpu` en `pyproject.toml`).
2. **Archivos pequeños descargados en 0 bytes:** el proxy reescribía `Content-Length: 0` en respuestas `HEAD 200` tras redirecciones relativas (`/api/resolve-cache/...`), haciendo que `huggingface_hub` omitiera la descarga de `config.json`, `tokenizer.json` y `vocabulary.txt`. Se agregó `_patch_proxy_head_content_length()` para recuperar el tamaño real vía `GET` en streaming antes de descargar.

---

## 6. Verificación Automatizada Vigente

Ejecución posterior al último cambio de código:
- **Suite Nivel 1 rápida (`pytest -m "not slow"`):** **34/34 passed** en 4,56 s (configuración/errores, SQLite WAL + Alembic, seguridad `X-API-Key` + CLI, registro de licencias, hashes `a2t-qh-v1`, `FFmpegMediaProcessor` real incluyendo rechazo de playlists HLS disfrazadas de `.mp4`, exportadores TXT/SRT/VTT/JSON, contrato ASR, cola atómica + reaper + `worker.lock`, proceso hijo `spawn`, y API E2E con `Idempotency-Key`).
- **Suite Nivel 1b smoke real (`pytest -m slow`):** **1/1 passed** en 6,57 s (`faster-whisper` `tiny` offline sobre `sample_es.wav` y `sample_en.wav`, validando además el aislamiento total del proceso API respecto a módulos de ML).

---

## 7. Próximos Pasos Planificados

1. **Hito 1B:** Subida por chunks reanudable (`POST/PATCH/complete /uploads`), deduplicación por capas (`a2t-qh-v1` + `job_layers`), cancelación en curso, retry, políticas de retención e interfaz web en React + TypeScript *(nota de entorno: actualizar Node.js local de `v14.17.6` a Node 20+ LTS para compilar el frontend)*.
2. **Hito 1C:** Diarización (`pyannote.audio`), traducción por bloques (`Argos` / `MADLAD-400` / `TranslateGemma`) y batería completa de benchmarks (`WER`, `DER`, `chrF`, `RTF`, RAM/VRAM) en **PC CPU → PC GPU NVIDIA → Google Colab / Docker GPU**.
