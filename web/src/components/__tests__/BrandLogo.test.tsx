// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrandLogo } from "../BrandLogo";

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

const imgs = () => Array.from(host.querySelectorAll("img"));

describe("BrandLogo", () => {
  it("renders the full logo with one image per theme, both with alt text (the hidden one is display:none)", () => {
    act(() => root.render(<BrandLogo />));
    const [light, dark] = imgs();
    expect(imgs()).toHaveLength(2);
    expect(light.getAttribute("src")).toContain("logo-light");
    expect(light.className).toContain("dark:hidden");
    expect(dark.getAttribute("src")).toContain("logo-dark");
    expect(dark.className.split(" ")).toEqual(expect.arrayContaining(["hidden", "dark:block"]));
    expect(light.getAttribute("alt")).toBe("Audio2text — Transcripción inteligente");
    expect(dark.getAttribute("alt")).toBe("Audio2text — Transcripción inteligente");
    expect(dark.getAttribute("aria-hidden")).toBeNull();
  });

  it("renders the wordmark without the tagline", () => {
    act(() => root.render(<BrandLogo wordmark size="lg" />));
    const [light, dark] = imgs();
    expect(light.getAttribute("src")).toContain("wordmark-light");
    expect(dark.getAttribute("src")).toContain("wordmark-dark");
    expect(light.getAttribute("alt")).toBe("Audio2text");
    expect(dark.getAttribute("alt")).toBe("Audio2text");
  });

  it("renders only the symbol when compact", () => {
    act(() => root.render(<BrandLogo compact />));
    expect(imgs().map((i) => i.getAttribute("src")).join(" ")).toMatch(/mark-light.*mark-dark/);
    expect(imgs()[0].getAttribute("alt")).toBe("Audio2text");
  });
});
