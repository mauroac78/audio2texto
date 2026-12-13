export const APP_NAME = "Audio2text";
export const APP_VERSION = __APP_VERSION__;

export interface ThirdPartyComponent {
  name: string;
  purpose: string;
  license: string;
  url: string;
  note?: string;
}

/**
 * Software the app runs on. Keep in sync with THIRD_PARTY_NOTICES.md at the repo root
 * (licenses verified against the installed packages on 2026-12-10).
 */
export const THIRD_PARTY_SOFTWARE: ThirdPartyComponent[] = [
  {
    name: "FFmpeg",
    purpose: "Extracción de audio y capturas de video",
    license: "GPL v3 (compilación instalada)",
    url: "https://ffmpeg.org/legal.html",
    note: "Se ejecuta como programa independiente y no se distribuye con Audio2text.",
  },
  { name: "faster-whisper", purpose: "Transcripción", license: "MIT", url: "https://github.com/SYSTRAN/faster-whisper" },
  { name: "CTranslate2", purpose: "Motor de inferencia de Whisper y de traducción", license: "MIT", url: "https://github.com/OpenNMT/CTranslate2" },
  { name: "pyannote.audio", purpose: "Identificación de hablantes", license: "MIT", url: "https://github.com/pyannote/pyannote-audio" },
  { name: "PyTorch / torchaudio", purpose: "Cálculo de los modelos de hablantes", license: "BSD-3-Clause", url: "https://github.com/pytorch/pytorch/blob/main/LICENSE" },
  { name: "SpeechBrain", purpose: "Dependencia de pyannote", license: "Apache-2.0", url: "https://github.com/speechbrain/speechbrain" },
  { name: "ONNX Runtime", purpose: "Detección de voz", license: "MIT", url: "https://github.com/microsoft/onnxruntime" },
  { name: "Argos Translate", purpose: "Traducción", license: "MIT", url: "https://github.com/argosopentech/argos-translate" },
  { name: "SentencePiece", purpose: "Tokenización para traducción", license: "Apache-2.0", url: "https://github.com/google/sentencepiece" },
  { name: "Hugging Face Hub", purpose: "Descarga de modelos", license: "Apache-2.0", url: "https://github.com/huggingface/huggingface_hub" },
  { name: "PyAV", purpose: "Lectura de audio y video", license: "BSD-3-Clause (incluye bibliotecas de FFmpeg bajo LGPL)", url: "https://github.com/PyAV-Org/PyAV" },
  { name: "NumPy", purpose: "Cálculo numérico", license: "BSD-3-Clause", url: "https://numpy.org/doc/stable/license.html" },
  { name: "FastAPI / Pydantic / SQLAlchemy / Alembic", purpose: "Servidor y base de datos", license: "MIT", url: "https://github.com/fastapi/fastapi" },
  { name: "Uvicorn / HTTPX", purpose: "Servidor web y cliente HTTP", license: "BSD-3-Clause", url: "https://github.com/encode/uvicorn" },
  { name: "React / TanStack Virtual / Tailwind CSS", purpose: "Interfaz web", license: "MIT", url: "https://github.com/facebook/react" },
];

export function commercialUseLabel(value: string): string {
  if (value === "true") return "Permitido";
  if (value === "false") return "No permitido";
  return "Con condiciones";
}

export const CATEGORY_LABEL: Record<string, string> = {
  asr: "Transcripción",
  diarization: "Identificación de hablantes",
  translation: "Traducción",
  alignment: "Alineación",
};
