// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { ApiClientError } from "../../api/client";
import {
  API_KEY_STORAGE,
  clearStoredApiKey,
  loginErrorMessage,
  normalizeApiKey,
  readStoredApiKey,
  storeApiKey,
} from "../apiKey";

describe("normalizeApiKey", () => {
  it("drops the CLI output label, the header name, quotes and spaces", () => {
    expect(normalizeApiKey("API Key (shown once): a2t_abc-123")).toBe("a2t_abc-123");
    expect(normalizeApiKey("X-API-Key: a2t_abc")).toBe("a2t_abc");
    expect(normalizeApiKey('  "a2t_abc"\n')).toBe("a2t_abc");
    expect(normalizeApiKey("a2t_abc")).toBe("a2t_abc");
    expect(normalizeApiKey("   ")).toBe("");
  });
});

describe("key storage", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("keeps the key only for this tab unless asked to remember it", () => {
    storeApiKey("a2t_tab", false);
    expect(sessionStorage.getItem(API_KEY_STORAGE)).toBe("a2t_tab");
    expect(localStorage.getItem(API_KEY_STORAGE)).toBeNull();
    expect(readStoredApiKey()).toBe("a2t_tab");
  });

  it("remembers the key on this machine when asked, replacing a tab-only copy", () => {
    storeApiKey("a2t_tab", false);
    storeApiKey("a2t_saved", true);
    expect(localStorage.getItem(API_KEY_STORAGE)).toBe("a2t_saved");
    expect(sessionStorage.getItem(API_KEY_STORAGE)).toBeNull();
    expect(readStoredApiKey()).toBe("a2t_saved");
  });

  it("signing in without remembering forgets a key remembered earlier", () => {
    storeApiKey("a2t_old", true);
    storeApiKey("a2t_new", false);
    expect(localStorage.getItem(API_KEY_STORAGE)).toBeNull();
    expect(readStoredApiKey()).toBe("a2t_new");
  });

  it("clears both copies on sign-out", () => {
    localStorage.setItem(API_KEY_STORAGE, "a");
    sessionStorage.setItem(API_KEY_STORAGE, "b");
    clearStoredApiKey();
    expect(readStoredApiKey()).toBeNull();
  });
});

describe("loginErrorMessage", () => {
  it("explains a rejected key with a next step, and points out a missing prefix", () => {
    const err = new ApiClientError(401, "UNAUTHORIZED", "Invalid API key");
    expect(loginErrorMessage(err, "a2t_x")).toMatch(/no es válida o fue revocada.*pedí una nueva/);
    expect(loginErrorMessage(err, "abc")).toMatch(/empiezan con a2t_/);
  });

  it("turns rate limiting into Spanish with the wait time", () => {
    const err = new ApiClientError(429, "RATE_LIMITED", "Too many requests; please slow down", {
      retry_after_seconds: 12.4,
    });
    expect(loginErrorMessage(err, "a2t_x")).toBe("Demasiados intentos seguidos. Esperá 13 s y probá de nuevo.");
    expect(loginErrorMessage(new ApiClientError(429, "RATE_LIMITED", "x"), "a2t_x")).toMatch(/Esperá un momento/);
  });

  it("never shows raw server text for server errors or network failures", () => {
    expect(loginErrorMessage(new ApiClientError(500, "HTTP_ERROR", "HTTP 500"), "a2t_x")).toMatch(
      /^El servidor tuvo un problema/
    );
    expect(loginErrorMessage(new TypeError("Failed to fetch"), "a2t_x")).toMatch(/^No se pudo conectar/);
  });
});
