// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Sidebar } from "../Sidebar";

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

function renderSidebar(extra: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
  act(() => {
    root.render(
      <Sidebar
        activeView="editor"
        onNavigate={vi.fn()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        hasSelectedJob
        activeJobsCount={0}
        totalJobsCount={1}
        theme="light"
        onToggleTheme={vi.fn()}
        systemStatus={null}
        onOpenLicenses={vi.fn()}
        onLogout={vi.fn()}
        {...extra}
      />
    );
  });
}

describe("Sidebar footer alignment", () => {
  it("matches the player height so both top borders line up", () => {
    renderSidebar({ footerHeight: 187 });
    const footer = host.querySelector<HTMLElement>("[data-sidebar-footer]")!;
    expect(footer.style.minHeight).toBe("187px");
    expect(footer.className).toContain("justify-center");
  });

  it("keeps its natural height when there is no player", () => {
    renderSidebar();
    const footer = host.querySelector<HTMLElement>("[data-sidebar-footer]")!;
    expect(footer.style.minHeight).toBe("");
  });
});

describe("Sidebar playback indicator", () => {
  it("shows green bars while audio is playing", () => {
    act(() => {
      root.render(
        <Sidebar
          activeView="editor"
          onNavigate={vi.fn()}
          collapsed={false}
          onToggleCollapse={vi.fn()}
          hasSelectedJob
          isPlaying
          activeJobsCount={0}
          totalJobsCount={1}
          theme="light"
          onToggleTheme={vi.fn()}
          systemStatus={null}
          onOpenLicenses={vi.fn()}
          onLogout={vi.fn()}
        />
      );
    });
    const indicator = host.querySelector('[aria-label="Reproduciendo"]')!;
    const bars = indicator.querySelectorAll("span");
    expect(bars).toHaveLength(3);
    for (const bar of bars) {
      expect(bar.className).toContain("bg-emerald-500");
      expect(bar.className).not.toContain("indigo");
    }
  });
});

describe("Sidebar session", () => {
  const status = (role: "user" | "admin") =>
    ({ key_label: "ana", role }) as unknown as React.ComponentProps<typeof Sidebar>["systemStatus"];

  it("says whose key is in use and its role", () => {
    renderSidebar({ systemStatus: status("admin") });
    expect(host.querySelector("[data-session]")!.textContent).toBe("anaAdministrador");
    renderSidebar({ systemStatus: status("user") });
    expect(host.querySelector("[data-session]")!.textContent).toBe("anaUsuario");
  });

  it("keeps it at hand when the menu is collapsed", () => {
    renderSidebar({ systemStatus: status("user"), collapsed: true });
    expect(host.querySelector("[data-session]")!.getAttribute("title")).toBe("ana (Usuario)");
  });
});

describe("Sidebar: where the recordings are processed", () => {
  const status = (deployment?: "local" | "modal") =>
    ({ deployment } as unknown as React.ComponentProps<typeof Sidebar>["systemStatus"]);

  it("promises no cloud on a local server", () => {
    renderSidebar({ systemStatus: status("local") });
    expect(host.textContent).toContain("Sin nube. Todo se procesa en este servidor.");
  });

  it("says so on Modal, also with the menu collapsed", () => {
    renderSidebar({ systemStatus: status("modal") });
    expect(host.textContent).toContain("En la nube. Los audios se procesan en servidores de Modal.");
    expect(host.textContent).not.toContain("Sin nube");
    renderSidebar({ systemStatus: status("modal"), collapsed: true });
    expect(host.querySelector("[data-sidebar-footer] p")?.getAttribute("title")).toBe(
      "En la nube: los audios se procesan en servidores de Modal"
    );
  });
});
