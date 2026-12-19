// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginView } from "../LoginView";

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
  vi.unstubAllGlobals();
});

const input = () => host.querySelector<HTMLInputElement>("#api-key-input")!;
const form = () => host.querySelector("form")!;

function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("LoginView", () => {
  it("has a heading, a labelled field with a persistent hint, and focuses the field", () => {
    act(() => root.render(<LoginView onLogin={() => {}} />));
    expect(host.querySelector("main h1 img")?.getAttribute("alt")).toBe("Audio2text");
    expect(input().labels?.[0]?.textContent).toBe("Clave de acceso");
    expect(input().getAttribute("aria-describedby")).toBe("api-key-hint");
    expect(host.querySelector("#api-key-hint")?.textContent).toContain("a2t_");
    expect(document.activeElement).toBe(input());
  });

  it("announces an empty submit next to the field and clears it while typing", async () => {
    act(() => root.render(<LoginView onLogin={() => {}} />));
    await submit();
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Pegá tu clave de acceso");
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(input().getAttribute("aria-describedby")).toBe("api-key-error");
    type("a");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("toggles showing the key", () => {
    act(() => root.render(<LoginView onLogin={() => {}} />));
    const toggle = host.querySelector<HTMLButtonElement>('button[aria-controls="api-key-input"]')!;
    expect(input().type).toBe("password");
    act(() => toggle.click());
    expect(input().type).toBe("text");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("strips the pasted CLI label and passes the remember choice", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ valid: true, label: "web" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const onLogin = vi.fn();
    act(() => root.render(<LoginView onLogin={onLogin} />));
    type("API Key (shown once): a2t_secret");
    act(() => host.querySelector<HTMLInputElement>("#remember-key")!.click());
    await submit();
    const headers = new Headers((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers);
    expect(headers.get("X-API-Key")).toBe("a2t_secret");
    expect(onLogin).toHaveBeenCalledWith("a2t_secret", "web", true);
  });

  it("shows a Spanish next step when the key is rejected", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Invalid" } }), { status: 401 }))
    );
    act(() => root.render(<LoginView onLogin={() => {}} />));
    type("a2t_wrong");
    await submit();
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/no es válida o fue revocada/);
    expect(document.activeElement).toBe(input());
  });
});

describe("LoginView: who has no key", () => {
  it("says whom to ask, with no commands, and where the first key is only on an own installation", () => {
    act(() => root.render(<LoginView onLogin={() => {}} deployment="modal" />));
    expect(host.textContent).toContain("Pedísela a quien administra Audio2text");
    expect(host.textContent).not.toContain("keys create");
    expect(host.textContent).not.toContain("api-key.txt");
    act(() => root.render(<LoginView onLogin={() => {}} deployment="local" />));
    expect(host.textContent).toContain("api-key.txt");
  });
});

describe("LoginView: where the recordings are processed", () => {
  const notice = () => host.querySelector("[data-privacy-notice]")!.textContent;

  it("promises this server when it runs locally", () => {
    act(() => root.render(<LoginView onLogin={() => {}} deployment="local" />));
    expect(notice()).toBe("Tus grabaciones se procesan en este servidor: el audio no se manda a servicios en la nube.");
  });

  it("warns that Modal processes them and the administrator sees every job", () => {
    act(() => root.render(<LoginView onLogin={() => {}} deployment="modal" />));
    expect(notice()).toContain("servidores de Modal");
    expect(notice()).toContain("puede ver todos los trabajos");
    expect(notice()).not.toContain("sin enviarse");
  });

  it("promises nothing until the server says where it runs", () => {
    act(() => root.render(<LoginView onLogin={() => {}} deployment={null} />));
    expect(notice()).toBe("");
  });
});
