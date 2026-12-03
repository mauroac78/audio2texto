import { beforeEach, describe, expect, it, vi } from "vitest";
import { Audio2TextClient, JobSummary } from "../../api/client";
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
