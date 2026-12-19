import { ApiClientError } from "../api/client";

/** Waits before each new try of something that failed: about half a minute in all. */
export const DEFAULT_CHUNK_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000];

export const UPLOADING_MESSAGE = "Subiendo bloques al servidor…";

/** The upload panel recognizes a pause by this message. */
export const pausedError = () => new Error("Upload paused");

/** A failure worth trying again: the network, the server busy or restarting, too many requests. */
export function isRetryableChunkError(err: unknown): boolean {
  if (!(err instanceof ApiClientError)) return true; // the connection itself dropped
  return err.status >= 500 || err.status === 429 || err.status === 408 || err.code === "UPLOAD_BUSY";
}

/** Waits, or fails at once if the upload is paused meanwhile. */
export function waitOrPause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(pausedError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(pausedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
