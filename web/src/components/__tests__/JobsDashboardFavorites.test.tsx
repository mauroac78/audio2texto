// @vitest-environment jsdom
import React from "react";
import { act } from "react";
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

function job(overrides: Partial<JobSummary> = {}): JobSummary {
  return {
    id: "j1",
    status: "completed",
    stage: null,
    progress_pct: 100,
    original_filename: "reunion.wav",
    media_type: "audio",
    created_at: "2026-12-10T10:00:00Z",
    updated_at: "2026-12-10T10:00:00Z",
    is_favorite: false,
    ...overrides,
  } as JobSummary;
}

const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});

function starButton(): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
}

describe("JobsDashboardView favorites", () => {
  it("keeps the optimistic star when a poll returns stale data while the PATCH is in flight", async () => {
    let resolvePatch: (j: JobSummary) => void = () => {};
    const client = {
      listJobs: vi.fn(async () => ({ items: [job({ is_favorite: false })], total: 1 })),
      setFavorite: vi.fn(() => new Promise<JobSummary>((r) => (resolvePatch = r))),
    } as unknown as Audio2TextClient;

    const renderWith = (signal: number) =>
      root.render(
        <JobsDashboardView
          client={client}
          selectedJobId={null}
          onOpenJobInEditor={vi.fn()}
          onOpenMetrics={vi.fn()}
          onNewTranscription={vi.fn()}
          refreshSignal={signal}
        />
      );

    act(() => renderWith(0));
    await flush();
    expect(starButton().getAttribute("aria-pressed")).toBe("false");

    act(() => starButton().click());
    expect(starButton().getAttribute("aria-pressed")).toBe("true");

    act(() => renderWith(1)); // triggers a refetch returning the stale is_favorite=false
    await flush();
    expect(starButton().getAttribute("aria-pressed")).toBe("true");

    await act(async () => resolvePatch(job({ is_favorite: true })));
    await flush();
    expect(starButton().getAttribute("aria-pressed")).toBe("true");
  });

  it("reverts only the toggled job when the PATCH fails", async () => {
    const client = {
      listJobs: vi.fn(async () => ({ items: [job({ is_favorite: false })], total: 1 })),
      setFavorite: vi.fn(async () => {
        throw new Error("boom");
      }),
    } as unknown as Audio2TextClient;
    act(() => {
      root.render(
        <JobsDashboardView
          client={client}
          selectedJobId={null}
          onOpenJobInEditor={vi.fn()}
          onOpenMetrics={vi.fn()}
          onNewTranscription={vi.fn()}
          refreshSignal={0}
        />
      );
    });
    await flush();
    act(() => starButton().click());
    await flush();
    expect(starButton().getAttribute("aria-pressed")).toBe("false");
    expect(host.textContent).toContain("No se pudo actualizar el favorito.");
  });
});
