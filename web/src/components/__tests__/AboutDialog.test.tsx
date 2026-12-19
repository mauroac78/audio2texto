// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SystemStatus } from "../../api/client";
import { CHANGELOG_URL, RELEASE_NOTES } from "../../lib/releaseNotes";
import { AboutDialog } from "../AboutDialog";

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

const status = {
  device: "cpu",
  compute_type: "int8",
  asr_mode: "faster-whisper",
  default_whisper_model: "small",
  allowed_models: ["small"],
  python_version: "3.11.9",
  ffmpeg_version: "8.1.2",
  free_disk_bytes: 1,
  queue_length: 0,
  capabilities: {
    asr_models_allowed: ["small"],
    asr_models_cached: ["small"],
    diarization: true,
    translation_backend: "argos",
    translation_pairs: [],
    allow_noncommercial_models: false,
    offline_mode: true,
  },
  licenses: [
    {
      id: "pyannote-speaker-diarization-community-1",
      alias: "pyannote-community-1",
      category: "diarization",
      license: "CC-BY-4.0 (gated HuggingFace terms)",
      license_url: "https://creativecommons.org/licenses/by/4.0/",
      commercial_use: "true",
      attribution: "pyannoteAI (pyannote/speaker-diarization-community-1)",
      obligations: "Display CC-BY-4.0 attribution.",
      source_url: "https://huggingface.co/pyannote/speaker-diarization-community-1",
    },
  ],
} as SystemStatus;

function render(onClose = vi.fn()) {
  act(() => {
    root.render(<AboutDialog open systemStatus={status} onClose={onClose} />);
  });
  return onClose;
}

const tab = (label: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) => b.textContent === label)!;

describe("AboutDialog", () => {
  it("opens on the About tab with the local-processing statement", () => {
    render();
    expect(host.querySelector('[role="dialog"]')?.getAttribute("aria-labelledby")).toBe("about-title");
    expect(host.textContent).toContain("se procesan localmente");
  });

  it("tells what changed in the version in use", () => {
    render();
    expect(host.textContent).toContain("Novedades");
    expect(host.textContent).toContain(`Versión ${RELEASE_NOTES[0].version} · `);
    for (const change of RELEASE_NOTES[0].changes) expect(host.textContent).toContain(change);
    expect(Array.from(host.querySelectorAll("a")).map((a) => a.getAttribute("href"))).toContain(CHANGELOG_URL);
  });

  it("lists the summaries only where they are set up, saying who writes them", () => {
    render();
    expect(host.textContent).not.toContain("Los resúmenes los escribe");
    expect(host.textContent).not.toContain("con el minuto para escucharlos");
    act(() => root.render(<AboutDialog open systemStatus={{ ...status, summary_provider: "DeepSeek" }} onClose={vi.fn()} />));
    expect(host.textContent).toContain("con el minuto para escucharlos");
    expect(host.textContent).toContain("Los resúmenes los escribe DeepSeek.");
  });

  it("credits each active model with links to its source and license text", () => {
    render();
    act(() => tab("Licencias").click());
    expect(host.textContent).toContain("pyannoteAI (pyannote/speaker-diarization-community-1)");
    const hrefs = Array.from(host.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("https://creativecommons.org/licenses/by/4.0/");
    expect(hrefs).toContain("https://huggingface.co/pyannote/speaker-diarization-community-1");
    // CC-BY requires stating whether the work was modified
    expect(host.textContent).toContain("sin modificaciones");
    // Third-party software, including the GPL FFmpeg build that runs as a separate program
    expect(host.textContent).toContain("FFmpeg");
    expect(host.textContent).toContain("GPL");
  });

  it("shows the worker's device, precision and GPU on the Server tab", () => {
    act(() => {
      root.render(
        <AboutDialog
          open
          systemStatus={{ ...status, device: "cuda", compute_type: "float16", gpu_name: "NVIDIA GeForce RTX 5080 Laptop GPU" }}
          onClose={vi.fn()}
        />,
      );
    });
    act(() => tab("Servidor").click());
    expect(host.textContent).toContain("GPU (CUDA) · float16");
    expect(host.textContent).toContain("NVIDIA GeForce RTX 5080 Laptop GPU");
  });

  it("lists the installed translators on the Server tab", () => {
    act(() => {
      root.render(
        <AboutDialog
          open
          systemStatus={{
            ...status,
            capabilities: {
              ...status.capabilities,
              translators: [
                { id: "hymt3", pairs: [{ source: "es", target: "en" }] },
                { id: "argos", pairs: [{ source: "es", target: "en" }] },
              ],
              default_translator: "hymt3",
            },
          }}
          onClose={vi.fn()}
        />,
      );
    });
    act(() => tab("Servidor").click());
    expect(host.textContent).toContain("Hy-MT3, Argos");
  });

  it("names the CPU plainly when there is no GPU", () => {
    render();
    act(() => tab("Servidor").click());
    expect(host.textContent).toContain("CPU · int8");
  });

  it("shows the legal notice and closes with Escape", () => {
    const onClose = render();
    act(() => tab("Aviso legal").click());
    expect(host.textContent).toContain("consentimiento");
    expect(host.textContent).toContain("Ley 25.326");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("AboutDialog: privacy by where the server runs", () => {
  it("says Modal processes the files when it runs there", () => {
    const h = document.createElement("div");
    document.body.appendChild(h);
    const r = createRoot(h);
    act(() => r.render(<AboutDialog open systemStatus={null} deployment="modal" onClose={() => {}} />));
    expect(h.textContent).toContain("servidores de Modal");
    expect(h.textContent).not.toContain("no se envían a servicios externos");
    act(() => r.render(<AboutDialog open systemStatus={null} deployment="local" onClose={() => {}} />));
    expect(h.textContent).toContain("no se envían a servicios externos");
    act(() => r.unmount());
    h.remove();
  });
});
