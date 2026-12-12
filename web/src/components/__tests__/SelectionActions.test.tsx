// @vitest-environment jsdom
import React, { useRef } from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SegmentItem } from "../../api/client";
import { SelectionActions } from "../SelectionActions";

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
  window.getSelection()?.removeAllRanges();
});

const seg: SegmentItem = {
  id: 4,
  source_segment_id: 4,
  start: 0,
  end: 3,
  speaker: "SPEAKER_00",
  text: " sí claro y vos",
  translated_text: "yes sure and you",
  flags: [],
  words: ["sí", "claro", "y", "vos"].map((w, i) => ({ start: i, end: i + 0.8, word: ` ${w}`, probability: 1 })),
};

const seg2: SegmentItem = {
  id: 5,
  source_segment_id: 5,
  start: 4,
  end: 6,
  speaker: "SPEAKER_01",
  text: " bien gracias",
  translated_text: null,
  flags: [],
  words: ["bien", "gracias"].map((w, i) => ({ start: 4 + i, end: 4.8 + i, word: ` ${w}`, probability: 1 })),
};

function Harness(props: {
  onCorrect: () => Promise<void>;
  onCorrectMany: () => Promise<void>;
  onAssign: () => Promise<void>;
  onCreateSpeaker: () => Promise<string>;
}) {
  const scope = useRef<HTMLDivElement>(null);
  return (
    <div ref={scope}>
      <p>
        <span data-sel-seg="4" data-sel-layer="original">
          {seg.words!.map((w, i) => (
            <React.Fragment key={i}>
              {i > 0 ? " " : ""}
              <span>{w.word.trim()}</span>
            </React.Fragment>
          ))}
        </span>
      </p>
      <p>
        <span data-sel-seg="5" data-sel-layer="original">
          <span>bien</span> <span>gracias</span>
        </span>
      </p>
      <SelectionActions
        scopeRef={scope}
        enabled
        segById={(id) => (id === 4 ? seg : id === 5 ? seg2 : null)}
        speakers={[
          { id: "SPEAKER_00", label: "Ana", dotClass: "" },
          { id: "SPEAKER_01", label: "Beto", dotClass: "" },
        ]}
        originalLangName="Español"
        {...props}
      />
    </div>
  );
}

async function selectWords(fromIdx: number, toIdx: number) {
  const words = host.querySelectorAll('[data-sel-seg="4"] > span');
  const r = document.createRange();
  r.setStart(words[fromIdx].firstChild!, 0);
  r.setEnd(words[toIdx].firstChild!, words[toIdx].textContent!.length);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  await settleSelection();
}

/** The bar follows the selection on the next animation frame: wait for it instead of a fixed delay. */
async function settleSelection() {
  await act(async () => {
    document.dispatchEvent(new Event("selectionchange"));
  });
  for (let i = 0; i < 100 && !host.querySelector('[role="toolbar"], [role="status"]'); i++) {
    await act(async () => {
      await new Promise((res) => setTimeout(res, 10));
    });
  }
}

const button = (text: string) =>
  Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;

function render() {
  const props = {
    onCorrect: vi.fn().mockResolvedValue(undefined),
    onCorrectMany: vi.fn().mockResolvedValue(undefined),
    onAssign: vi.fn().mockResolvedValue(undefined),
    onCreateSpeaker: vi.fn().mockResolvedValue("SPEAKER_02"),
  };
  act(() => root.render(<Harness {...props} />));
  return props;
}

describe("SelectionActions", () => {
  it("offers both actions for words inside one fragment and corrects only them", async () => {
    const props = render();
    await selectWords(1, 2);
    expect(host.querySelector('[role="toolbar"]')?.textContent).toContain("2 palabras");
    await act(async () => button("Corregir")!.click());
    const input = host.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    expect(input.value).toBe("claro y");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "claro que sí y");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Guardar")!.click());
    expect(props.onCorrect).toHaveBeenCalledWith(
      expect.objectContaining({ segId: 4, layer: "original", range: { from: 1, to: 2 } }),
      "claro que sí y"
    );
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it("gives the selected words to another voice, or to a new one", async () => {
    const props = render();
    await selectWords(3, 3);
    await act(async () => button("Lo dice…")!.click());
    expect(host.textContent).toContain("«vos» lo dice");
    // The voice that already says it is shown but cannot be picked
    expect(button("Anaya lo dice")?.disabled).toBe(true);
    await act(async () => button("Beto")!.click());
    expect(props.onAssign).toHaveBeenCalledWith(expect.objectContaining({ range: { from: 3, to: 3 } }), "SPEAKER_01");

    await selectWords(0, 1);
    await act(async () => button("Lo dice…")!.click());
    await act(async () => button("Nueva voz…")!.click());
    await act(async () => button("Crear")!.click());
    expect(props.onCreateSpeaker).toHaveBeenCalled();
    expect(props.onAssign).toHaveBeenLastCalledWith(expect.objectContaining({ range: { from: 0, to: 1 } }), "SPEAKER_02");
  });

  it("corrects a selection across fragments with one field per fragment", async () => {
    const props = render();
    const first = host.querySelectorAll('[data-sel-seg="4"] > span');
    const second = host.querySelectorAll('[data-sel-seg="5"] > span');
    const r = document.createRange();
    r.setStart(first[2].firstChild!, 0); // "y vos" …
    r.setEnd(second[0].firstChild!, 4); // … "bien"
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    await settleSelection();
    const bar = host.querySelector('[role="toolbar"]')!;
    expect(bar.textContent).toContain("2 fragmentos");
    expect(bar.textContent).not.toContain("Lo dice");
    await act(async () => button("Corregir")!.click());
    const fields = Array.from(host.querySelectorAll<HTMLTextAreaElement>('[role="dialog"] textarea'));
    expect(fields.map((f) => f.value)).toEqual(["y vos", "bien"]);
    expect(host.querySelector('[role="dialog"]')!.textContent).toContain("Beto");
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      setter.call(fields[1], "muy bien");
      fields[1].dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Guardar todo")!.click());
    // Only the fragment that changed is sent
    expect(props.onCorrectMany).toHaveBeenCalledWith([
      { part: { segId: 5, layer: "original", range: { from: 0, to: 0 } }, text: "muy bien" },
    ]);
  });
});
