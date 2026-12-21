// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Audio2TextClient, JobSummary, SystemStatus } from "../../api/client";
import { JobsDashboardView } from "../JobsDashboardView";
import { TranslateDialog } from "../TranslateDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAIRS = [
  { source: "es", target: "en" },
  { source: "es", target: "fr" },
  { source: "es", target: "de", pivot: true },
  { source: "en", target: "es" },
];
const CAPS = {
  translation_pairs: PAIRS,
  translators: [
    { id: "hymt3", pairs: PAIRS },
    { id: "argos", pairs: PAIRS },
  ],
  default_translator: "hymt3",
} as unknown as SystemStatus["capabilities"];

const job = (id: string, name: string, extra: object = {}) =>
  ({
    id, status: "completed", stage: null, progress_pct: 100, original_filename: name, media_type: "audio",
    detected_language: "es", created_at: "2026-12-10T10:00:00Z", updated_at: "2026-12-10T10:00:00Z",
    is_favorite: false, ...extra,
  }) as unknown as JobSummary;

let host: HTMLDivElement;
let root: Root;
const wait = (ms = 0) => act(async () => new Promise((r) => setTimeout(r, ms)));
const byText = (text: string, selector = "button") =>
  Array.from(document.querySelectorAll<HTMLElement>(selector)).find((el) => el.textContent?.trim() === text);
const select = (id: string) => document.getElementById(id) as HTMLSelectElement;
const choose = (id: string, value: string) =>
  act(() => {
    const el = select(id);
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });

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

describe("TranslateDialog", () => {
  const render = async (props: Partial<React.ComponentProps<typeof TranslateDialog>> = {}) => {
    const onTranslate = vi.fn(async () => undefined);
    await act(async () =>
      root.render(
        <TranslateDialog
          open
          sourceLanguage="es"
          currentTranslation={null}
          capabilities={CAPS}
          onClose={vi.fn()}
          onTranslate={onTranslate}
          {...props}
        />
      )
    );
    return onTranslate;
  };

  it("offers the languages of the recording's own pairs, English first, and the translator", async () => {
    const onTranslate = await render();
    expect(document.body.textContent).toContain("No hace falta volver a subir el audio");
    const options = Array.from(select("translate-to").options).map((o) => o.value);
    expect(options.sort()).toEqual(["de", "en", "fr"]); // not Spanish, nor English as a source
    expect(select("translate-to").value).toBe("en");
    expect(Array.from(select("translate-to").options).find((o) => o.value === "de")?.textContent).toContain(
      "pasando por inglés"
    );
    expect(select("translate-with").value).toBe("hymt3");

    await choose("translate-to", "fr");
    await choose("translate-with", "argos");
    await act(async () => byText("Traducir")!.click());
    expect(onTranslate).toHaveBeenCalledWith("fr", "argos");
  });

  it("warns that a new translation replaces the one it has", async () => {
    await render({ currentTranslation: "en" });
    expect(document.body.textContent).toContain("Traducir a otro idioma");
    expect(document.body.textContent).toContain("Reemplaza la traducción al inglés");
    expect(select("translate-to").value).not.toBe("en");
  });

  it("shows why the server said no, and lets you try again", async () => {
    const onTranslate = await render({
      onTranslate: vi.fn(async () => {
        throw new Error("No hay traducción instalada entre esos dos idiomas.");
      }),
    });
    await act(async () => byText("Traducir")!.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("No hay traducción instalada");
    expect((byText("Traducir") as HTMLButtonElement).disabled).toBe(false);
    expect(onTranslate).not.toHaveBeenCalled();
  });

  it("says so when nothing can translate that language", async () => {
    await render({ sourceLanguage: "ja" });
    expect(select("translate-to")).toBeNull();
    expect(document.body.textContent).toContain("no tiene un traductor instalado para el japonés");
  });
});

describe("JobsDashboardView: translate later", () => {
  it("translates a finished transcript from its menu and shows it waiting", async () => {
    let translating = false;
    const listJobs = vi.fn(async () => ({
      items: [
        translating
          ? job("a", "acta.wav", { status: "queued", progress_pct: 0, translating_to: "en" })
          : job("a", "acta.wav"),
        job("b", "fallida.wav", { status: "failed" }),
      ],
      total: 2,
    }));
    const translateJob = vi.fn(async () => {
      translating = true;
      return job("a", "acta.wav", { status: "queued", translating_to: "en" });
    });
    await act(async () =>
      root.render(
        <JobsDashboardView
          client={{ listJobs, translateJob } as unknown as Audio2TextClient}
          selectedJobId={null}
          onOpenJobInEditor={vi.fn()}
          onOpenMetrics={vi.fn()}
          onNewTranscription={vi.fn()}
          refreshSignal={0}
          capabilities={CAPS}
        />
      )
    );
    await wait();

    const menuFor = async (name: string) => {
      await act(async () =>
        document.querySelector<HTMLButtonElement>(`button[aria-label="Más acciones para ${name}"]`)!.click()
      );
      return Array.from(document.querySelectorAll('[role="menuitem"]')).map((m) => m.textContent?.trim());
    };
    expect(await menuFor("fallida.wav")).not.toContain("Traducir…");
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(await menuFor("acta.wav")).toContain("Traducir…");
    await act(async () => byText("Traducir…", '[role="menuitem"]')!.click());
    await act(async () => byText("Traducir")!.click());
    await wait();

    expect(translateJob).toHaveBeenCalledWith("a", "en", "hymt3");
    expect(document.body.textContent).toContain("En cola para traducir al inglés");
    expect(document.getElementById("translate-to")).toBeNull(); // the dialog closed
  });
});
