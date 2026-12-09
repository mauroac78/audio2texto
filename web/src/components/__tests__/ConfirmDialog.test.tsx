// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "../ConfirmDialog";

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

function render(open: boolean, onConfirm = vi.fn(), onCancel = vi.fn()) {
  act(() => {
    root.render(
      <ConfirmDialog
        open={open}
        title="¿Eliminar este trabajo?"
        message="No se puede deshacer."
        confirmLabel="Eliminar"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );
  });
  return { onConfirm, onCancel };
}

const button = (label: string) =>
  Array.from(document.querySelectorAll("button")).find((b) => b.textContent === label) as HTMLButtonElement;

describe("ConfirmDialog", () => {
  it("renders nothing when closed", () => {
    render(false);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it("confirms only through the confirm button", () => {
    const { onConfirm, onCancel } = render(true);
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("¿Eliminar este trabajo?");
    act(() => button("Eliminar").click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("cancels with the cancel button and with Escape, focusing cancel by default", () => {
    const { onConfirm, onCancel } = render(true);
    expect(document.activeElement).toBe(button("Cancelar"));
    act(() => button("Cancelar").click());
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
