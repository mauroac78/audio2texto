// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, Audio2TextClient, JobSummary, SystemStatus } from "../../api/client";
import type { SmartUploadParams } from "../../lib/uploader";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const upload = vi.hoisted(() => vi.fn());
vi.mock("../../lib/uploader", async (original) => ({
  ...(await original<typeof import("../../lib/uploader")>()),
  uploadFileSmart: upload,
}));
import { UploadPanel } from "../UploadPanel";

let host: HTMLDivElement;
let root: Root;
const onJobCreated = vi.fn();
const onFinished = vi.fn();

beforeEach(() => {
  localStorage.clear();
  upload.mockReset();
  onJobCreated.mockReset();
  onFinished.mockReset();
  upload.mockImplementation(async ({ file }: SmartUploadParams) => ({ id: file.name }) as JobSummary);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const status = { allowed_models: ["small"], default_whisper_model: "small", capabilities: {} } as unknown as SystemStatus;
  act(() =>
    root.render(
      <UploadPanel client={{} as Audio2TextClient} systemStatus={status} onJobCreated={onJobCreated} onFinished={onFinished} />
    )
  );
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const media = (name: string, type = "audio/wav") => new File([name], name, { type, lastModified: 1 });
function choose(...files: File[]) {
  const input = host.querySelector("#upload-file") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  act(() => void input.dispatchEvent(new Event("change", { bubbles: true })));
}
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith(text))!;
const press = (text: string) => act(async () => button(text).click());
const listed = () => [...host.querySelectorAll('ul[aria-label="Archivos elegidos"] li')].map((li) => li.querySelector("p")!.textContent);
const sent = () => upload.mock.calls.map(([p]) => p.file.name);

describe("UploadPanel: several files", () => {
  it("adds them to one list, without repeating, and says which ones are no good", () => {
    choose(media("a.wav"), media("b.wav"), media("x.pdf", "application/pdf"));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("x.pdf no parece un audio");
    choose(media("b.wav"), media("c.wav"));
    expect(listed()).toEqual(["a.wav", "b.wav", "c.wav"]);
    act(() => button("Quitar b.wav").click());
    expect(listed()).toEqual(["a.wav", "c.wav"]);
  });

  it("uploads them in order with the same options and ends once", async () => {
    choose(media("a.wav"), media("b.wav"));
    await press("Transcribir 2 archivos");
    expect(sent()).toEqual(["a.wav", "b.wav"]);
    expect(upload.mock.calls[0][0].options).toEqual(upload.mock.calls[1][0].options);
    expect(onJobCreated).toHaveBeenCalledTimes(2);
    expect(onFinished.mock.calls).toEqual([[[{ id: "a.wav" }, { id: "b.wav" }]]]);
    expect(listed()).toEqual([]);
  });

  it("goes on when one file is no good, and keeps it with the reason", async () => {
    upload.mockImplementationOnce(async () => {
      throw new ApiClientError(422, "INVALID_MEDIA", "no audio");
    });
    choose(media("a.wav"), media("b.wav"));
    await press("Transcribir 2 archivos");
    expect(sent()).toEqual(["a.wav", "b.wav"]);
    expect(listed()).toEqual(["a.wav"]);
    expect(host.textContent).toContain("El archivo no tiene audio legible");
    expect(host.textContent).toContain("Se subió 1 de 2.");
    expect(onFinished).not.toHaveBeenCalled();
  });

  it("stops when the server cannot be reached, with the rest ready for another try", async () => {
    upload.mockImplementationOnce(async ({ file }: SmartUploadParams) => ({ id: file.name }) as JobSummary);
    upload.mockImplementationOnce(async () => {
      throw new TypeError("Failed to fetch");
    });
    choose(media("a.wav"), media("b.wav"), media("c.wav"));
    await press("Transcribir 3 archivos");
    expect(sent()).toEqual(["a.wav", "b.wav"]);
    expect(listed()).toEqual(["b.wav", "c.wav"]);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await press("Transcribir 2 archivos");
    expect(sent()).toEqual(["a.wav", "b.wav", "b.wav", "c.wav"]);
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it("goes on with the paused one first, and then the rest", async () => {
    const big = media("b.wav");
    const record = { upload_id: "u1", name: "b.wav", size: big.size, lastModified: 1, options: { language: "es" } };
    upload.mockImplementationOnce(async ({ file }: SmartUploadParams) => ({ id: file.name }) as JobSummary);
    upload.mockImplementationOnce(async () => {
      localStorage.setItem("a2t_pending_upload_v1", JSON.stringify(record));
      throw new Error("Upload paused");
    });
    choose(media("a.wav"), big, media("c.wav"));
    await press("Transcribir 3 archivos");
    expect(host.textContent).toContain("Subida pausada");
    await press("Reanudar subida");
    const [third, fourth] = upload.mock.calls.slice(2).map(([p]) => p);
    expect([third.file.name, third.resumePending?.upload_id, third.options]).toEqual(["b.wav", "u1", { language: "es" }]);
    expect([fourth.file.name, fourth.resumePending]).toEqual(["c.wav", null]);
  });

  it("asks about an earlier result only when there is a single file", async () => {
    choose(media("a.wav"));
    await press("Transcribir");
    choose(media("b.wav"), media("c.wav"));
    await press("Transcribir 2 archivos");
    expect(upload.mock.calls.map(([p]) => typeof p.confirmDedupAction)).toEqual(["function", "undefined", "undefined"]);
  });
});
