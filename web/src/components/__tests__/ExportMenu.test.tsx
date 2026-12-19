// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Audio2TextClient, JobResult, SegmentItem } from "../../api/client";
import { buildCopyText, ExportMenu, ExportSummary } from "../ExportMenu";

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

function seg(id: number, text: string, speaker: string, translated: string | null = null): SegmentItem {
  return { id, source_segment_id: id, start: id * 4, end: id * 4 + 3, speaker, text, translated_text: translated, flags: [] };
}

function makeResult(segments: SegmentItem[], translated = false): JobResult {
  return {
    segments,
    full_text: segments.map((s) => s.text).join(" "),
    translated_to: translated ? "en" : null,
    translated_full_text: translated ? segments.map((s) => s.translated_text ?? "").join(" ") : null,
    detected_language: "es",
    speakers: [
      { id: "SPEAKER_00", total_speech_seconds: 3 },
      { id: "SPEAKER_01", total_speech_seconds: 3 },
    ],
    speaker_names: { SPEAKER_00: "Ana" },
  } as unknown as JobResult;
}

function open(result: JobResult, props: { viewingBoth?: boolean; summary?: ExportSummary; onReview?: () => void } = {}) {
  act(() => {
    root.render(<ExportMenu client={{} as Audio2TextClient} jobId="j1" result={result} {...props} />);
  });
  const trigger = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Exportar"))!;
  act(() => trigger.click());
}

describe("buildCopyText", () => {
  it("copies only the fragments it is given, grouped by voice", () => {
    const text = buildCopyText(makeResult([seg(0, "Hola", "SPEAKER_00"), seg(1, "Chau", "SPEAKER_01")]), "original", true);
    expect(text).toMatch(/^\[Ana\] Hola\n\n\[.+\] Chau$/);
  });
});

describe("ExportMenu", () => {
  it("says what the file carries and what is still pending", () => {
    const onReview = vi.fn();
    open(makeResult([seg(0, "Hola", "SPEAKER_00")]), { summary: { edited: 3, toReview: 1, untranslated: 0 }, onReview });
    expect(host.textContent).toContain("Incluye tus 3 correcciones a mano.");
    expect(host.textContent).toContain("1 fragmento sigue para revisar.");
    const go = [...host.querySelectorAll("button")].find((b) => b.textContent === "Ir a revisar")!;
    act(() => go.click());
    expect(onReview).toHaveBeenCalledOnce();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it("warns about parts without translation only when exporting the translation", () => {
    const result = makeResult([seg(0, "Hola", "SPEAKER_00", "Hello")], true);
    open(result, { summary: { edited: 0, toReview: 0, untranslated: 2 } });
    expect(host.textContent).not.toContain("no tienen traducción");
    act(() => root.unmount());
    root = createRoot(host);
    act(() => {
      root.render(
        <ExportMenu
          client={{} as Audio2TextClient}
          jobId="j1"
          result={result}
          defaultVariant="translated"
          summary={{ edited: 0, toReview: 0, untranslated: 2 }}
        />
      );
    });
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Exportar"))!.click());
    expect(host.textContent).toContain("2 partes no tienen traducción y no van a aparecer.");
  });

  it("tells that the file carries one language when the editor shows both", () => {
    open(makeResult([seg(0, "Hola", "SPEAKER_00", "Hello")], true), { viewingBoth: true });
    expect(host.textContent).toContain("Estás viendo los dos: el archivo lleva uno solo.");
  });

  it("shows no summary when there is nothing to say", () => {
    open(makeResult([seg(0, "Hola", "SPEAKER_00")]), { summary: { edited: 0, toReview: 0, untranslated: 0 } });
    expect(host.textContent).not.toContain("Incluye");
    expect(host.textContent).not.toContain("para revisar");
  });

  it("offers to start the Word document with the summary, and only there", async () => {
    const exportBlob = vi.fn(async () => ({ blob: new Blob(), filename: "a.docx" }));
    const render = (hasSummary: boolean) =>
      act(() =>
        root.render(
          <ExportMenu
            client={{ exportBlob } as unknown as Audio2TextClient}
            jobId="j1"
            result={makeResult([seg(0, "Hola", "SPEAKER_00")])}
            hasSummary={hasSummary}
          />
        )
      );
    render(true);
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Exportar"))!.click());
    expect(host.textContent).not.toContain("Empezar con el resumen");
    act(() => (host.querySelector('input[value="docx"]') as HTMLInputElement).click());
    const box = [...host.querySelectorAll("label")].find((l) => l.textContent === "Empezar con el resumen")!;
    act(() => box.querySelector("input")!.click());
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Descargar")!.click());
    expect(exportBlob).toHaveBeenCalledWith("j1", "docx", "original", true, false);
    render(false);
    expect(host.textContent).not.toContain("Empezar con el resumen");
  });
});
