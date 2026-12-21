import type { TranslatorInfo } from "../lib/translators";

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details: Record<string, unknown>;
  };
}

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export interface JobOptionsPayload {
  language?: string | null;
  enable_diarization?: boolean;
  diarization_model?: string | null;
  num_speakers?: number | null;
  min_speakers?: number | null;
  max_speakers?: number | null;
  translate_to?: string | null;
  /** Translator id from capabilities.translators; null = the server default. */
  translator?: string | null;
  model_size?: string | null;
  initial_prompt?: string | null;
  hotwords?: string[] | null;
  audio_track?: number;
  reuse?: "auto" | "force";
}

export type ApiKeyRole = "user" | "admin";

export interface ApiKeyInfo {
  id: string;
  label: string;
  key_prefix: string;
  role: ApiKeyRole;
  is_active: boolean;
  /** The key this session uses. */
  is_current: boolean;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** A moment of a recording where the searched words are said. */
export interface SearchMatch {
  segment_id: number;
  start: number;
  text: string;
}

export interface JobSummary {
  id: string;
  status: "queued" | "running" | "cancelling" | "completed" | "failed" | "cancelled";
  stage: string | null;
  progress_pct: number;
  original_filename: string;
  media_type: "audio" | "video" | null;
  model_size?: string | null;
  detected_language?: string | null;
  requested_language?: string | null;
  enable_diarization?: boolean;
  diarization_model?: string | null;
  translate_to?: string | null;
  /** Translator that translated (or will translate) the job. */
  translator?: string | null;
  /** A finished transcript being translated into this language (queued or running meanwhile). */
  translating_to?: string | null;
  device?: string | null;
  compute_type?: string | null;
  created_at: string;
  updated_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  duplicate_of_active?: boolean;
  /** Queued: waits until somebody resumes it. Running: the server is stopping it. */
  is_paused?: boolean;
  /** Name of the key that created it; only administrators get it, and only in the list. */
  owner_label?: string | null;
  is_favorite: boolean;
  /** Fragments corrected by hand in the editor. */
  edited_segments?: number;
  /** What the recording is about, from its summary; null when it has none. */
  summary_brief?: string | null;
  duration_seconds?: number | null;
  has_playback?: boolean;
  word_count?: number | null;
  speaker_count?: number | null;
  rtf?: number | null;
  processing_seconds?: number | null;
  /** Whether the key in use created it (only in the list). */
  is_mine?: boolean | null;
  /** First moments where the searched words are said, and how many there are (only when searching). */
  matches?: SearchMatch[];
  match_count?: number;
  /** Why it failed (failed jobs). Older servers leave it out. */
  error?: { code: string; message: string } | null;
}

export interface JobDetail extends JobSummary {
  options: Record<string, unknown>;
  file_size_bytes: number;
  duration_seconds: number | null;
  detected_language: string | null;
  language_probability: number | null;
  /** Place in the queue: 1 is the next one to start. */
  queue_position: number | null;
  eta_seconds: number | null;
  attempts: number;
  engine: Record<string, unknown> | null;
  metrics: {
    stage_seconds?: Record<string, number>;
    model_load_seconds?: number;
    rtf?: number;
    word_count?: number;
    segment_count?: number;
    speaker_count?: number;
    effective_config?: Record<string, unknown>;
    reused_layers?: string[];
    saved_seconds_estimate?: number;
  } | null;
  warnings: Array<{ code: string; message: string }>;
  error: { code: string; message: string } | null;
  started_at: string | null;
  completed_at: string | null;
  input_sha256: string | null;
  reuse: {
    layers: Record<string, string | null>;
    saved_seconds_estimate: number;
  } | null;
  depends_on_job_id: string | null;
  has_playback: boolean;
}

export interface WordTimingItem {
  start: number;
  end: number;
  word: string;
  probability?: number;
  speaker?: string | null;
}

export interface SegmentItem {
  id: number;
  source_segment_id: number;
  start: number;
  end: number;
  speaker: string | null;
  text: string;
  translated_text: string | null;
  flags: string[];
  words?: WordTimingItem[];
  /** What the pipeline produced, kept once the segment is corrected by hand. */
  original?: {
    text: string;
    translated_text: string | null;
    speaker: string | null;
    flags?: string[];
    words?: WordTimingItem[];
  } | null;
  edited_at?: string | null;
  /** Removed as invented: hidden from reading and from every export. */
  discarded?: boolean;
  /** Part of a fragment split by hand: the id of the fragment it came from. */
  split_of?: number | null;
}

export interface SegmentChanges {
  text?: string;
  translated_text?: string;
  speaker?: string;
  reviewed?: boolean;
  /** With reviewed=false (undoing "Está bien"): the review marks to put back. */
  restore_flags?: string[];
  discarded?: boolean;
}

export interface SegmentUpdateResult {
  job_id: string;
  revision: number;
  segment: SegmentItem;
  full_text: string;
  translated_full_text: string | null;
  speakers: SpeakerInfo[];
  /** Parts of a split fragment that a revert joined back. */
  removed_segment_ids?: number[];
}

/** A voice joined into another by hand; kept so it can be separated again. */
export interface SpeakerMerge {
  from: string;
  into: string;
  name?: string | null;
  segment_ids: number[];
  at?: string;
}

/** Changes that touch many fragments (voices) answer with the whole transcript. */
export interface TranscriptChangeResult {
  job_id: string;
  revision: number;
  result: JobResult;
  speaker_id?: string | null;
  moved_segments?: number | null;
  segment_ids?: number[] | null;
}

export interface SpeakerInfo {
  id: string;
  name?: string | null;
  total_speech_seconds: number;
}

export interface JobResult {
  schema_version: number;
  /** Bumped by every manual change; sent back to refuse edits from a stale window. */
  revision?: number;
  job_id: string;
  detected_language: string;
  language_probability: number;
  duration_seconds: number;
  translated_to: string | null;
  translation_backend: string | null;
  full_text: string;
  translated_full_text: string | null;
  speakers: SpeakerInfo[];
  speaker_names?: Record<string, string>;
  speaker_merges?: SpeakerMerge[];
  warnings: Array<{ code: string; message: string }>;
  segments: SegmentItem[];
  options?: Record<string, unknown> | null;
  engine?: Record<string, unknown> | null;
  metrics?: JobDetail["metrics"] | null;
  reused_from?: Record<string, string | null>;
}

/** Where the server runs: on Modal audios are processed in Modal's servers, not on this computer. */
export type Deployment = "local" | "modal";

export interface SummaryPoint {
  text: string;
  /** Second of the recording where it is said; null when it is not known. */
  start: number | null;
}

export interface TranscriptSummary {
  brief: string;
  overview: string;
  points: SummaryPoint[];
  /** Only in summaries of 0.9.1 and before; now the tasks are part of what is asked for. */
  actions: Array<SummaryPoint & { owner: string | null; due: string | null }>;
  /** What was asked for besides the basics: "" for nothing, null if written before one could ask. */
  request?: string | null;
  /** Plain lines, with "[12:40]" where something is said. */
  answer?: string | null;
  provider: string | null;
  model: string;
  created_at: string;
}

export interface SummaryResponse {
  summary: TranscriptSummary | null;
  /** The text or the names changed after the summary was written. */
  stale: boolean;
}

export interface ServerHealth {
  status: string;
  version: string;
  /** Absent on servers older than 0.7.0, which always run locally. */
  deployment?: Deployment;
}

/** Public: answers without a key, so the sign-in screen can say where audios are processed. */
export async function getServerHealth(
  baseUrl = "/api/v1",
  fetchImpl: typeof fetch = fetch.bind(globalThis)
): Promise<ServerHealth> {
  const resp = await fetchImpl(`${baseUrl}/health`);
  if (!resp.ok) throw new ApiClientError(resp.status, "HTTP_ERROR", `HTTP ${resp.status}`, {});
  return (await resp.json()) as ServerHealth;
}

export interface SystemStatus {
  /** Device, precision and ASR mode of the worker that transcribes (reported by the worker when it runs apart). */
  device: string;
  compute_type: string;
  asr_mode: string;
  gpu_name?: string | null;
  worker_started_at?: string | null;
  default_whisper_model: string;
  allowed_models: string[];
  python_version: string;
  ffmpeg_version: string | null;
  free_disk_bytes: number;
  queue_length: number;
  /** The administrator stopped the processing of new jobs. */
  queue_paused?: boolean;
  /** Role of the key in use (absent on older servers). */
  role?: ApiKeyRole;
  /** Name of the key in use (absent on older servers). */
  key_label?: string;
  /** Where the server runs (absent on older servers, which always run locally). */
  deployment?: Deployment;
  /** Connections to open at once for an upload (absent or 0: one chunk after another). */
  upload_channels?: number;
  /** Who writes the summaries; null (or absent on older servers) when they are not set up. */
  summary_provider?: string | null;
  capabilities: {
    asr_models_allowed: string[];
    asr_models_cached: string[];
    diarization: boolean;
    diarization_models_available?: string[];
    diarization_models_cached?: string[];
    default_diarization_model?: string | null;
    translation_backend: string;
    /** Every pair some installed translator offers. */
    translation_pairs: Array<{ source: string; target: string; pivot?: boolean }>;
    /** Installed translators a job can pick, the server default first (absent on older servers). */
    translators?: TranslatorInfo[];
    default_translator?: string | null;
    allow_noncommercial_models: boolean;
    offline_mode: boolean;
  };
  licenses: Array<{
    id: string;
    alias?: string;
    category: string;
    license: string;
    license_url?: string | null;
    commercial_use: string;
    attribution?: string;
    obligations: string;
    source_url?: string;
  }>;
}

export interface DedupCandidate {
  job_id: string;
  original_filename: string;
  model_size: string;
  detected_language: string | null;
  created_at: string;
}

export interface DedupLookupResponse {
  match: "none" | "candidate" | "confirmed";
  candidates?: DedupCandidate[] | null;
  source_job_id?: string | null;
  reusable_layers?: string[] | null;
  missing_layers?: string[] | null;
  media_available?: boolean | null;
  saved_seconds_estimate?: number | null;
}

export interface UploadCreateResponse {
  upload_id: string;
  chunk_size: number;
  max_chunk_size: number;
  expires_at: string;
}

export interface UploadStatusResponse {
  id: string;
  status: string;
  received_bytes: number;
  total_size: number;
  chunk_size: number;
  expires_at: string;
  job_id: string | null;
}

export interface AudioPeaksPayload {
  version: number;
  peaks_per_second: number;
  duration_seconds: number;
  peaks: number[];
}

export interface VideoFrameEntry {
  index: number;
  time: number;
  file: string;
  bytes: number;
  segment_id: number | null;
  speaker: string | null;
  text: string | null;
}

export interface VideoFramesManifest {
  version: number;
  total_bytes: number;
  frames: VideoFrameEntry[];
}

export class Audio2TextClient {
  constructor(
    private readonly apiKey: string,
    private readonly baseUrl = "/api/v1",
    private readonly fetchImpl: typeof fetch = fetch.bind(globalThis)
  ) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("X-API-Key", this.apiKey);

    const resp = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (!resp.ok) {
      let code = "HTTP_ERROR";
      let message = `HTTP ${resp.status}`;
      let details: Record<string, unknown> = {};
      try {
        const parsed = (await resp.json()) as Partial<ApiErrorEnvelope>;
        if (parsed?.error) {
          code = parsed.error.code || code;
          message = parsed.error.message || message;
          details = parsed.error.details || {};
        }
      } catch {
        // non-JSON response
      }
      throw new ApiClientError(resp.status, code, message, details);
    }

    if (resp.status === 204) {
      return undefined as T;
    }
    return (await resp.json()) as T;
  }

  verifyAuth(): Promise<{ valid: boolean; label: string }> {
    return this.request("/auth/verify", { method: "POST" });
  }

  getSystemStatus(): Promise<SystemStatus> {
    return this.request("/system/status");
  }

  listJobs(
    params: { limit?: number; offset?: number; status?: string; q?: string; favorite?: boolean; mine?: boolean; ownerId?: string } = {}
  ): Promise<{
    items: JobSummary[];
    total: number;
    queue_paused?: boolean;
  }> {
    const qs = new URLSearchParams();
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    if (params.status) qs.set("status", params.status);
    if (params.q) qs.set("q", params.q);
    if (params.favorite) qs.set("favorite", "true");
    if (params.mine) qs.set("mine", "true");
    if (params.ownerId) qs.set("owner_id", params.ownerId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request(`/jobs${suffix}`);
  }

  setFavorite(jobId: string, isFavorite: boolean): Promise<JobSummary> {
    return this.request(`/jobs/${jobId}/favorite`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_favorite: isFavorite }),
    });
  }

  getJob(jobId: string): Promise<JobDetail> {
    return this.request(`/jobs/${jobId}`);
  }

  /** The saved summary, if there is one. Sends nothing outside the server. */
  getSummary(jobId: string): Promise<SummaryResponse> {
    return this.request(`/jobs/${jobId}/summary`);
  }

  /** Writes the summary with the outside service, plus what `request` asks; `force` replaces one that is up to date. */
  createSummary(jobId: string, request: string, force = false): Promise<SummaryResponse> {
    return this.request(`/jobs/${jobId}/summary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request, force }),
    });
  }

  getJobResult(jobId: string, includeWords = false): Promise<JobResult> {
    return this.request(`/jobs/${jobId}/result?include_words=${includeWords ? "true" : "false"}`);
  }

  getJobPeaks(jobId: string): Promise<AudioPeaksPayload> {
    return this.request(`/jobs/${jobId}/peaks`);
  }

  getJobFrames(jobId: string): Promise<VideoFramesManifest> {
    return this.request(`/jobs/${jobId}/frames`);
  }

  updateSpeakerNames(
    jobId: string,
    speakerNames: Record<string, string>
  ): Promise<{
    job_id: string;
    speaker_names: Record<string, string>;
    speakers: SpeakerInfo[];
    revision?: number;
  }> {
    return this.request(`/jobs/${jobId}/speakers`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ speaker_names: speakerNames }),
    });
  }

  updateSegment(
    jobId: string,
    segmentId: number,
    changes: SegmentChanges,
    baseRevision?: number
  ): Promise<SegmentUpdateResult> {
    return this.request(`/jobs/${jobId}/segments/${segmentId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...changes, base_revision: baseRevision }),
    });
  }

  private postJson<T>(path: string, body: unknown): Promise<T> {
    return this.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  mergeSpeakers(jobId: string, from: string, into: string, baseRevision?: number): Promise<TranscriptChangeResult> {
    return this.postJson(`/jobs/${jobId}/speakers/merge`, { from, into, base_revision: baseRevision });
  }

  undoSpeakerMerge(jobId: string, from: string, baseRevision?: number): Promise<TranscriptChangeResult> {
    return this.postJson(`/jobs/${jobId}/speakers/merge/undo`, { from, base_revision: baseRevision });
  }

  createSpeaker(jobId: string, name: string | null, baseRevision?: number): Promise<TranscriptChangeResult> {
    return this.postJson(`/jobs/${jobId}/speakers`, { name, base_revision: baseRevision });
  }

  deleteSpeaker(jobId: string, speakerId: string, baseRevision?: number): Promise<TranscriptChangeResult> {
    return this.postJson(`/jobs/${jobId}/speakers/${encodeURIComponent(speakerId)}/delete`, {
      base_revision: baseRevision,
    });
  }

  /** "Lo dice…": words fromWord..toWord (inclusive) go to another voice; the fragment is cut there. */
  splitSegment(
    jobId: string,
    segmentId: number,
    fromWord: number,
    toWord: number,
    speaker: string,
    baseRevision?: number
  ): Promise<TranscriptChangeResult> {
    return this.postJson(`/jobs/${jobId}/segments/${segmentId}/split`, {
      from_word: fromWord,
      to_word: toWord,
      speaker,
      base_revision: baseRevision,
    });
  }

  revertSegment(jobId: string, segmentId: number, baseRevision?: number): Promise<SegmentUpdateResult> {
    return this.request(`/jobs/${jobId}/segments/${segmentId}/revert`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ base_revision: baseRevision }),
    });
  }

  createDirectJob(
    file: Blob,
    filename: string,
    options: JobOptionsPayload,
    idempotencyKey?: string
  ): Promise<JobSummary> {
    const form = new FormData();
    form.append("file", file, filename);
    form.append("options", JSON.stringify(options));
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    return this.request("/jobs", { method: "POST", body: form, headers });
  }

  dedupLookup(payload: {
    size: number;
    quick_hash: string;
    sha256?: string;
    options: JobOptionsPayload;
  }): Promise<DedupLookupResponse> {
    return this.request("/dedup/lookup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  createJobFromExisting(
    payload: { sha256: string; filename: string; options: JobOptionsPayload },
    idempotencyKey?: string
  ): Promise<JobSummary> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    return this.request("/jobs/from-existing", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
  }

  startUpload(payload: {
    filename: string;
    total_size: number;
    options: JobOptionsPayload;
    sha256?: string;
    quick_hash?: string;
  }): Promise<UploadCreateResponse | { dedup: DedupLookupResponse }> {
    return this.request("/uploads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  getUploadStatus(uploadId: string): Promise<UploadStatusResponse> {
    return this.request(`/uploads/${uploadId}`);
  }

  patchUploadChunk(
    uploadId: string,
    offset: number,
    chunk: Blob | ArrayBuffer | Uint8Array,
    chunkSha256?: string
  ): Promise<{ received_bytes: number; next_offset: number }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/offset+octet-stream",
      "X-Chunk-Offset": String(offset),
    };
    if (chunkSha256) headers["X-Chunk-SHA256"] = chunkSha256;
    let body: BodyInit;
    if (chunk instanceof Uint8Array) {
      const ab = new ArrayBuffer(chunk.byteLength);
      new Uint8Array(ab).set(chunk);
      body = ab;
    } else {
      body = chunk;
    }
    return this.request(`/uploads/${uploadId}`, {
      method: "PATCH",
      headers,
      body,
    });
  }

  /**
   * Address of one of the parallel channels of an upload, and the message that opens it. The key
   * goes in the message: a browser cannot set headers here, and a URL ends up in logs.
   */
  uploadChannel(uploadId: string): { url: string; hello: string } {
    const url = new URL(`${this.baseUrl}/uploads/${uploadId}/blocks`, window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return { url: url.toString(), hello: JSON.stringify({ api_key: this.apiKey }) };
  }

  completeUpload(uploadId: string): Promise<JobSummary> {
    return this.request(`/uploads/${uploadId}/complete`, { method: "POST" });
  }

  abortUpload(uploadId: string): Promise<void> {
    return this.request(`/uploads/${uploadId}`, { method: "DELETE" });
  }

  cancelJob(jobId: string): Promise<JobSummary> {
    return this.request(`/jobs/${jobId}/cancel`, { method: "POST" });
  }

  pauseJob(jobId: string): Promise<JobSummary> {
    return this.request(`/jobs/${jobId}/pause`, { method: "POST" });
  }

  resumeJob(jobId: string): Promise<JobSummary> {
    return this.request(`/jobs/${jobId}/resume`, { method: "POST" });
  }

  /** Administrators only, like everything under /admin. */
  setQueuePaused(paused: boolean): Promise<{ queue_paused: boolean }> {
    return this.request(`/admin/queue/${paused ? "pause" : "resume"}`, { method: "POST" });
  }

  listKeys(): Promise<{ items: ApiKeyInfo[] }> {
    return this.request("/admin/keys");
  }

  createKey(label: string, role: ApiKeyRole): Promise<{ key: ApiKeyInfo; api_key: string }> {
    return this.postJson("/admin/keys", { label, role });
  }

  /** The old key stops working; the new one comes only in this answer. */
  regenerateKey(keyId: string): Promise<{ key: ApiKeyInfo; api_key: string }> {
    return this.request(`/admin/keys/${keyId}/regenerate`, { method: "POST" });
  }

  updateKey(keyId: string, changes: { label?: string; role?: ApiKeyRole }): Promise<ApiKeyInfo> {
    return this.request(`/admin/keys/${keyId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(changes),
    });
  }

  revokeKey(keyId: string): Promise<ApiKeyInfo> {
    return this.request(`/admin/keys/${keyId}/revoke`, { method: "POST" });
  }

  /** Translate a finished transcript from its saved text; it replaces the translation it may have. */
  translateJob(jobId: string, translateTo: string, translator?: string | null): Promise<JobSummary> {
    return this.request(`/jobs/${jobId}/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ translate_to: translateTo, translator: translator || null }),
    });
  }

  retryJob(jobId: string): Promise<JobSummary> {
    return this.request(`/jobs/${jobId}/retry`, { method: "POST" });
  }

  deleteJob(jobId: string): Promise<void> {
    return this.request(`/jobs/${jobId}`, { method: "DELETE" });
  }

  async exportBlob(
    jobId: string,
    format: "txt" | "docx" | "srt" | "vtt" | "json",
    variant: "original" | "translated" = "original",
    includeSpeakers = false,
    /** Only for Word: start with the summary, when there is one. */
    includeSummary = true
  ): Promise<{ blob: Blob; filename: string }> {
    const qs = new URLSearchParams({
      format,
      variant,
      include_speakers: String(includeSpeakers),
      include_summary: String(includeSummary),
    });
    const resp = await this.fetchImpl(`${this.baseUrl}/jobs/${jobId}/export?${qs.toString()}`, {
      headers: { "X-API-Key": this.apiKey },
    });
    if (!resp.ok) {
      throw new ApiClientError(resp.status, "EXPORT_ERROR", `Export failed (${resp.status})`);
    }
    const cd = resp.headers.get("content-disposition") || "";
    const match = cd.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : `transcript.${format}`;
    return { blob: await resp.blob(), filename };
  }

  async fetchFrameBlob(jobId: string, index: number): Promise<Blob> {
    const resp = await this.fetchImpl(`${this.baseUrl}/jobs/${jobId}/frames/${index}`, {
      headers: { "X-API-Key": this.apiKey },
    });
    if (!resp.ok) {
      throw new ApiClientError(resp.status, "FRAME_ERROR", `Frame failed (${resp.status})`);
    }
    return await resp.blob();
  }

  async fetchPlaybackBlob(jobId: string): Promise<Blob> {
    const resp = await this.fetchImpl(`${this.baseUrl}/jobs/${jobId}/playback`, {
      headers: { "X-API-Key": this.apiKey },
    });
    if (!resp.ok) {
      throw new ApiClientError(resp.status, "PLAYBACK_ERROR", `Playback failed (${resp.status})`);
    }
    return await resp.blob();
  }
}
