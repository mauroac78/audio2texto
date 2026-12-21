// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobSummary } from "../../api/client";
import { canNotify, createFinishedTracker, notifyEnabled, notifyFinished, setNotifyEnabled } from "../notifications";

const job = (id: string, status: JobSummary["status"], extra: Partial<JobSummary> = {}) =>
  ({ id, status, original_filename: `${id}.wav`, ...extra }) as JobSummary;

describe("createFinishedTracker", () => {
  it("tells once about the jobs that were being processed and ended", () => {
    const take = createFinishedTracker();
    expect(take([job("old", "completed"), job("a", "queued"), job("b", "running"), job("c", "running")])).toEqual([]);
    const ended = take([job("a", "completed"), job("b", "failed"), job("c", "cancelled")]);
    expect(ended.map((j) => j.id)).toEqual(["a", "b"]); // cancelling it was the person's own doing
    expect(take([job("a", "completed"), job("b", "failed")])).toEqual([]);
  });

  it("leaves out the jobs of other people", () => {
    const take = createFinishedTracker();
    take([job("a", "running", { is_mine: false }), job("b", "running", { is_mine: true })]);
    expect(take([job("a", "completed", { is_mine: false }), job("b", "completed", { is_mine: true })]).map((j) => j.id)).toEqual(["b"]);
  });
});

describe("createFinishedTracker: translating a finished transcript", () => {
  it("remembers the language it was being translated into", () => {
    const take = createFinishedTracker();
    take([job("a", "running", { translating_to: "en" }), job("b", "queued", { translating_to: "fr" })]);
    const ended = take([
      job("a", "completed", { translate_to: "en", translating_to: null }),
      job("b", "completed", { translate_to: null, translating_to: null }),
    ]);
    expect(ended.map((j) => [j.id, j.translating_to, j.translate_to])).toEqual([
      ["a", "en", "en"],
      ["b", "fr", null],
    ]);
  });
});

describe("notices", () => {
  const shown: Array<{ title: string; options: NotificationOptions; onclick?: () => void; close: () => void }> = [];
  let answer: NotificationPermission;
  let focused: boolean;

  beforeEach(() => {
    shown.length = 0;
    answer = "granted";
    focused = false;
    localStorage.clear();
    class FakeNotification {
      static permission: NotificationPermission = "default";
      static async requestPermission() {
        return (FakeNotification.permission = answer);
      }
      onclick?: () => void;
      close = vi.fn();
      constructor(public title: string, public options: NotificationOptions) {
        shown.push(this);
      }
    }
    vi.stubGlobal("Notification", FakeNotification);
    vi.stubGlobal("isSecureContext", true);
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    vi.spyOn(window, "focus").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows nothing until the person asks for them", async () => {
    notifyFinished([job("a", "completed")], vi.fn());
    expect(shown).toHaveLength(0);
    expect(await setNotifyEnabled(true)).toBe(true);
    const open = vi.fn();
    notifyFinished([job("a", "completed"), job("b", "failed")], open);
    expect(shown.map((n) => [n.title, n.options.body])).toEqual([
      ["Transcripción lista", "a.wav"],
      ["No se pudo transcribir", "b.wav"],
    ]);
    shown[0].onclick!();
    expect(open).toHaveBeenCalledWith("a");
    await setNotifyEnabled(false);
    expect(notifyEnabled()).toBe(false);
  });

  it("says whether the translation is ready", async () => {
    await setNotifyEnabled(true);
    notifyFinished(
      [
        job("a", "completed", { translating_to: "en", translate_to: "en" }),
        job("b", "completed", { translating_to: "fr", translate_to: null }),
      ],
      vi.fn()
    );
    expect(shown.map((n) => n.title)).toEqual(["Traducción lista", "La traducción no terminó"]);
  });

  it("stays quiet while the person is looking at the page, and off when the browser refuses", async () => {
    await setNotifyEnabled(true);
    focused = true;
    notifyFinished([job("a", "completed")], vi.fn());
    expect(shown).toHaveLength(0);
    answer = "denied";
    expect(await setNotifyEnabled(true)).toBe(false);
  });

  it("is not offered where a page cannot show them", () => {
    expect(canNotify()).toBe(true);
    vi.stubGlobal("isSecureContext", false);
    expect(canNotify()).toBe(false);
  });
});
