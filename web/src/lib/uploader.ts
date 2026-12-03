import {
  Audio2TextClient,
  DedupLookupResponse,
  JobOptionsPayload,
  JobSummary,
} from "../api/client";
import { computeQuickHashV1 } from "./quickHash";
import { computeFileSha256WithWorker } from "./sha256";

export const DEFAULT_DIRECT_THRESHOLD_BYTES = 20 * 1024 * 1024; // 20 MB (§6)
export const DEFAULT_DEDUP_MIN_BYTES = 25 * 1024 * 1024; // 25 MB (§3.6.5)
const PENDING_UPLOAD_STORAGE_KEY = "a2t_pending_upload_v1";

export interface PendingUploadRecord {
  upload_id: string;
  name: string;
  size: number;
  lastModified: number;
  options: JobOptionsPayload;
}

export function getPendingUpload(): PendingUploadRecord | null {
  try {
    const raw = localStorage.getItem(PENDING_UPLOAD_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PendingUploadRecord;
  } catch {
    return null;
  }
}

export function savePendingUpload(record: PendingUploadRecord): void {
  localStorage.setItem(PENDING_UPLOAD_STORAGE_KEY, JSON.stringify(record));
}

export function clearPendingUpload(): void {
  localStorage.removeItem(PENDING_UPLOAD_STORAGE_KEY);
}

export type UploadStage =
  | "hashing_quick"
  | "hashing_full"
  | "uploading"
  | "completing";

export interface SmartUploadParams {
  client: Audio2TextClient;
  file: File;
  options: JobOptionsPayload;
  resumePending?: PendingUploadRecord | null;
  signal?: AbortSignal;
  dedupSignal?: AbortSignal;
  directThresholdBytes?: number;
  dedupMinBytes?: number;
  onStageChange?: (stage: UploadStage, message: string) => void;
  onProgress?: (pct: number) => void;
  confirmDedupAction?: (dedup: DedupLookupResponse) => Promise<"reuse" | "force">;
}

export async function uploadFileSmart(params: SmartUploadParams): Promise<JobSummary> {
  const {
    client,
    file,
    options,
    resumePending = null,
    signal,
    dedupSignal,
    directThresholdBytes = DEFAULT_DIRECT_THRESHOLD_BYTES,
    dedupMinBytes = DEFAULT_DEDUP_MIN_BYTES,
    onStageChange,
    onProgress,
    confirmDedupAction,
  } = params;

  let effectiveOptions: JobOptionsPayload = { ...options };
  let quickHash: string | undefined;
  let fullSha256: string | undefined;

  if (!resumePending && effectiveOptions.reuse !== "force" && file.size >= dedupMinBytes) {
    try {
      onStageChange?.("hashing_quick", "Calculando huella rápida del archivo…");
      quickHash = await computeQuickHashV1(file);
      const candResp = await client.dedupLookup({
        size: file.size,
        quick_hash: quickHash,
        options: effectiveOptions,
      });

      if (candResp.match === "candidate") {
        onStageChange?.("hashing_full", "Verificando archivo existente (SHA-256)…");
        onProgress?.(0);
        try {
          fullSha256 = await computeFileSha256WithWorker(
            file,
            (pct) => onProgress?.(pct),
            dedupSignal
          );
          const confResp = await client.dedupLookup({
            size: file.size,
            quick_hash: quickHash,
            sha256: fullSha256,
            options: effectiveOptions,
          });
          if (confResp.match === "confirmed") {
            const action = confirmDedupAction ? await confirmDedupAction(confResp) : "reuse";
            if (action === "reuse") {
              const needsMedia =
                confResp.missing_layers?.includes("diarization") && !confResp.media_available;
              if (!needsMedia) {
                return await client.createJobFromExisting({
                  sha256: fullSha256,
                  filename: file.name,
                  options: effectiveOptions,
                });
              }
            } else {
              effectiveOptions = { ...effectiveOptions, reuse: "force" };
            }
          }
        } catch {
          // User skipped verification or hash failed -> fall back cleanly to normal upload
        }
      }
    } catch {
      // Lookup error -> fall back cleanly to normal upload
    }
  }

  // Resume existing chunked upload if requested
  if (resumePending) {
    const status = await client.getUploadStatus(resumePending.upload_id);
    if (status.status === "completed" && status.job_id) {
      clearPendingUpload();
      return await client.getJob(status.job_id);
    }
    return await runChunkedLoop({
      client,
      file,
      uploadId: resumePending.upload_id,
      chunkSize: status.chunk_size,
      startOffset: status.received_bytes,
      signal,
      onStageChange,
      onProgress,
    });
  }

  // Direct upload for smaller files
  if (file.size <= directThresholdBytes) {
    onStageChange?.("uploading", "Subiendo archivo…");
    onProgress?.(35);
    const job = await client.createDirectJob(file, file.name, effectiveOptions);
    onProgress?.(100);
    return job;
  }

  // Chunked upload for large files
  onStageChange?.("uploading", "Iniciando subida por bloques…");
  const initResp = await client.startUpload({
    filename: file.name,
    total_size: file.size,
    options: effectiveOptions,
    sha256: fullSha256,
    quick_hash: quickHash,
  });

  if ("dedup" in initResp) {
    const action = confirmDedupAction ? await confirmDedupAction(initResp.dedup) : "reuse";
    if (action === "reuse" && fullSha256) {
      return await client.createJobFromExisting({
        sha256: fullSha256,
        filename: file.name,
        options: effectiveOptions,
      });
    }
    effectiveOptions = { ...effectiveOptions, reuse: "force" };
    const forcedInit = await client.startUpload({
      filename: file.name,
      total_size: file.size,
      options: effectiveOptions,
    });
    if ("dedup" in forcedInit) {
      throw new Error("Unexpected dedup response when reuse=force");
    }
    savePendingUpload({
      upload_id: forcedInit.upload_id,
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
      options: effectiveOptions,
    });
    return await runChunkedLoop({
      client,
      file,
      uploadId: forcedInit.upload_id,
      chunkSize: forcedInit.chunk_size,
      startOffset: 0,
      signal,
      onStageChange,
      onProgress,
    });
  }

  savePendingUpload({
    upload_id: initResp.upload_id,
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
    options: effectiveOptions,
  });

  return await runChunkedLoop({
    client,
    file,
    uploadId: initResp.upload_id,
    chunkSize: initResp.chunk_size,
    startOffset: 0,
    signal,
    onStageChange,
    onProgress,
  });
}

async function runChunkedLoop(args: {
  client: Audio2TextClient;
  file: File;
  uploadId: string;
  chunkSize: number;
  startOffset: number;
  signal?: AbortSignal;
  onStageChange?: (stage: UploadStage, message: string) => void;
  onProgress?: (pct: number) => void;
}): Promise<JobSummary> {
  const { client, file, uploadId, chunkSize, startOffset, signal, onStageChange, onProgress } =
    args;
  let offset = startOffset;
  onStageChange?.("uploading", "Subiendo bloques al servidor…");
  onProgress?.(Math.round((offset / Math.max(1, file.size)) * 100));

  while (offset < file.size) {
    if (signal?.aborted) {
      throw new Error("Upload paused");
    }
    const end = Math.min(file.size, offset + chunkSize);
    const slice = file.slice(offset, end);
    const patchRes = await client.patchUploadChunk(uploadId, offset, slice);
    offset = patchRes.next_offset;
    onProgress?.(Math.round((offset / Math.max(1, file.size)) * 100));
    if (signal?.aborted && offset < file.size) {
      throw new Error("Upload paused");
    }
  }

  onStageChange?.("completing", "Finalizando y encolando trabajo…");
  const job = await client.completeUpload(uploadId);
  clearPendingUpload();
  return job;
}
