// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Audio2TextClient, JobSummary } from "../../api/client";
import { JobsDashboardView } from "../JobsDashboardView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BRIEF = "Entrevista sobre un documental filmado en Rosario.";

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const job = (id: string, name: string, summary_brief: string | null) =>
    ({
      id,
      status: "completed",
      stage: null,
      progress_pct: 100,
      original_filename: name,
      media_type: "audio",
      created_at: "2026-12-10T10:00:00Z",
      updated_at: "2026-12-10T10:00:00Z",
      is_favorite: false,
      summary_brief,
    }) as unknown as JobSummary;
  const items = [job("a", "entrevista.wav", BRIEF), job("b", "otra.wav", null)];
  const client = { listJobs: vi.fn(async () => ({ items, total: 2, queue_paused: false })) };
  await act(async () =>
    root.render(
      <JobsDashboardView
        client={client as unknown as Audio2TextClient}
        selectedJobId={null}
        onOpenJobInEditor={vi.fn()}
        onOpenMetrics={vi.fn()}
        onNewTranscription={vi.fn()}
        refreshSignal={0}
      />
    )
  );
  await act(async () => new Promise((r) => setTimeout(r, 0)));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const row = (name: string) =>
  Array.from(host.querySelectorAll("li")).find((li) => li.textContent?.includes(name)) as HTMLLIElement;
const card = () => host.querySelector("[data-job-brief]");

/** React builds pointerenter/leave from pointerover/out. */
async function pointer(type: "pointerover" | "pointerout", el: Element, pointerType = "mouse") {
  const event = new MouseEvent(type, { bubbles: true, relatedTarget: document.body });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  await act(async () => {
    el.dispatchEvent(event);
    await new Promise((r) => setTimeout(r, 400));
  });
}

describe("JobsDashboardView: what each recording is about", () => {
  it("marks only the ones with a summary, and ties the description to the name", () => {
    expect(row("entrevista.wav").textContent).toContain("Con resumen");
    expect(row("otra.wav").textContent).not.toContain("Con resumen");
    const name = row("entrevista.wav").querySelector("[data-job-name]") as HTMLElement;
    expect(document.getElementById(name.getAttribute("aria-describedby") ?? "")?.textContent).toBe(BRIEF);
  });

  it("shows it when the mouse rests on the row, and puts it away on leaving or with Escape", async () => {
    expect(card()).toBeNull();
    await pointer("pointerover", row("entrevista.wav"));
    expect(card()?.textContent).toContain(BRIEF);
    await pointer("pointerout", row("entrevista.wav"));
    expect(card()).toBeNull();

    await pointer("pointerover", row("entrevista.wav"));
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(card()).toBeNull();
  });

  it("does nothing without a summary, nor with a finger", async () => {
    await pointer("pointerover", row("otra.wav"));
    expect(card()).toBeNull();
    await pointer("pointerover", row("entrevista.wav"), "touch");
    expect(card()).toBeNull();
  });
});
