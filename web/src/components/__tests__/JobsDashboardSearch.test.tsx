// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Audio2TextClient, JobSummary } from "../../api/client";
import { JobsDashboardView } from "../JobsDashboardView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MATCHES = [
  { segment_id: 4, start: 760, text: "Vimos la Reunión del presupuesto." },
  { segment_id: 9, start: 905, text: "Otra reunión." },
];
const job = (id: string, name: string, extra: object = {}) =>
  ({
    id, status: "completed", stage: null, progress_pct: 100, original_filename: name, media_type: "audio",
    created_at: "2026-12-10T10:00:00Z", updated_at: "2026-12-10T10:00:00Z", is_favorite: false, ...extra,
  }) as unknown as JobSummary;

let host: HTMLDivElement;
let root: Root;
const listJobs = vi.fn();
const onOpen = vi.fn();
const wait = (ms: number) => act(async () => new Promise((r) => setTimeout(r, ms)));

beforeEach(async () => {
  listJobs.mockReset();
  onOpen.mockReset();
  listJobs.mockImplementation(async ({ q }: { q?: string }) =>
    q
      ? { items: [job("a", "acta.wav", { matches: MATCHES, match_count: 5 })], total: 1 }
      : { items: [job("a", "acta.wav"), job("b", "otra.wav")], total: 2 }
  );
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <JobsDashboardView
        client={{ listJobs } as unknown as Audio2TextClient}
        selectedJobId={null}
        onOpenJobInEditor={onOpen}
        onOpenMetrics={vi.fn()}
        onNewTranscription={vi.fn()}
        refreshSignal={0}
      />
    )
  );
  await wait(0);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function type(value: string) {
  const input = host.querySelector("#jobs-search") as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("JobsDashboardView: searching what was said", () => {
  it("asks once the person stops typing, and shows when it is said with the words marked", async () => {
    const before = listJobs.mock.calls.length;
    type("reu");
    type("reunion");
    await wait(400);
    expect(listJobs.mock.calls.slice(before).map(([p]) => p.q)).toEqual(["reunion"]);
    const found = host.querySelector('ul[aria-label="Dónde se dice en acta.wav"]') as HTMLElement;
    expect(found.textContent).toContain("12:40");
    expect(Array.from(found.querySelectorAll("mark")).map((m) => m.textContent)).toEqual(["Reunión", "reunión"]);
    expect(host.textContent).toContain("Y 3 momentos más.");
  });

  it("opens the recording at that moment, and from the name at the beginning", async () => {
    type("reunion");
    await wait(400);
    act(() => (host.querySelector('ul[aria-label^="Dónde"] button') as HTMLButtonElement).click());
    expect(onOpen).toHaveBeenLastCalledWith("a", MATCHES[0]);
    act(() => (host.querySelector("[data-job-name]") as HTMLButtonElement).click());
    expect(onOpen).toHaveBeenLastCalledWith("a");
  });

  it("does not let a slow answer cover the results of a newer search", async () => {
    let answerOld: (v: unknown) => void = () => undefined;
    listJobs.mockImplementationOnce(() => new Promise((r) => (answerOld = r)));
    type("vieja");
    await wait(350);
    type("reunion");
    await wait(400);
    await act(async () => answerOld({ items: [job("z", "vieja.wav")], total: 1 }));
    expect(host.textContent).toContain("acta.wav");
    expect(host.textContent).not.toContain("vieja.wav");
  });
});
