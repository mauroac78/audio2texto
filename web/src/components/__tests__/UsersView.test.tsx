// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, type ApiKeyInfo, type Audio2TextClient } from "../../api/client";
import { UsersView } from "../UsersView";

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

const key = (overrides: Partial<ApiKeyInfo>): ApiKeyInfo => ({
  id: "k1",
  label: "ana",
  key_prefix: "a2t_abcd",
  role: "user",
  is_active: true,
  is_current: false,
  created_at: "2026-12-10T10:00:00Z",
  last_used_at: null,
  revoked_at: null,
  ...overrides,
});

const me = key({ id: "me", label: "jefa", role: "admin", is_current: true });

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

async function show(keys: ApiKeyInfo[], overrides: Partial<Record<keyof Audio2TextClient, unknown>> = {}) {
  const client = {
    listKeys: vi.fn(async () => ({ items: keys })),
    createKey: vi.fn(async () => ({ key: key({ id: "k9", label: "beto" }), api_key: "a2t_secreta" })),
    revokeKey: vi.fn(async () => key({ is_active: false })),
    updateKey: vi.fn(async () => key({})),
    regenerateKey: vi.fn(async () => ({ key: key({}), api_key: "a2t_nueva" })),
    ...overrides,
  };
  const calls = { onOwnKeyChanged: vi.fn(), onOwnKeyReplaced: vi.fn(), onOwnKeyRenamed: vi.fn() };
  act(() => root.render(<UsersView client={client as unknown as Audio2TextClient} {...calls} />));
  await flush();
  return { client, ...calls };
}

const buttons = (scope: ParentNode = host) => Array.from(scope.querySelectorAll<HTMLButtonElement>("button"));
const row = (label: string) => Array.from(host.querySelectorAll("li")).find((li) => li.textContent!.includes(label))!;

async function click(text: string, scope: ParentNode = host) {
  const b = buttons(scope).find((x) => (x.textContent ?? "").trim().startsWith(text));
  if (!b) throw new Error(`no button "${text}" in: ${scope.textContent}`);
  act(() => b.click());
  await flush();
}

/** Picks an entry of the row's "…" menu. */
async function pick(text: string, label: string) {
  act(() => row(label).querySelector<HTMLButtonElement>("[aria-haspopup=menu]")!.click());
  await click(text, row(label));
}

function type(value: string, selector = "#new-key-label") {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("UsersView", () => {
  it("lists each key with its role and marks the one in use", async () => {
    await show([me, key({}), key({ id: "k2", label: "vieja", is_active: false })]);
    expect(row("jefa").textContent).toContain("Administrador");
    expect(row("jefa").textContent).toContain("Tu clave");
    expect(row("ana").textContent).toContain("Nunca se usó");
    expect(row("vieja").textContent).toContain("Anulada");
    expect(buttons(row("vieja"))).toHaveLength(0);
  });

  it("creates a key and shows it only until it is closed", async () => {
    const { client } = await show([me]);
    type("  beto ");
    await click("Crear clave");
    expect(client.createKey).toHaveBeenCalledWith("beto", "user");
    expect(host.textContent).toContain("a2t_secreta");
    expect(host.textContent).toContain("no se vuelve a mostrar");
    await click("Ya la guardé");
    expect(host.textContent).not.toContain("a2t_secreta");
  });

  it("does not create a key without a name", async () => {
    const { client } = await show([me]);
    type("   ");
    await click("Crear clave");
    expect(client.createKey).not.toHaveBeenCalled();
  });

  it("revokes only after confirming", async () => {
    const { client, onOwnKeyChanged } = await show([me, key({})]);
    await pick("Anular", "ana");
    expect(client.revokeKey).not.toHaveBeenCalled();
    await click("Anular clave", host.querySelector("[role=alertdialog]")!);
    expect(client.revokeKey).toHaveBeenCalledWith("k1");
    expect(onOwnKeyChanged).not.toHaveBeenCalled();
  });

  it("tells the app when the key in use changes, so it leaves this screen", async () => {
    const { client, onOwnKeyChanged } = await show([me, key({ role: "admin" })]);
    await pick("Quitar administrador", "jefa");
    await click("Quitar administrador", host.querySelector("[role=alertdialog]")!);
    expect(client.updateKey).toHaveBeenCalledWith("me", { role: "user" });
    expect(onOwnKeyChanged).toHaveBeenCalled();
  });

  it("replaces a lost key after confirming and shows the new one", async () => {
    const { client, onOwnKeyReplaced } = await show([me, key({})]);
    expect(row("ana").textContent).toContain("a2t_abcd…");
    await click("Generar clave nueva", row("ana"));
    expect(client.regenerateKey).not.toHaveBeenCalled();
    await click("Generar clave nueva", host.querySelector("[role=alertdialog]")!);
    expect(client.regenerateKey).toHaveBeenCalledWith("k1");
    expect(host.textContent).toContain("a2t_nueva");
    expect(onOwnKeyReplaced).not.toHaveBeenCalled();
  });

  it("goes on with the new key when it replaces the one in use", async () => {
    const { onOwnKeyReplaced } = await show([me]);
    await click("Generar clave nueva", row("jefa"));
    await click("Generar clave nueva", host.querySelector("[role=alertdialog]")!);
    expect(onOwnKeyReplaced).toHaveBeenCalledWith("a2t_nueva");
    expect(host.textContent).toContain("a2t_nueva");
  });

  it("renames a user", async () => {
    const { client, onOwnKeyRenamed } = await show([me, key({})]);
    await pick("Cambiar nombre", "ana");
    expect(host.querySelector<HTMLInputElement>("#rename-key")!.value).toBe("ana");
    type(" Ana Gómez ", "#rename-key");
    await click("Guardar");
    expect(client.updateKey).toHaveBeenCalledWith("k1", { label: "Ana Gómez" });
    expect(onOwnKeyRenamed).not.toHaveBeenCalled();
  });

  it("explains why the last administrator cannot be revoked", async () => {
    await show([me], {
      revokeKey: vi.fn(async () => {
        throw new ApiClientError(409, "LAST_ADMIN", "last");
      }),
    });
    await pick("Anular", "jefa");
    await click("Anular clave", host.querySelector("[role=alertdialog]")!);
    expect(host.querySelector("[role=alert]")!.textContent).toContain("último administrador");
  });
});
