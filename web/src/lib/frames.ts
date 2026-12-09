/**
 * Splits frame positions among consecutive groups (paragraphs) by start time.
 * Group i covers [starts[i], starts[i + 1]); frames before the first group go to group 0.
 * Returns, per group, the positions (indices into frameTimes) of its frames.
 */
export function assignFramesToGroups(frameTimes: number[], groupStarts: number[]): number[][] {
  const groups: number[][] = groupStarts.map(() => []);
  if (groups.length === 0) return groups;
  frameTimes.forEach((t, pos) => {
    let g = 0;
    while (g + 1 < groupStarts.length && groupStarts[g + 1] <= t) g += 1;
    groups[g].push(pos);
  });
  return groups;
}

export interface FrameUrlCache {
  get: (index: number) => Promise<string>;
  dispose: () => void;
}

/** Fetches each frame image once (authenticated) and hands out object URLs; dispose revokes them. */
export function createFrameUrlCache(
  fetchBlob: (index: number) => Promise<Blob>,
  createUrl: (blob: Blob) => string = (b) => URL.createObjectURL(b),
  revokeUrl: (url: string) => void = (u) => URL.revokeObjectURL(u)
): FrameUrlCache {
  const pending = new Map<number, Promise<string>>();
  const urls = new Set<string>();
  let disposed = false;

  return {
    get(index) {
      const existing = pending.get(index);
      if (existing) return existing;
      const p = fetchBlob(index).then(
        (blob) => {
          const url = createUrl(blob);
          if (disposed) {
            revokeUrl(url);
          } else {
            urls.add(url);
          }
          return url;
        },
        (err) => {
          pending.delete(index);
          throw err;
        }
      );
      pending.set(index, p);
      return p;
    },
    dispose() {
      disposed = true;
      urls.forEach((u) => revokeUrl(u));
      urls.clear();
      pending.clear();
    },
  };
}
