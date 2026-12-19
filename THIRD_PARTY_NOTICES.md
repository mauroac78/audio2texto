# Avisos de terceros — Audio2text

Audio2text usa los modelos y el software de terceros que se listan abajo. Cada componente conserva su propia licencia y sus avisos de autoría. Los modelos se usan sin modificaciones, tal como los publican sus autores.

Licencias verificadas contra los paquetes instalados el 2026-12-10. La lista que se ve en la app (Acerca de → Licencias) se arma con `backend/app/models/registry.yaml` y muestra solo los modelos activos en cada instalación.

## Modelos de IA

| Modelo | Uso | Autoría | Licencia | Fuente |
|---|---|---|---|---|
| Whisper tiny / base / small / medium / large-v3 | Transcripción | OpenAI Whisper; conversión a CTranslate2 de SYSTRAN | [MIT](https://opensource.org/license/mit) | [huggingface.co/Systran](https://huggingface.co/Systran) |
| Whisper large-v3-turbo | Transcripción | OpenAI Whisper large-v3-turbo; conversión a CTranslate2 de Mobius Labs | [MIT](https://opensource.org/license/mit) | [mobiuslabsgmbh/faster-whisper-large-v3-turbo](https://huggingface.co/mobiuslabsgmbh/faster-whisper-large-v3-turbo) |
| pyannote speaker-diarization-community-1 | Identificación de hablantes | pyannoteAI | [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/), acceso restringido en Hugging Face | [pyannote/speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) |
| pyannote speaker-diarization-3.1 | Identificación de hablantes | pyannote.audio | [MIT](https://opensource.org/license/mit), acceso restringido en Hugging Face | [pyannote/speaker-diarization-3.1](https://huggingface.co/pyannote/speaker-diarization-3.1) |
| Argos Translate (paquetes OPUS-MT) | Traducción | Argos Open Technologies; modelos OPUS-MT de la Universidad de Helsinki | MIT (código) / [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) (modelos) | [argosopentech/argos-translate](https://github.com/argosopentech/argos-translate) |

**Atribución CC-BY-4.0.** "speaker-diarization-community-1" de pyannoteAI, bajo licencia [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/), sin modificaciones. Los modelos OPUS-MT de los paquetes de Argos Translate se usan en los mismos términos.

**Modelos de acceso restringido.** Los modelos de pyannote exigen aceptar sus condiciones en Hugging Face con una cuenta propia antes de descargarlos.

**Modelos no comerciales.** El registro también incluye modelos que no permiten uso comercial, como NLLB-200 (CC-BY-NC-4.0), y otros con condiciones, como TranslateGemma (Gemma Terms of Use). La app los bloquea salvo que se active `ALLOW_NONCOMMERCIAL_MODELS`.

## Software

| Componente | Uso | Licencia |
|---|---|---|
| [FFmpeg](https://ffmpeg.org/legal.html) | Extracción de audio y capturas de video | GPL v3 (la compilación instalada usa `--enable-gpl --enable-version3`) |
| [faster-whisper](https://github.com/SYSTRAN/faster-whisper) | Transcripción | MIT |
| [CTranslate2](https://github.com/OpenNMT/CTranslate2) | Motor de inferencia | MIT |
| [pyannote.audio](https://github.com/pyannote/pyannote-audio) | Identificación de hablantes | MIT |
| [PyTorch / torchaudio](https://github.com/pytorch/pytorch/blob/main/LICENSE) | Cálculo de los modelos de hablantes | BSD-3-Clause |
| [SpeechBrain](https://github.com/speechbrain/speechbrain) | Dependencia de pyannote | Apache-2.0 |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | Detección de voz | MIT |
| [Argos Translate](https://github.com/argosopentech/argos-translate) | Traducción | MIT |
| [SentencePiece](https://github.com/google/sentencepiece) | Tokenización | Apache-2.0 |
| [Hugging Face Hub](https://github.com/huggingface/huggingface_hub) | Descarga de modelos | Apache-2.0 |
| [PyAV](https://github.com/PyAV-Org/PyAV) | Lectura de audio y video | BSD-3-Clause; incluye bibliotecas de FFmpeg bajo LGPL |
| [NumPy](https://numpy.org/doc/stable/license.html) | Cálculo numérico | BSD-3-Clause |
| FastAPI, Pydantic, SQLAlchemy, Alembic | Servidor y base de datos | MIT |
| Uvicorn, HTTPX | Servidor web y cliente HTTP | BSD-3-Clause |
| React, TanStack Virtual, Tailwind CSS | Interfaz web | MIT |
| [Swagger UI](https://github.com/swagger-api/swagger-ui) | Página `/docs` de la API | Apache-2.0 |

## FFmpeg y la GPL

Audio2text ejecuta FFmpeg como un programa independiente y no lo incluye en este repositorio. Si alguna vez se distribuye Audio2text **junto con** un binario de FFmpeg, por ejemplo en un instalador, hay que cumplir la GPL de FFmpeg: incluir su aviso de licencia y ofrecer su código fuente. Otra opción es usar una compilación LGPL de FFmpeg, que no incluya `--enable-gpl`.

## Responsabilidad del usuario

- Las transcripciones, la identificación de hablantes y las traducciones las genera una IA y pueden tener errores.
- Quien procesa una grabación es responsable de tener derecho a hacerlo: el consentimiento de las personas grabadas cuando la ley lo exija y los derechos de autor del contenido.
- En Argentina, el tratamiento de datos personales se rige por la Ley 25.326 de Protección de Datos Personales.

Este documento es informativo y no constituye asesoramiento legal.
