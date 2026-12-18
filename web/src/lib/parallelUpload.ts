/**
 * Upload over several WebSockets at once.
 *
 * Where each connection is slow (Modal: about 0.3 MB/s) several add up, but the browser sends every
 * ordinary request over a single one. Each WebSocket opens its own. The file goes in small blocks
 * that arrive in any order; the server says which byte ranges it is missing when a channel connects.
 */
import { ApiClientError, Audio2TextClient } from "../api/client";
import {
  DEFAULT_CHUNK_RETRY_DELAYS_MS,
  UPLOADING_MESSAGE,
  isRetryableChunkError,
  pausedError,
  waitOrPause,
} from "./uploadRetry";

export const BLOCK_BYTES = 256 * 1024;
/** Blocks on their way per channel: one travels while the next one waits its turn. */
const IN_FLIGHT = 2;
const CONNECT_TIMEOUT_MS = 10_000;
/** A channel with blocks on their way and no answer for this long is taken as dead. */
const SILENCE_TIMEOUT_MS = 45_000;

interface Block {
  start: number;
  end: number;
}

interface ServerMessage {
  state_id?: string;
  missing?: Array<[number, number]>;
  ack?: number;
  error?: { code: string; message: string; details?: Record<string, unknown> };
  status?: number;
}

export interface ParallelUploadParams {
  client: Audio2TextClient;
  file: File;
  uploadId: string;
  channels: number;
  signal?: AbortSignal;
  onProgress?: (pct: number) => void;
  onMessage?: (message: string) => void;
  retryDelaysMs?: number[];
  openSocket?: (url: string) => WebSocket;
}

export function splitIntoBlocks(missing: Array<[number, number]>, size = BLOCK_BYTES): Block[] {
  const blocks: Block[] = [];
  for (const [from, to] of missing) {
    for (let start = from; start < to; start += size) blocks.push({ start, end: Math.min(to, start + size) });
  }
  return blocks;
}

/** Offset (8 bytes, big-endian) followed by the data. */
export function frameBlock(start: number, data: ArrayBuffer): ArrayBuffer {
  const frame = new Uint8Array(8 + data.byteLength);
  const view = new DataView(frame.buffer);
  view.setUint32(0, Math.floor(start / 2 ** 32));
  view.setUint32(4, start >>> 0);
  frame.set(new Uint8Array(data), 8);
  return frame.buffer;
}

/**
 * Sends what the server is missing. "done" when it has everything; "unavailable" when the channels
 * cannot be used (a network that blocks them, for example) and the upload has to go on another way.
 */
export function uploadInParallel(params: ParallelUploadParams): Promise<"done" | "unavailable"> {
  const {
    client,
    file,
    uploadId,
    signal,
    onProgress,
    onMessage,
    retryDelaysMs = DEFAULT_CHUNK_RETRY_DELAYS_MS,
    openSocket = (url) => new WebSocket(url),
  } = params;
  const total = file.size;
  const channels = Math.max(1, Math.min(params.channels, Math.ceil(total / BLOCK_BYTES)));

  return new Promise((resolve, reject) => {
    // The plan belongs to what the server remembers (state_id): if it restarted, it is made again
    let stateId: string | null = null;
    let pending: Block[] = [];
    let left = total;
    let everConnected = false;
    let finished = false;
    let connected = 0;
    let usable = channels;
    let interrupted = false;
    const pumps = new Set<() => void>();
    const closers = new Set<() => void>();

    const finish = (end: () => void) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", onAbort);
      for (const close of [...closers]) close();
      end();
    };
    const onAbort = () => finish(() => reject(pausedError()));
    const pumpAll = () => pumps.forEach((pump) => pump());
    const reportProgress = () => onProgress?.(Math.round(((total - left) / Math.max(1, total)) * 100));

    const adoptPlan = (message: ServerMessage) => {
      if (message.state_id === stateId) return;
      stateId = message.state_id ?? null;
      pending = splitIntoBlocks(message.missing ?? []);
      left = pending.reduce((sum, b) => sum + b.end - b.start, 0);
      reportProgress();
      pumpAll();
    };

    /** One connection, until everything is sent (resolves) or it breaks (rejects). */
    const useSocket = (onWorking: () => void) =>
      new Promise<void>((ok, fail) => {
        const { url, hello } = client.uploadChannel(uploadId);
        const socket = openSocket(url);
        const inFlight = new Map<number, Block>();
        let plan: string | null = null;
        let settled = false;
        let timer = setTimeout(() => settle(new Error("Channel did not answer")), CONNECT_TIMEOUT_MS);

        const settle = (err?: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          pumps.delete(pump);
          closers.delete(settle);
          if (plan !== null) connected -= 1;
          socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
          try {
            socket.close();
          } catch {
            // it was already closed
          }
          if (!finished && plan === stateId && inFlight.size > 0) {
            pending.unshift(...inFlight.values()); // another channel sends them
            pumpAll();
          }
          if (err === undefined) ok();
          else fail(err);
        };
        const watchSilence = () => {
          clearTimeout(timer);
          if (inFlight.size > 0) {
            timer = setTimeout(() => settle(new Error("Channel went silent")), SILENCE_TIMEOUT_MS);
          }
        };
        const sendBlock = async (block: Block) => {
          let data: ArrayBuffer;
          try {
            data = await file.slice(block.start, block.end).arrayBuffer();
          } catch (err) {
            finish(() => reject(err)); // the file was moved or deleted: trying again cannot help
            return;
          }
          if (settled) return;
          try {
            socket.send(frameBlock(block.start, data));
          } catch (err) {
            settle(err);
          }
        };
        const pump = () => {
          while (!finished && !settled && plan === stateId && inFlight.size < IN_FLIGHT && pending.length > 0) {
            const block = pending.shift()!;
            inFlight.set(block.start, block);
            if (inFlight.size === 1) watchSilence();
            void sendBlock(block);
          }
        };

        closers.add(settle);
        socket.onopen = () => socket.send(hello);
        socket.onerror = () => settle(new Error("Channel failed"));
        socket.onclose = () => settle(new Error("Channel closed"));
        socket.onmessage = (event: MessageEvent) => {
          const message = JSON.parse(String(event.data)) as ServerMessage;
          if (message.error) {
            const { code, message: text, details } = message.error;
            settle(new ApiClientError(message.status ?? 500, code, text, details));
            return;
          }
          if (plan === null) {
            clearTimeout(timer);
            everConnected = true;
            connected += 1;
            plan = message.state_id ?? "";
            pumps.add(pump);
            if (interrupted) {
              interrupted = false;
              onMessage?.(UPLOADING_MESSAGE);
            }
            adoptPlan(message);
          } else {
            const block = inFlight.get(message.ack ?? -1);
            if (!block) return;
            inFlight.delete(block.start);
            watchSilence();
            onWorking();
            if (plan !== stateId) return settle(new Error("The server started over"));
            left -= block.end - block.start;
            reportProgress();
          }
          if (left === 0) finish(() => resolve("done"));
          else pump();
        };
      });

    const runChannel = async () => {
      let failures = 0;
      while (!finished) {
        try {
          await useSocket(() => (failures = 0));
        } catch (err) {
          if (finished) return;
          if (!isRetryableChunkError(err)) return finish(() => reject(err));
          // If no channel ever worked, do not insist: the network or the server does not allow them
          if (!everConnected || failures >= retryDelaysMs.length) break;
          if (connected === 0 && !interrupted) {
            interrupted = true;
            onMessage?.("Se cortó la conexión. Reintentando…");
          }
          failures += 1;
          try {
            await waitOrPause(retryDelaysMs[failures - 1], signal);
          } catch {
            return; // paused: onAbort already ended the upload
          }
        }
      }
      usable -= 1;
      if (usable === 0) finish(() => resolve("unavailable"));
    };

    if (signal?.aborted) return reject(pausedError());
    signal?.addEventListener("abort", onAbort, { once: true });
    for (let i = 0; i < channels; i += 1) void runChannel();
  });
}
