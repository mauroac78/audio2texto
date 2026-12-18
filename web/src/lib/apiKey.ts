import { ApiClientError } from "../api/client";

export const API_KEY_STORAGE = "a2t_api_key";
export const API_KEY_PREFIX = "a2t_";

// Labels people paste along with the key: the CLI's output line, or the HTTP header name.
const PASTED_LABEL = /^\s*(?:API Key \(shown once\)|X-API-Key)\s*:\s*/i;
const WRAPPING_QUOTES = /^["'`]+|["'`]+$/g;

/** Cleans a pasted key: drops a leading CLI/header label, surrounding quotes and whitespace. */
export function normalizeApiKey(raw: string): string {
  return raw.replace(PASTED_LABEL, "").trim().replace(WRAPPING_QUOTES, "").trim();
}

/**
 * A remembered key lives in localStorage; otherwise it lasts only for this tab (sessionStorage).
 * The session copy wins so signing in without "remember" on a machine that remembered an older key uses the new one.
 */
export function readStoredApiKey(): string | null {
  try {
    return sessionStorage.getItem(API_KEY_STORAGE) ?? localStorage.getItem(API_KEY_STORAGE);
  } catch {
    return null;
  }
}

export function storeApiKey(key: string, remember: boolean): void {
  try {
    if (remember) {
      localStorage.setItem(API_KEY_STORAGE, key);
      sessionStorage.removeItem(API_KEY_STORAGE);
    } else {
      sessionStorage.setItem(API_KEY_STORAGE, key);
      localStorage.removeItem(API_KEY_STORAGE);
    }
  } catch {
    // Storage unavailable: the key stays in memory for this page only.
  }
}

/** Swaps the key in use for a new one, remembered or not like the one it replaces. */
export function replaceStoredApiKey(key: string): void {
  let remember = false;
  try {
    remember = sessionStorage.getItem(API_KEY_STORAGE) === null && localStorage.getItem(API_KEY_STORAGE) !== null;
  } catch {
    // Storage unavailable: storeApiKey ignores it too
  }
  storeApiKey(key, remember);
}

export function clearStoredApiKey(): void {
  try {
    localStorage.removeItem(API_KEY_STORAGE);
    sessionStorage.removeItem(API_KEY_STORAGE);
  } catch {
    // Ignore storage errors
  }
}

/** Spanish message, with a next step, for a failed sign-in. */
export function loginErrorMessage(err: unknown, key: string): string {
  if (!(err instanceof ApiClientError)) {
    return "No se pudo conectar con el servidor de Audio2text. Revisá que esté en marcha y probá de nuevo.";
  }
  if (err.status === 401) {
    return key.startsWith(API_KEY_PREFIX)
      ? "La clave no es válida o fue revocada. Revisá que la pegaste completa o pedí una nueva a quien administra Audio2text."
      : `La clave no es válida. Las claves empiezan con ${API_KEY_PREFIX}: revisá que la copiaste completa.`;
  }
  if (err.status === 429) {
    const wait = Number(err.details?.retry_after_seconds);
    return Number.isFinite(wait) && wait > 0
      ? `Demasiados intentos seguidos. Esperá ${Math.ceil(wait)} s y probá de nuevo.`
      : "Demasiados intentos seguidos. Esperá un momento y probá de nuevo.";
  }
  if (err.status >= 500) {
    return "El servidor tuvo un problema al verificar la clave. Probá de nuevo en unos minutos; si sigue, avisale a quien administra Audio2text.";
  }
  return `No se pudo verificar la clave (error ${err.status}). Probá de nuevo; si sigue, avisale a quien administra Audio2text.`;
}
