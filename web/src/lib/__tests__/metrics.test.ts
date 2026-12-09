import { describe, expect, it } from "vitest";
import { JobDetail, JobResult } from "../../api/client";
import { computeRunMetrics } from "../metrics";

function makeDetail(overrides: Partial<JobDetail> = {}): JobDetail {
  return {
    id: "job-1",
    status: "completed",
    stage: "finalizing",
    progress_pct: 100,
    original_filename: "reunion.wav",
    media_type: "audio",
    model_size: "small",
    detected_language: "es",
    requested_language: null,
    enable_diarization: true,
    translate_to: "en",
    device: "cpu",
    compute_type: "int8",
    created_at: "2026-12-09T10:00:00Z",
    updated_at: "2026-12-09T10:01:00Z",
    options: { model_size: "small", enable_diarization: true, translate_to: "en" },
    file_size_bytes: 1024000,
    duration_seconds: 60,
    language_probability: 0.98,
    queue_position: null,
    eta_seconds: null,
    attempts: 1,
    engine: { asr: "faster-whisper 1.2.1", diarization: "pyannote", translation: "argos" },
    metrics: {
      stage_seconds: {
        extracting_audio: 1.5,
        transcribing: 10.0,
        diarizing: 7.5,
        translating: 1.0,
      },
      model_load_seconds: 0.85,
      rtf: 0.3333,
      word_count: 150,
      segment_count: 2,
      speaker_count: 2,
    },
    warnings: [],
    error: null,
    started_at: "2026-12-09T10:00:01Z",
    completed_at: "2026-12-09T10:00:21Z",
    input_sha256: "abc",
    reuse: null,
    depends_on_job_id: null,
    has_playback: true,
    ...overrides,
  };
}

describe("computeRunMetrics", () => {
  it("computes stages, speedup, WPM, and speaker stats with custom speaker names", () => {
    const detail = makeDetail();
    const result: JobResult = {
      schema_version: 1,
      job_id: "job-1",
      detected_language: "es",
      language_probability: 0.98,
      duration_seconds: 60,
      translated_to: "en",
      translation_backend: "argos",
      full_text: "Hola buenas tardes. Gracias por venir hoy.",
      translated_full_text: "Hello good afternoon. Thanks for coming today.",
      speakers: [
        { id: "SPEAKER_00", name: "Ana", total_speech_seconds: 30 },
        { id: "SPEAKER_01", total_speech_seconds: 20 },
      ],
      speaker_names: { SPEAKER_00: "Ana" },
      warnings: [],
      segments: [
        {
          id: 0,
          source_segment_id: 0,
          start: 0,
          end: 30,
          speaker: "SPEAKER_00",
          text: "Hola buenas tardes.",
          translated_text: "Hello good afternoon.",
          flags: [],
          words: [
            { start: 0, end: 1, word: "Hola" },
            { start: 1, end: 2, word: "buenas" },
            { start: 2, end: 3, word: "tardes." },
          ],
        },
        {
          id: 1,
          source_segment_id: 1,
          start: 30,
          end: 50,
          speaker: "SPEAKER_01",
          text: "Gracias por venir hoy.",
          translated_text: "Thanks for coming today.",
          flags: [],
        },
      ],
    };

    const summary = computeRunMetrics(detail, result);
    expect(summary.wordCount).toBe(7); // 3 word timings + 4 split words
    expect(summary.segmentCount).toBe(2);
    expect(summary.speakerCount).toBe(2);
    expect(summary.wordsPerMinute).toBe(7);
    expect(summary.totalProcessingSeconds).toBe(20);
    expect(summary.rtf).toBe(0.3333);
    expect(summary.speedupFactor).toBe(3);
    expect(summary.stages.map((s) => s.label)).toEqual([
      "Extracción de audio",
      "Transcripción (ASR)",
      "Diarización (hablantes)",
      "Traducción",
    ]);
    expect(summary.stages[1].pct).toBe(50);
    expect(summary.speakerStats[0]).toMatchObject({
      id: "SPEAKER_00",
      displayName: "Ana",
      speechSeconds: 30,
      speechPct: 60,
      wordCount: 3,
      segmentCount: 1,
    });
    expect(summary.speakerStats[1]).toMatchObject({
      id: "SPEAKER_01",
      displayName: "SPEAKER_01",
      speechSeconds: 20,
      speechPct: 40,
      wordCount: 4,
      segmentCount: 1,
    });
  });

  it("handles non-diarized runs without loaded result payload using detail metrics", () => {
    const detail = makeDetail({
      enable_diarization: false,
      metrics: {
        stage_seconds: { transcribing: 5 },
        rtf: 0.5,
        word_count: 42,
        segment_count: 4,
        speaker_count: 0,
      },
      duration_seconds: 10,
    });
    const summary = computeRunMetrics(detail, null);
    expect(summary.wordCount).toBe(42);
    expect(summary.segmentCount).toBe(4);
    expect(summary.speakerCount).toBe(0);
    expect(summary.speakerStats).toEqual([]);
    expect(summary.wordsPerMinute).toBe(252);
  });
});
