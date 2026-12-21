import { ApiClientError } from "../api/client";

export interface FriendlyError {
  /** Spanish sentence with what happened and what to do. */
  message: string;
  /** Raw code and server text, for a collapsible "Detalle técnico". */
  detail: string | null;
}

const ADMIN = "avisale a quien administra Audio2text";

// Codes the backend sends (backend/app), in the user's language with a next step.
const MESSAGES: Record<string, string> = {
  UNAUTHORIZED: "Tu sesión ya no es válida. Cerrá sesión y volvé a ingresar con tu clave.",
  RATE_LIMITED: "Demasiadas acciones seguidas. Esperá unos segundos y probá de nuevo.",
  NOT_FOUND: "Esa transcripción ya no existe. Actualizá la lista.",
  JOB_ACTIVE: "La transcripción todavía se está procesando. Esperá a que termine o cancelala primero.",
  JOB_NOT_READY: "La transcripción todavía no terminó.",
  JOB_NOT_TRANSLATABLE: "Solo se puede traducir una transcripción terminada. Si ya se está traduciendo, esperá a que termine.",
  RESULT_CONFLICT: "Esta transcripción cambió en otra ventana. Recargá la página para ver la versión actual.",
  JOB_NOT_RETRYABLE: "Esta transcripción no se puede reintentar.",
  JOB_NOT_CANCELLABLE: "Esta transcripción ya terminó; no hay nada que cancelar.",
  JOB_NOT_PAUSABLE: "Esta transcripción ya terminó o se está cancelando; no se puede pausar ni reanudar.",
  FORBIDDEN: "Eso lo puede hacer solo un administrador.",
  KEY_REVOKED: "Esa clave ya está anulada. Creá una nueva para esa persona.",
  LAST_ADMIN: "Es el último administrador. Hacé administrador a otra persona antes de cambiar esta clave.",
  CONFLICT: "Alguien cambió esta transcripción al mismo tiempo. Actualizá y probá de nuevo.",
  INVALID_MEDIA: "El archivo no tiene audio legible. Probá con otra pista de audio en Opciones avanzadas o con otro archivo.",
  UNSUPPORTED_CONTAINER: "Ese formato de archivo no se puede leer. Convertilo a MP3, WAV o MP4 y volvé a subirlo.",
  UNSUPPORTED_EXTENSION: "Ese tipo de archivo no se puede transcribir. Subí un audio o un video.",
  MEDIA_TOO_LONG: "La grabación supera la duración máxima que acepta este servidor.",
  MEDIA_REQUIRED: "Elegí un archivo antes de transcribir.",
  FILE_TOO_LARGE: "El archivo supera el tamaño máximo (5 GB).",
  PAYLOAD_TOO_LARGE: "El archivo es demasiado grande para subirlo de una vez. Probá de nuevo: se va a subir por partes.",
  USE_CHUNKED_UPLOAD: "El archivo es grande: se va a subir por partes. Probá de nuevo.",
  UPLOAD_EXPIRED: "La subida pendiente venció. Volvé a elegir el archivo para empezar de nuevo.",
  UPLOAD_BUSY: "Esa subida ya está en curso en otra pestaña.",
  UPLOAD_SIZE_MISMATCH: "El archivo cambió desde que empezó la subida. Volvé a elegirlo.",
  CHUNK_CHECKSUM_MISMATCH: "Una parte del archivo llegó dañada. Reanudá la subida para reenviarla.",
  OFFSET_MISMATCH: "La subida se desincronizó. Reanudala para seguir desde donde quedó.",
  INSUFFICIENT_STORAGE: `El servidor se quedó sin espacio en disco; ${ADMIN}.`,
  MODEL_NOT_ALLOWED: "Ese nivel de precisión no está habilitado en este servidor. Elegí otro.",
  MODEL_NOT_INSTALLED: `Ese nivel de precisión no está descargado en este servidor. Elegí otro o ${ADMIN}.`,
  NONCOMMERCIAL_MODEL_BLOCKED: "Ese modelo de hablantes tiene una licencia que este servidor no permite usar. Elegí el otro.",
  DIARIZATION_UNAVAILABLE: `La identificación de hablantes no está disponible en este servidor; ${ADMIN}.`,
  PLAYBACK_FAILED: "No se pudo preparar el audio para escuchar. El texto está completo.",
  DIARIZATION_FAILED: "No se pudieron separar las voces. El texto está completo, pero sin hablantes.",
  TRANSLATION_PAIR_UNSUPPORTED: "No hay traducción instalada entre esos dos idiomas.",
  TRANSLATION_NOT_AVAILABLE: "La traducción no está disponible en este servidor.",
  TRANSLATION_FAILED: "La traducción falló. El texto original está completo.",
  TRANSLATION_SKIPPED_SAME_LANGUAGE: "No se tradujo porque la grabación ya está en ese idioma.",
  POSSIBLE_HALLUCINATIONS: "Algunos fragmentos podrían no coincidir con el audio. Están marcados para revisar.",
  LOW_LANGUAGE_CONFIDENCE: "No quedó claro el idioma de la grabación. Si el texto no tiene sentido, reintentá eligiendo el idioma.",
  ALIGNMENT_UNAVAILABLE: "No hay tiempos por palabra: el resaltado sigue frases completas en lugar de palabras.",
  WORKER_INTERRUPTED: "El procesamiento se interrumpió (por ejemplo, porque se reinició el servidor). Reintentala.",
  RETRIED_AFTER_INTERRUPTION: "Se reintentó automáticamente después de una interrupción.",
  OOM_ERROR: "El equipo se quedó sin memoria. Reintentá con menos precisión o con un archivo más corto.",
  INTERNAL_ERROR: `Algo falló en el servidor. Reintentá; si se repite, ${ADMIN}.`,
  VALIDATION_ERROR: "Alguna opción no es válida. Revisá el formulario y probá de nuevo.",
  IDEMPOTENCY_CONFLICT: "Esa acción ya se estaba procesando. Actualizá para ver el resultado.",
  SUMMARY_NOT_CONFIGURED: `Los resúmenes no están configurados en este servidor; ${ADMIN}.`,
  SUMMARY_KEY_REJECTED: `El servicio que hace los resúmenes no aceptó la clave; ${ADMIN}.`,
  SUMMARY_NO_BALANCE: `La cuenta del servicio que hace los resúmenes se quedó sin saldo; ${ADMIN}.`,
  SUMMARY_PROVIDER_BUSY: "El servicio que hace los resúmenes está muy ocupado. Probá de nuevo en un rato.",
  SUMMARY_TIMEOUT: "El servicio que hace los resúmenes tardó demasiado en responder. Probá de nuevo.",
  SUMMARY_UNREACHABLE: "No se pudo conectar con el servicio que hace los resúmenes. Revisá que el servidor tenga internet y probá de nuevo.",
  SUMMARY_FAILED: "El servicio que hace los resúmenes no pudo hacerlo. Probá de nuevo.",
  SUMMARY_TOO_LONG: "Lo que pediste no entró en una sola respuesta. Pedí algo más corto, o una parte por vez.",
  SUMMARY_IN_PROGRESS: "Ya se está haciendo un resumen de esta transcripción. Esperá unos segundos y volvé a abrirlo.",
  SUMMARY_NO_TEXT: "Esta transcripción no tiene texto para resumir.",
  DEDUP_NOT_FOUND: "El resultado anterior ya no está disponible; se va a procesar de nuevo.",
};

/** Spanish text for a backend code, or null when the code is unknown. */
export function messageForCode(code: string | null | undefined): string | null {
  if (!code) return null;
  return MESSAGES[code] ?? null;
}

/** Turns an API code + message into a Spanish sentence; the raw text goes to `detail`. */
export function describeCodedMessage(code: string, message: string, fallback: string): FriendlyError {
  const known = messageForCode(code);
  return { message: known ?? fallback, detail: `${code}${message ? `: ${message}` : ""}` };
}

export function describeError(err: unknown, fallback: string): FriendlyError {
  if (err instanceof ApiClientError) {
    if (err.status >= 500 && !messageForCode(err.code)) {
      return { message: `Algo falló en el servidor. Reintentá; si se repite, ${ADMIN}.`, detail: `${err.code}: ${err.message}` };
    }
    return describeCodedMessage(err.code, err.message, fallback);
  }
  if (err instanceof TypeError) {
    return { message: "No se pudo conectar con el servidor de Audio2text. Revisá que esté en marcha y probá de nuevo.", detail: err.message };
  }
  return { message: fallback, detail: err instanceof Error ? err.message : null };
}
