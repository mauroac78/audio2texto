// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, SegmentItem } from "../../api/client";
import { diffSegment, SegmentEditor } from "../SegmentEditor";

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

const segment: SegmentItem = {
  id: 7,
  source_segment_id: 7,
  start: 12,
  end: 15.5,
  speaker: "SPEAKER_00",
  text: " hola mundo cruel",
  translated_text: "hello cruel world",
  flags: [],
};

function render(props: Partial<React.ComponentProps<typeof SegmentEditor>> = {}) {
  const onSave = props.onSave ?? vi.fn().mockResolvedValue(undefined);
  const onCancel = props.onCancel ?? vi.fn();
  const onDiscard = props.onDiscard ?? vi.fn().mockResolvedValue(undefined);
  act(() => {
    root.render(
      <SegmentEditor
        segment={segment}
        showOriginal
        showTranslation={false}
        originalLabel="Texto en español"
        translationLabel="Traducción al inglés"
        speakers={[
          { id: "SPEAKER_00", label: "Laura", dotClass: "" },
          { id: "SPEAKER_01", label: "Carlos", dotClass: "" },
        ]}
        canListen
        onListen={vi.fn()}
        onSave={onSave}
        onDiscard={onDiscard}
        onCancel={onCancel}
        {...props}
      />
    );
  });
  return { onSave, onCancel, onDiscard };
}

const textareas = () => Array.from(host.querySelectorAll("textarea"));

function type(el: HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

const key = (el: Element, k: string, extra: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...extra }));
  });

describe("diffSegment", () => {
  it("only reports what really changed, ignoring spacing", () => {
    expect(diffSegment(segment, { text: "hola  mundo cruel ", translated: "hello cruel world", speaker: "SPEAKER_00" })).toEqual(
      {}
    );
    expect(diffSegment(segment, { text: "hola mundo", translated: "hello cruel world", speaker: "SPEAKER_01" })).toEqual({
      text: "hola mundo",
      speaker: "SPEAKER_01",
    });
  });
});

describe("SegmentEditor", () => {
  it("opens focused on the visible text and saves only the changes with Enter", async () => {
    const { onSave } = render();
    expect(textareas()).toHaveLength(1);
    const field = textareas()[0];
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("hola mundo cruel");
    type(field, "hola mundo bello");
    key(field, "Enter");
    await act(async () => {});
    expect(onSave).toHaveBeenCalledWith({ text: "hola mundo bello" });
  });

  it("tells that the translation will not follow when only the original is edited", () => {
    render();
    type(textareas()[0], "otra cosa");
    expect(host.textContent).toContain("La traducción no se actualiza sola");
  });

  it("edits both texts side by side when both are shown", () => {
    render({ showTranslation: true });
    expect(textareas()).toHaveLength(2);
    expect(host.textContent).toContain("Traducción al inglés");
  });

  it("cancels with Escape and closes an untouched form without saving", async () => {
    const { onCancel, onSave } = render();
    key(textareas()[0], "Escape");
    expect(onCancel).toHaveBeenCalledTimes(1);
    key(textareas()[0], "Enter");
    await act(async () => {});
    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("refuses an empty text and points to removing the fragment instead", () => {
    const { onSave } = render();
    type(textareas()[0], "   ");
    expect(host.textContent).toContain("Quitar fragmento");
    expect(textareas()[0].getAttribute("aria-invalid")).toBe("true");
    key(textareas()[0], "Enter");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps the draft and explains a failure, offering to copy it on a conflict", async () => {
    const onSave = vi.fn().mockRejectedValue(new ApiClientError(409, "RESULT_CONFLICT", "changed"));
    render({ onSave });
    type(textareas()[0], "mi corrección");
    key(textareas()[0], "Enter");
    await act(async () => {});
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("otra ventana");
    expect(host.textContent).toContain("Copiar mi corrección");
    expect(textareas()[0].value).toBe("mi corrección");
  });

  it("reassigns the speaker", async () => {
    const { onSave } = render();
    type(host.querySelector("select") as HTMLSelectElement, "SPEAKER_01");
    const save = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Guardar") as HTMLButtonElement;
    act(() => save.click());
    await act(async () => {});
    expect(onSave).toHaveBeenCalledWith({ speaker: "SPEAKER_01" });
  });
});

describe("SegmentEditor · Nueva voz…", () => {
  it("creates a voice from the speaker picker and selects it for this fragment", async () => {
    const onCreateSpeaker = vi.fn().mockResolvedValue("SPEAKER_02");
    const { onSave } = render({ onCreateSpeaker });
    const select = host.querySelector("select")!;
    expect(Array.from(select.options).map((o) => o.text)).toContain("Nueva voz…");
    type(select, "__new_voice__");
    const input = host.querySelector<HTMLInputElement>('input[placeholder="Nombre (opcional)"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "Marta");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      key(input, "Enter");
    });
    expect(onCreateSpeaker).toHaveBeenCalledWith("Marta");
    // Enter in the name field creates the voice; it does not save the fragment
    expect(onSave).not.toHaveBeenCalled();
    expect(host.querySelector('input[placeholder="Nombre (opcional)"]')).toBeNull();
    // The new voice is not in this test's static list, so the draft holds it until saved
    await act(async () => {
      key(textareas()[0], "Enter");
    });
    expect(onSave).toHaveBeenCalledWith({ speaker: "SPEAKER_02" });
  });

  it("hides the option when voices cannot be created", () => {
    render();
    const select = host.querySelector("select")!;
    expect(Array.from(select.options).map((o) => o.text)).not.toContain("Nueva voz…");
  });
});

// React builds onSelect from the document's selectionchange while the field has focus
function selectIn(area: HTMLTextAreaElement, start: number, end: number) {
  act(() => {
    area.focus();
    area.setSelectionRange(start, end);
    document.dispatchEvent(new Event("selectionchange"));
    area.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", shiftKey: true, bubbles: true }));
  });
}

describe("SegmentEditor · Lo dice… con teclado", () => {
  it("splits the fragment at the words selected in the text field", async () => {
    const onSplitSelection = vi.fn().mockResolvedValue(undefined);
    render({ onSplitSelection });
    const area = textareas()[0];
    selectIn(area, 5, 10); // "mundo"
    const group = host.querySelector('[role="group"][aria-label="Palabras seleccionadas"]')!;
    expect(group.textContent).toContain("«mundo» lo dice");
    const select = group.querySelector("select")!;
    expect(Array.from(select.options).map((o) => o.text)).toEqual(["Elegí la voz…", "Carlos"]);
    await act(async () => {
      type(select, "SPEAKER_01");
    });
    expect(onSplitSelection).toHaveBeenCalledWith({ from: 1, to: 1 }, "SPEAKER_01");
  });

  it("asks to save or cancel first when the text was changed", () => {
    render({ onSplitSelection: vi.fn() });
    const area = textareas()[0];
    type(area, "hola mundo feliz");
    selectIn(area, 0, 4);
    expect(host.textContent).toContain("Guardá o cancelá tus cambios");
    expect(host.querySelector('[role="group"][aria-label="Palabras seleccionadas"] select')).toBeNull();
  });
});
