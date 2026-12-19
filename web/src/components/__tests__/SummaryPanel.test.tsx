// @vitest-environment jsdom
import React, { useState } from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, Audio2TextClient, SummaryResponse, TranscriptSummary } from "../../api/client";
import { DEFAULT_REQUEST, parseAnswer, summaryAsText, useSummary } from "../../lib/summary";
import { SummaryPanel } from "../SummaryPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SUMMARY: TranscriptSummary = {
  brief: "Reunión de presupuesto.",
  overview: "Se habló del presupuesto.",
  points: [{ text: "Hay que bajar costos", start: 760.4 }],
  actions: [
    { text: "Mandar el informe", owner: "Ana", due: "el viernes", start: 3725 },
    { text: "Revisar los números", owner: null, due: null, start: null },
  ],
  provider: "DeepSeek",
  model: "deepseek-flash",
  created_at: "2026-12-19T12:00:00+00:00",
};

let host: HTMLDivElement;
let root: Root;
let getSummary: ReturnType<typeof vi.fn>;
let createSummary: ReturnType<typeof vi.fn>;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  getSummary = vi.fn(async (): Promise<SummaryResponse> => ({ summary: null, stale: false }));
  createSummary = vi.fn(async (): Promise<SummaryResponse> => ({ summary: SUMMARY, stale: false }));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const onSeek = vi.fn();

function Harness({ canPlay = true }: { canPlay?: boolean }) {
  const [open, setOpen] = useState(true);
  const [revision, setRevision] = useState(1);
  const [client] = useState(() => ({ getSummary, createSummary }) as unknown as Audio2TextClient);
  const { state, load, generate, request, setRequest } = useSummary(client, "job-1", open, revision);
  return (
    <>
      <button onClick={() => setOpen((v) => !v)}>alternar</button>
      <button onClick={() => setRevision((v) => v + 1)}>corregir</button>
      {open && (
        <SummaryPanel
          state={state}
          provider="DeepSeek"
          title="reunion.mp3"
          request={request}
          onRequestChange={setRequest}
          onGenerate={(force) => void generate(force)}
          onReload={() => void load()}
          onSeek={canPlay ? onSeek : undefined}
        />
      )}
    </>
  );
}

const button = (label: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
const mount = () => act(async () => root.render(<Harness />));
const click = (label: string) => act(async () => button(label).click());

const box = () => host.querySelector("textarea") as HTMLTextAreaElement;
const write = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), text);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("SummaryPanel", () => {
  it("says where the text goes and sends nothing until «Resumir»", async () => {
    createSummary.mockImplementation(
      () => new Promise<SummaryResponse>((r) => setTimeout(() => r({ summary: SUMMARY, stale: false }), 20))
    );
    await mount();
    expect(host.textContent).toContain("y tu pedido se mandan a DeepSeek");
    expect(host.textContent).toContain("El audio no se manda");
    expect(createSummary).not.toHaveBeenCalled();

    await click("Resumir");
    expect(createSummary).toHaveBeenCalledWith("job-1", DEFAULT_REQUEST, false);
    await act(async () => new Promise((r) => setTimeout(r, 60)));
    expect(host.textContent).toContain("Se habló del presupuesto.");
    expect(host.textContent).toContain("Hay que bajar costos");
    expect(host.textContent).toContain("Ana · el viernes");
    expect(document.activeElement?.id).toBe("summary-heading");
  });

  it("asks for what is written in the box, and shows the answer with minutes that play", async () => {
    createSummary.mockResolvedValue({
      summary: { ...SUMMARY, actions: [], request: "Un correo", answer: "Hola a todos:\n- [12:40] Bajar costos" },
      stale: false,
    });
    await mount();
    expect(box().value).toBe(DEFAULT_REQUEST);
    await write("  Un correo ");
    await click("Resumir");
    expect(createSummary).toHaveBeenCalledWith("job-1", "Un correo", false);
    expect(host.textContent).toContain("Lo que pediste");
    expect(host.textContent).toContain("Hola a todos:");
    expect(host.textContent).not.toContain("Tareas y acuerdos");
    const minutes = Array.from(host.querySelectorAll("button")).filter((b) => b.textContent === "12:40");
    await act(async () => minutes[1].click());
    expect(onSeek).toHaveBeenLastCalledWith(760);
  });

  it("opens the saved one, and «Pedir otra cosa» replaces it", async () => {
    getSummary.mockResolvedValue({ summary: { ...SUMMARY, request: "", answer: null }, stale: false });
    await mount();
    expect(box()).toBeNull();
    await click("Pedir otra cosa");
    expect(box().value).toBe(""); // nothing was asked the last time: the tasks do not come back by themselves
    expect(document.activeElement).toBe(box());
    await write("algo");
    await click("Cancelar");
    await click("Pedir otra cosa");
    expect(box().value).toBe("");
    await write("Las preguntas");
    let finish: (r: SummaryResponse) => void = () => undefined;
    createSummary.mockImplementation(() => new Promise<SummaryResponse>((resolve) => (finish = resolve)));
    await click("Rehacer");
    await act(async () => finish({ summary: SUMMARY, stale: false }));
    expect(createSummary).toHaveBeenCalledWith("job-1", "Las preguntas", true);
    expect(box()).toBeNull();
  });

  it("plays from the minute of a point, only when there is audio", async () => {
    getSummary.mockResolvedValue({ summary: SUMMARY, stale: false });
    await mount();
    await click("12:40");
    expect(onSeek).toHaveBeenCalledWith(760.4);
    expect(host.textContent).toContain("Revisar los números");

    await act(async () => root.render(<Harness canPlay={false} />));
    expect(button("12:40")).toBeUndefined();
    expect(host.textContent).toContain("12:40");
  });

  it("says when the text changed after it", async () => {
    getSummary.mockResolvedValue({ summary: SUMMARY, stale: true });
    await mount();
    expect(host.textContent).toContain("La transcripción cambió después de este resumen.");
    await click("Actualizar el resumen");
    expect(createSummary).toHaveBeenCalledWith("job-1", DEFAULT_REQUEST, false);
    expect(host.textContent).not.toContain("cambió después");
  });

  it("notices a correction made beside the open panel", async () => {
    getSummary.mockResolvedValueOnce({ summary: SUMMARY, stale: false });
    getSummary.mockResolvedValueOnce({ summary: SUMMARY, stale: true });
    await mount();
    expect(host.textContent).not.toContain("cambió después");
    await click("corregir");
    expect(host.textContent).toContain("cambió después");
  });

  it("keeps the saved summary and explains a failure in plain words", async () => {
    getSummary.mockResolvedValue({ summary: SUMMARY, stale: false });
    createSummary.mockRejectedValue(new ApiClientError(502, "SUMMARY_NO_BALANCE", "no balance"));
    await mount();
    await click("Pedir otra cosa");
    await write("Un pedido largo");
    await click("Rehacer");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("se quedó sin saldo");
    expect(box().value).toBe("Un pedido largo");
    expect(host.textContent).toContain("Se habló del presupuesto.");
  });

  it("keeps writing while the text is open, and is there when coming back", async () => {
    let finish: (r: SummaryResponse) => void = () => undefined;
    createSummary.mockImplementation(() => new Promise<SummaryResponse>((resolve) => (finish = resolve)));
    await mount();
    await click("Resumir");
    expect(host.textContent).toContain("Haciendo el resumen");
    await click("alternar");
    await click("alternar");
    expect(host.textContent).toContain("Haciendo el resumen");
    expect(getSummary).toHaveBeenCalledTimes(1);
    await act(async () => finish({ summary: SUMMARY, stale: false }));
    expect(host.textContent).toContain("Se habló del presupuesto.");
    expect(createSummary).toHaveBeenCalledTimes(1);
  });

  it("offers to try again when the saved one cannot be read", async () => {
    getSummary.mockRejectedValueOnce(new TypeError("red"));
    await mount();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(button("Resumir")).toBeUndefined();
    await click("Reintentar");
    expect(button("Resumir")).toBeDefined();
  });
});

describe("parseAnswer", () => {
  it("tells paragraphs, lists and minutes apart", () => {
    expect(parseAnswer("Hola:\nva [1:02:05] esto\n\n- [0:07] Uno\n\n- Dos [nota]\nChau")).toEqual([
      { list: false, lines: [["Hola:"], ["va", { start: 3725 }, "esto"]] },
      { list: true, lines: [[{ start: 7 }, "Uno"], ["Dos [nota]"]] },
      { list: false, lines: [["Chau"]] },
    ]);
  });
});

describe("summaryAsText", () => {
  it("includes what was asked", () => {
    const text = summaryAsText({ ...SUMMARY, points: [], actions: [], request: "¿Quién?", answer: "- [0:07] Ana" }, "a");
    expect(text).toBe("Resumen: a\n\nSe habló del presupuesto.\n\n¿Quién?\n- [0:07] Ana");
  });

  it("is ready to paste", () => {
    expect(summaryAsText(SUMMARY, "reunion.mp3")).toBe(
      "Resumen: reunion.mp3\n\nSe habló del presupuesto.\n\nPuntos principales\n- 12:40 · Hay que bajar costos\n\n" +
        "Tareas y acuerdos\n- 1:02:05 · Mandar el informe (Ana, el viernes)\n- Revisar los números"
    );
  });
});
