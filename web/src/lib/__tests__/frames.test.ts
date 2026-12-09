import { describe, expect, it, vi } from "vitest";
import { assignFramesToGroups, createFrameUrlCache } from "../frames";

describe("assignFramesToGroups", () => {
  it("puts each frame in the paragraph whose time range contains it", () => {
    // paragraphs start at 0, 10, 30
    expect(assignFramesToGroups([1, 9.9, 10, 25, 31, 500], [0, 10, 30])).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
    ]);
  });

  it("sends frames before the first paragraph to the first one", () => {
    expect(assignFramesToGroups([0.5, 4], [2, 6])).toEqual([[0, 1], []]);
  });

  it("returns no groups when there are no paragraphs", () => {
    expect(assignFramesToGroups([1, 2], [])).toEqual([]);
  });
});

describe("createFrameUrlCache", () => {
  it("fetches each frame once and revokes every URL on dispose", async () => {
    const fetchBlob = vi.fn(async (i: number) => new Blob([String(i)]));
    let n = 0;
    const createUrl = vi.fn(() => `blob:${(n += 1)}`);
    const revokeUrl = vi.fn();
    const cache = createFrameUrlCache(fetchBlob, createUrl, revokeUrl);

    const [a, b] = await Promise.all([cache.get(3), cache.get(3)]);
    expect(a).toBe("blob:1");
    expect(b).toBe("blob:1");
    expect(await cache.get(4)).toBe("blob:2");
    expect(fetchBlob).toHaveBeenCalledTimes(2);

    cache.dispose();
    expect(revokeUrl.mock.calls.map((c) => c[0]).sort()).toEqual(["blob:1", "blob:2"]);
  });

  it("lets a failed frame be retried", async () => {
    const fetchBlob = vi
      .fn<(i: number) => Promise<Blob>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(new Blob(["ok"]));
    const cache = createFrameUrlCache(fetchBlob, () => "blob:x", vi.fn());
    await expect(cache.get(0)).rejects.toThrow("boom");
    expect(await cache.get(0)).toBe("blob:x");
  });
});
