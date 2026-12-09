import { beforeEach, describe, expect, it } from "vitest";
import { applyTheme, getInitialTheme, THEME_STORAGE_KEY, toggleThemeMode } from "../theme";

describe("theme helpers", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove("dark");
  });

  it("defaults to light mode when no preference is stored", () => {
    expect(getInitialTheme()).toBe("light");
  });

  it("applies and toggles dark class on documentElement and persists choice", () => {
    applyTheme("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(getInitialTheme()).toBe("dark");

    const next = toggleThemeMode("dark");
    expect(next).toBe("light");
    applyTheme(next);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });
});
