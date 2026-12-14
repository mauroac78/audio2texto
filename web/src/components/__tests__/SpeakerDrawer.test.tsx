// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Audio2TextClient, JobResult, SegmentItem } from "../../api/client";
import { SpeakerActions, SpeakerDrawer } from "../SpeakerDrawer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

const seg = (id: number, speaker: string): SegmentItem => ({
  id,
  source_segment_id: id,
  start: id,
  end: id + 1,
  speaker,
  text: " hola",
  translated_text: null,
  flags: [],
});

function makeResult(over: Partial<JobResult> = {}): JobResult {
  return {
    schema_version: 1,
    revision: 3,
    job_id: "job",
    detected_language: "es",
    language_probability: 1,
    duration_seconds: 10,
    translated_to: null,
    full_text: "",
    translated_full_text: null,
    speakers: [
      { id: "SPEAKER_00", total_speech_seconds: 60 },
      { id: "SPEAKER_01", total_speech_seconds: 30 },
      { id: "SPEAKER_03", total_speech_seconds: 12 },
    ],
    speaker_names: { SPEAKER_00: "Ana" },
    segments: [seg(0, "SPEAKER_00"), seg(1, "SPEAKER_01"), seg(2, "SPEAKER_03"), seg(3, "SPEAKER_03")],
    ...over,
  } as JobResult;
}

function actions(): SpeakerActions {
  return {
    merge: vi.fn().mockResolvedValue(undefined),
    undoMerge: vi.fn().mockResolvedValue(undefined),
    create: vi.fn().mockResolvedValue("SPEAKER_04"),
    remove: vi.fn().mockResolvedValue(undefined),
  };
}

function render(result: JobResult, acts: SpeakerActions) {
  act(() => {
    root.render(
      <SpeakerDrawer
        client={{} as Audio2TextClient}
        jobId="job"
        result={result}
        onSpeakersUpdated={vi.fn()}
        actions={acts}
        focusedSpeakerId={null}
        focusNonce={0}
        onClose={vi.fn()}
      />
    );
  });
}

const click = async (el: Element) => {
  await act(async () => {
    (el as HTMLElement).click();
  });
};
const byText = (text: string, sel = "button") =>
  Array.from(document.querySelectorAll(sel)).find((b) => b.textContent?.trim() === text) as HTMLElement | undefined;

describe("SpeakerDrawer · voces", () => {
  it("labels voices by their id, so joining never renumbers the rest", () => {
    render(makeResult(), actions());
    const labels = Array.from(host.querySelectorAll("label")).map((l) => l.textContent?.trim());
    expect(labels).toEqual(expect.arrayContaining(["Voz 1", "Voz 2", "Voz 4"]));
  });

  it("joins a voice after saying exactly what will move", async () => {
    const acts = actions();
    render(makeResult(), acts);
    await click(host.querySelector('[aria-label="Unir Voz 4 con otra voz"]')!);
    const dialog = document.querySelector('[role="dialog"]')!;
    // Nothing is chosen up front, so "Unir" waits for a decision
    expect(dialog.textContent).toContain("Elegí con qué voz unirla");
    expect(byText("Unir")?.hasAttribute("disabled")).toBe(true);
    const radios = Array.from(dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    await click(radios[0]);
    expect(dialog.textContent).toContain("Los 2 fragmentos de Voz 4");
    expect(dialog.textContent).toContain("pasan a Ana");
    await click(radios[1]);
    expect(dialog.textContent).toContain("pasan a Voz 2");
    await click(byText("Unir")!);
    expect(acts.merge).toHaveBeenCalledWith("SPEAKER_03", "SPEAKER_01");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("adds a voice and offers to remove it only while it is empty", async () => {
    const acts = actions();
    const result = makeResult({
      speakers: [...makeResult().speakers, { id: "SPEAKER_04", total_speech_seconds: 0 }],
    });
    render(result, acts);
    await click(byText("Agregar voz")!);
    expect(acts.create).toHaveBeenCalled();
    expect(host.textContent).toContain("Todavía sin fragmentos");
    // An empty voice has nothing to join: its one action is removing it
    expect(host.querySelector('[aria-label="Unir Voz 5 con otra voz"]')).toBeNull();
    await click(host.querySelector('[aria-label="Quitar Voz 5"]')!);
    expect(acts.remove).toHaveBeenCalledWith("SPEAKER_04");
    // A voice with fragments can only be joined, never removed
    expect(host.querySelector('[aria-label="Quitar Ana"]')).toBeNull();
    expect(host.querySelector('[aria-label="Unir Ana con otra voz"]')).not.toBeNull();
  });

  it("lists joined voices with a way back", async () => {
    const acts = actions();
    render(
      makeResult({
        speaker_merges: [{ from: "SPEAKER_02", into: "SPEAKER_00", name: "Beto", segment_ids: [5] }],
      }),
      acts
    );
    expect(host.textContent).toContain("Beto se unió a Ana");
    await click(byText("Separar de nuevo")!);
    expect(acts.undoMerge).toHaveBeenCalledWith("SPEAKER_02");
  });

  it("lets a transcript without separated voices start separating them by hand", async () => {
    const acts = actions();
    render(makeResult({ speakers: [], speaker_names: {}, segments: [] }), acts);
    expect(host.textContent).toContain("todo lo dicho hasta ahora queda en Voz 1");
    await click(byText("Agregar voz")!);
    expect(acts.create).toHaveBeenCalled();
  });
});
