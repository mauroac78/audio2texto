// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Audio2TextClient, JobSummary } from "../../api/client";
import { JobsDashboardView } from "../JobsDashboardView";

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

const job = (overrides: Partial<JobSummary>): JobSummary =>
  ({
    id: "j1",
    status: "queued",
    stage: null,
    progress_pct: 0,
    original_filename: "reunion.wav",
    media_type: "audio",
    created_at: "2026-12-10T10:00:00Z",
    updated_at: "2026-12-10T10:00:00Z",
    is_favorite: false,
    ...overrides,
  }) as JobSummary;

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

const button = (text: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>("button, [role=radio]")).find((b) =>
    (b.textContent ?? "").trim().startsWith(text)
  ) as HTMLButtonElement | undefined;

async function click(text: string) {
  const b = button(text);
  if (!b) throw new Error(`no button "${text}" in: ${host.textContent}`);
  act(() => b.click());
  await flush();
}

async function show(item: JobSummary, opts: { isAdmin?: boolean; queuePaused?: boolean } = {}) {
  const client = {
    listJobs: vi.fn(async () => ({ items: [item], total: 1, queue_paused: opts.queuePaused ?? false })),
    pauseJob: vi.fn(async () => item),
    resumeJob: vi.fn(async () => item),
    listKeys: vi.fn(async () => ({
      items: [
        { id: "me", label: "jefa", key_prefix: "a2t_aaaa", is_active: true, is_current: true },
        { id: "k1", label: "ana", key_prefix: "a2t_bbbb", is_active: true, is_current: false },
        { id: "k2", label: "ana", key_prefix: "a2t_cccc", is_active: false, is_current: false },
      ],
    })),
    setQueuePaused: vi.fn(async (paused: boolean) => ({ queue_paused: paused })),
  };
  const onQueuePausedChange = vi.fn();
  act(() =>
    root.render(
      <JobsDashboardView
        client={client as unknown as Audio2TextClient}
        selectedJobId={null}
        onOpenJobInEditor={vi.fn()}
        onOpenMetrics={vi.fn()}
        onNewTranscription={vi.fn()}
        refreshSignal={0}
        isAdmin={opts.isAdmin}
        onQueuePausedChange={onQueuePausedChange}
      />
    )
  );
  await flush();
  return { client, onQueuePausedChange };
}

describe("JobsDashboardView pause and resume", () => {
  it("pauses a queued job at once", async () => {
    const { client } = await show(job({ status: "queued" }));
    await click("Pausar");
    expect(client.pauseJob).toHaveBeenCalledWith("j1");
  });

  it("warns that a running job redoes the current stage, and pauses it only when confirmed", async () => {
    const { client } = await show(job({ status: "running", progress_pct: 60 }));
    await click("Pausar");
    expect(client.pauseJob).not.toHaveBeenCalled();
    const dialog = host.querySelector("[role=alertdialog]")!;
    expect(dialog.textContent).toContain("Se detiene ahora. Al reanudar se conservan las etapas ya terminadas y se rehace la que estaba en curso.");
    const confirm = Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Pausar")!;
    act(() => confirm.click());
    await flush();
    expect(client.pauseJob).toHaveBeenCalledWith("j1");
    expect(host.querySelector("[role=alertdialog]")).toBeNull();
  });

  it("shows a held job as paused and resumes it", async () => {
    const { client } = await show(job({ status: "queued", is_paused: true }));
    expect(host.textContent).toContain("En pausa");
    expect(host.textContent).not.toContain("esperando turno");
    expect(button("Pausar")).toBeUndefined();
    await click("Reanudar");
    expect(client.resumeJob).toHaveBeenCalledWith("j1");
  });

  it("offers neither on a job that ended", async () => {
    await show(job({ status: "completed" }));
    expect(button("Pausar")).toBeUndefined();
    expect(button("Reanudar")).toBeUndefined();
  });
});

describe("JobsDashboardView for the administrator", () => {
  it("filters by user, telling apart two with the same name", async () => {
    const { client } = await show(job({ owner_label: "ana" }), { isAdmin: true });
    const select = host.querySelector<HTMLSelectElement>("#jobs-owner")!;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      "Todos",
      "Mías (jefa)",
      "ana · a2t_bbbb…",
      "ana · a2t_cccc… (anulada)",
    ]);
    const choose = async (value: string) => {
      act(() => {
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await flush();
    };
    await choose("k2");
    expect(client.listJobs).toHaveBeenLastCalledWith(expect.objectContaining({ mine: false, ownerId: "k2" }));
    await choose("mine");
    expect(client.listJobs).toHaveBeenLastCalledWith(expect.objectContaining({ mine: true, ownerId: undefined }));
    await choose("all");
    expect(client.listJobs).toHaveBeenLastCalledWith(expect.objectContaining({ mine: false, ownerId: undefined }));
  });

  it("shows whose each job is and pauses the queue", async () => {
    const { client, onQueuePausedChange } = await show(job({ owner_label: "ana" }), { isAdmin: true });
    expect(host.textContent).toContain("ana");
    expect(client.listJobs).toHaveBeenLastCalledWith(expect.objectContaining({ mine: false }));
    await click("Pausar procesamiento");
    expect(client.setQueuePaused).toHaveBeenCalledWith(true);
    expect(onQueuePausedChange).toHaveBeenLastCalledWith(false); // what the list said after the change
  });

  it("names the jobs whose key no longer exists", async () => {
    await show(job({ owner_label: null }), { isAdmin: true });
    expect(host.textContent).toContain("Sin dueño");
  });

  it("is not offered to users", async () => {
    const { client } = await show(job({}));
    expect(host.querySelector("#jobs-owner")).toBeNull();
    expect(client.listKeys).not.toHaveBeenCalled();
    expect(button("Pausar procesamiento")).toBeUndefined();
    expect(host.textContent).not.toContain("Sin dueño");
  });

  it("does not offer to pause a queue that is already paused", async () => {
    const { onQueuePausedChange } = await show(job({}), { isAdmin: true, queuePaused: true });
    expect(onQueuePausedChange).toHaveBeenLastCalledWith(true);
    expect(button("Pausar procesamiento")).toBeUndefined();
  });
});

describe("JobsDashboardView automatic refresh", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops asking when the view closes while a request is on its way", async () => {
    const { client } = await show(job({ status: "running", progress_pct: 5 }));
    vi.useFakeTimers();
    act(() => root.unmount());
    root = createRoot(host);
    const response = { items: [job({ status: "running", progress_pct: 5 })], total: 1, queue_paused: false };
    act(() =>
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
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    let answer: (r: typeof response) => void = () => {};
    client.listJobs.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const before = client.listJobs.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(client.listJobs.mock.calls.length).toBe(before + 1); // it does refresh while open

    act(() => root.unmount());
    answer(response);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(client.listJobs.mock.calls.length).toBe(before + 1);
    root = createRoot(host);
  });
});
