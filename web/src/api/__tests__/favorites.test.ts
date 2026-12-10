import { describe, expect, it } from "vitest";
import { Audio2TextClient } from "../client";

function recordingFetch(body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

describe("favorites API client", () => {
  it("adds favorite=true to the job list query only when requested", async () => {
    const { calls, impl } = recordingFetch({ items: [], total: 0 });
    const client = new Audio2TextClient("k", "/api/v1", impl);
    await client.listJobs({ limit: 20, favorite: true, q: "reu" });
    await client.listJobs({ limit: 20 });
    expect(calls[0].url).toContain("favorite=true");
    expect(calls[0].url).toContain("q=reu");
    expect(calls[1].url).not.toContain("favorite");
  });

  it("PATCHes the favorite endpoint with the new flag", async () => {
    const { calls, impl } = recordingFetch({ id: "j1", is_favorite: true });
    const client = new Audio2TextClient("k", "/api/v1", impl);
    const job = await client.setFavorite("j1", true);
    expect(calls[0].url).toBe("/api/v1/jobs/j1/favorite");
    expect(calls[0].init.method).toBe("PATCH");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ is_favorite: true });
    expect(job.is_favorite).toBe(true);
  });
});
