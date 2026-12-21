import { describe, expect, it } from "vitest";
import { elapsedInfo, formatElapsed, queueLabel, stageLabel } from "../progress";

describe("formatElapsed", () => {
  it("formats as m:ss or h:mm:ss", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(65.9)).toBe("1:05");
    expect(formatElapsed(3725)).toBe("1:02:05");
    expect(formatElapsed(-4)).toBe("0:00");
  });
});

describe("stageLabel", () => {
  it("translates pipeline stages to Spanish and keeps unknown ones readable", () => {
    expect(stageLabel("diarizing")).toBe("Identificando hablantes");
    expect(stageLabel("transcribing")).toBe("Transcribiendo");
    expect(stageLabel("some_new_stage")).toBe("some new stage");
    expect(stageLabel(null)).toBe("Esperando turno");
  });
});

describe("elapsedInfo", () => {
  const now = Date.parse("2026-12-09T19:05:00Z");

  it("counts processing time from started_at while running", () => {
    expect(
      elapsedInfo(
        { status: "running", created_at: "2026-12-09T19:00:00Z", started_at: "2026-12-09T19:01:30Z" },
        now
      )
    ).toEqual({ label: "Procesando hace", seconds: 210 });
  });

  it("counts a translation's wait from when it was asked for, not from the upload", () => {
    expect(
      elapsedInfo(
        { status: "queued", created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-09T19:04:00Z", translating_to: "en" },
        now
      )
    ).toEqual({ label: "En espera hace", seconds: 60 });
  });

  it("counts waiting time from created_at while queued", () => {
    expect(
      elapsedInfo({ status: "queued", created_at: "2026-12-09T19:04:20Z", started_at: null }, now)
    ).toEqual({ label: "En espera hace", seconds: 40 });
  });

  it("returns null for finished jobs or missing timestamps", () => {
    expect(
      elapsedInfo({ status: "completed", created_at: "2026-12-09T19:00:00Z", started_at: "2026-12-09T19:00:01Z" }, now)
    ).toBeNull();
    expect(elapsedInfo({ status: "running", created_at: "nope", started_at: null }, now)).toBeNull();
  });
});

describe("queueLabel", () => {
  it("does not count the job itself among the ones before it", () => {
    expect(queueLabel(1)).toBe("Es la próxima en empezar");
    expect(queueLabel(2)).toBe("Hay 1 antes");
    expect(queueLabel(4)).toBe("Hay 3 antes");
    expect(queueLabel(null)).toBe("Esperando turno");
  });
});
