import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, Audio2TextClient, JobSummary } from "../../api/client";
import {
  clearPendingUpload,
  getPendingUpload,
  uploadFileSmart,
} from "../uploader";

function makeSummary(id: string, status: JobSummary["status"] = "queued"): JobSummary {
  return {
    id,
    status,
    stage: null,
    progress_pct: status === "completed" ? 100 : 0,
    original_filename: "clip.wav",
    media_type: "audio",
    created_at: "2026-12-03T12:00:00Z",
    updated_at: "2026-12-03T12:00:00Z",
  };
}

describe("smart uploader (direct, chunked, pause/resume, dedup)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("uses direct upload when file size is within directThresholdBytes", async () => {
    const file = new File([new Uint8Array(64)], "small.wav", { type: "audio/wav" });
    const createDirectJob = vi.fn().mockResolvedValue(makeSummary("job-direct"));
    const client = { createDirectJob } as unknown as Audio2TextClient;

    const job = await uploadFileSmart({
      client,
      file,
      options: { model_size: "tiny" },
      directThresholdBytes: 1024,
      dedupMinBytes: 2048,
    });

    expect(job.id).toBe("job-direct");
    expect(createDirectJob).toHaveBeenCalledTimes(1);
  });

  it("uploads in chunks, supports pause and resumption via getUploadStatus", async () => {
    const data = new Uint8Array(250);
    for (let i = 0; i < data.length; i += 1) data[i] = i % 251;
    const file = new File([data], "big.wav", { type: "audio/wav", lastModified: 1700000000000 });

    const startUpload = vi.fn().mockResolvedValue({
      upload_id: "up-1",
      chunk_size: 100,
      max_chunk_size: 200,
      expires_at: "2026-12-04T12:00:00Z",
    });
    let serverReceived = 0;
    const patchUploadChunk = vi.fn().mockImplementation(async (_id, offset, chunk: Blob) => {
      expect(offset).toBe(serverReceived);
      serverReceived += chunk.size;
      return { received_bytes: serverReceived, next_offset: serverReceived };
    });
    const getUploadStatus = vi.fn().mockImplementation(async () => ({
      id: "up-1",
      status: "uploading",
      received_bytes: serverReceived,
      total_size: 250,
      chunk_size: 100,
      expires_at: "2026-12-04T12:00:00Z",
      job_id: null,
    }));
    const completeUpload = vi.fn().mockResolvedValue(makeSummary("job-chunked"));

    const client = {
      startUpload,
      patchUploadChunk,
      getUploadStatus,
      completeUpload,
    } as unknown as Audio2TextClient;

    // Pause right after the first chunk completes
    const controller = new AbortController();
    patchUploadChunk.mockImplementationOnce(async (_id, offset, chunk: Blob) => {
      serverReceived += chunk.size;
      expect(offset).toBe(0);
      controller.abort();
      return { received_bytes: serverReceived, next_offset: serverReceived };
    });

    await expect(
      uploadFileSmart({
        client,
        file,
        options: { model_size: "tiny" },
        directThresholdBytes: 50,
        dedupMinBytes: 99999,
        signal: controller.signal,
      })
    ).rejects.toThrow(/paused/i);

    const pending = getPendingUpload();
    expect(pending?.upload_id).toBe("up-1");
    expect(pending?.name).toBe("big.wav");

    // Resume with the same file: should query getUploadStatus -> 100 -> send 100..200 and 200..250
    const resumed = await uploadFileSmart({
      client,
      file,
      options: { model_size: "tiny" },
      directThresholdBytes: 50,
      dedupMinBytes: 99999,
      resumePending: pending!,
    });

    expect(resumed.id).toBe("job-chunked");
    expect(getUploadStatus).toHaveBeenCalledWith("up-1");
    expect(completeUpload).toHaveBeenCalledWith("up-1");
    expect(serverReceived).toBe(250);
    expect(getPendingUpload()).toBeNull();
    clearPendingUpload();
  });

  it("performs two-phase dedup lookup and reuses existing result when confirmed", async () => {
    const file = new File([new Uint8Array(512)], "dup.mp4", { type: "video/mp4" });
    const dedupLookup = vi
      .fn()
      .mockResolvedValueOnce({ match: "candidate", candidates: [{ job_id: "j-orig" }] })
      .mockResolvedValueOnce({
        match: "confirmed",
        source_job_id: "j-orig",
        reusable_layers: ["asr"],
        missing_layers: [],
        media_available: false,
      });
    const createJobFromExisting = vi.fn().mockResolvedValue(makeSummary("j-reused", "completed"));
    const startUpload = vi.fn();

    const client = {
      dedupLookup,
      createJobFromExisting,
      startUpload,
    } as unknown as Audio2TextClient;

    const job = await uploadFileSmart({
      client,
      file,
      options: { model_size: "small" },
      directThresholdBytes: 100,
      dedupMinBytes: 100,
      confirmDedupAction: async () => "reuse",
    });

    expect(job.id).toBe("j-reused");
    expect(dedupLookup).toHaveBeenCalledTimes(2);
    expect(createJobFromExisting).toHaveBeenCalledTimes(1);
    expect(startUpload).not.toHaveBeenCalled();
  });
});


describe("chunked upload: retries and the server's real offset", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  function setup(failures: Array<(offset: number) => unknown>) {
    const data = new Uint8Array(250);
    for (let i = 0; i < data.length; i += 1) data[i] = i % 251;
    const file = new File([data], "big.wav", { type: "audio/wav" });
    let serverReceived = 0;
    const received: number[] = [];
    const patchUploadChunk = vi.fn().mockImplementation(async (_id: string, offset: number, chunk: Blob) => {
      const fail = failures.shift();
      if (fail) throw fail(offset);
      if (offset !== serverReceived) {
        throw new ApiClientError(409, "OFFSET_MISMATCH", "mismatch", { expected_offset: serverReceived });
      }
      received.push(offset);
      serverReceived += chunk.size;
      return { received_bytes: serverReceived, next_offset: serverReceived };
    });
    const client = {
      startUpload: vi.fn().mockResolvedValue({
        upload_id: "up-r",
        chunk_size: 100,
        max_chunk_size: 200,
        expires_at: "2026-12-04T12:00:00Z",
      }),
      patchUploadChunk,
      completeUpload: vi.fn().mockResolvedValue(makeSummary("job-r")),
    } as unknown as Audio2TextClient;
    const stages: string[] = [];
    const run = () =>
      uploadFileSmart({
        client,
        file,
        options: { model_size: "tiny" },
        directThresholdBytes: 10,
        dedupMinBytes: 1_000_000,
        chunkRetryDelaysMs: [0, 0, 0],
        onStageChange: (_stage, message) => stages.push(message),
      });
    return { run, patchUploadChunk, received, stages, setServer: (n: number) => (serverReceived = n) };
  }

  it("tries a chunk again when the connection drops, and says so", async () => {
    const t = setup([() => new TypeError("Failed to fetch"), () => new ApiClientError(503, "HTTP_ERROR", "down")]);
    const job = await t.run();
    expect(job.id).toBe("job-r");
    expect(t.received).toEqual([0, 100, 200]);
    expect(t.stages).toContain("Se cortó la conexión. Reintentando (1 de 3)…");
    expect(t.stages).toContain("Se cortó la conexión. Reintentando (2 de 3)…");
    expect(t.stages[t.stages.length - 2]).toBe("Subiendo bloques al servidor…");
  });

  it("does not retry a request the server refuses", async () => {
    const t = setup([() => new ApiClientError(413, "CHUNK_TOO_LARGE", "too large")]);
    await expect(t.run()).rejects.toMatchObject({ code: "CHUNK_TOO_LARGE" });
    expect(t.patchUploadChunk).toHaveBeenCalledTimes(1);
  });

  it("gives up after the last retry", async () => {
    const drop = () => new TypeError("Failed to fetch");
    const t = setup([drop, drop, drop, drop]);
    await expect(t.run()).rejects.toThrow("Failed to fetch");
    expect(t.patchUploadChunk).toHaveBeenCalledTimes(4);
  });

  it("goes back to the bytes the server really has when its copy was lost", async () => {
    let lost = false;
    const t = setup([]);
    t.patchUploadChunk.mockImplementationOnce(async () => ({ received_bytes: 100, next_offset: 100 }));
    t.patchUploadChunk.mockImplementationOnce(async () => {
      lost = true;
      t.setServer(0); // the web restarted: the part is gone
      throw new ApiClientError(409, "OFFSET_MISMATCH", "mismatch", { expected_offset: 0 });
    });
    const job = await t.run();
    expect(lost).toBe(true);
    expect(job.id).toBe("job-r");
    expect(t.received).toEqual([0, 100, 200]);
  });
});
