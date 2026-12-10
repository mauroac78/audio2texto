// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobResult, SegmentItem } from "../../api/client";
import { KeyIdeasPanel } from "../KeyIdeasPanel";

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
});

function seg(id: number, start: number, text: string, speaker: string | null): SegmentItem {
  return { id, source_segment_id: id, start, end: start + 4, speaker, text, translated_text: null, flags: [] };
}

function makeResult(segments: SegmentItem[]): JobResult {
  return {
    segments,
    speakers: [{ id: "SPEAKER_00", total_speech_seconds: 8 }],
    speaker_names: { SPEAKER_00: "Ana" },
  } as unknown as JobResult;
}

function render(result: JobResult, onSelect = vi.fn(), canPlay = true) {
  act(() => {
    root.render(<KeyIdeasPanel result={result} canPlay={canPlay} activeTime={0} onSelect={onSelect} />);
  });
  return onSelect;
}

describe("KeyIdeasPanel", () => {
  it("lists ideas with timestamp and speaker name, and seeks on click", () => {
    const onSelect = render(
      makeResult([
        seg(1, 0, "Buenos días a todos comenzamos la revisión", "SPEAKER_00"),
        seg(2, 65, "Primer punto el procesamiento es privado", null),
      ])
    );
    expect(host.textContent).toContain("Ideas clave");
    expect(host.textContent).toContain("Fragmentos más representativos de la grabación. Hacé clic para escucharlos.");
    const cards = host.querySelectorAll<HTMLButtonElement>("button[data-key-idea]");
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain("Ana");
    expect(cards[1].textContent).toContain("1:05");
    expect(cards[1].textContent).not.toContain("SPEAKER");
    act(() => cards[1].click());
    expect(onSelect).toHaveBeenCalledWith(65);
  });

  it("shows the empty state when there is not enough text", () => {
    render(makeResult([seg(1, 0, "Sí.", "SPEAKER_00")]));
    expect(host.textContent).toContain("No hay suficiente texto para extraer ideas clave.");
  });

  it("shows the upcoming AI summary and audio summary cards, even without ideas", () => {
    render(makeResult([seg(1, 0, "Sí.", "SPEAKER_00")]));
    expect(host.textContent).toContain("Resumen con IA");
    expect(host.textContent).toContain(
      "Próximamente: resúmenes ejecutivos, minutas y capítulos generados en este equipo."
    );
    expect(host.textContent).toContain("Audio-resumen");
    expect(host.textContent).toContain("Próximamente: escuchá un resumen hablado de la grabación.");
    expect(host.querySelectorAll("button[data-key-idea]")).toHaveLength(0);
  });

  it("disables cards when there is no playback audio", () => {
    const onSelect = render(makeResult([seg(1, 0, "Buenos días a todos comenzamos la revisión", null)]), vi.fn(), false);
    const card = host.querySelector<HTMLButtonElement>("button[data-key-idea]")!;
    expect(card.disabled).toBe(true);
    act(() => card.click());
    expect(onSelect).not.toHaveBeenCalled();
  });
});
