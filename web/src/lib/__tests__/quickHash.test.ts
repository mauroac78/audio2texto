import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { computeFullSha256 } from "../sha256";
import { computeQuickHashV1 } from "../quickHash";

interface VectorEntry {
  size: number;
  quick_hash: string;
  sha256: string;
}

interface VectorsFile {
  algorithm: string;
  vectors: VectorEntry[];
}

function makeDeterministicBlob(size: number): Blob {
  if (size === 0) {
    return new Blob([]);
  }
  const period = new Uint8Array(251);
  for (let j = 0; j < 251; j += 1) {
    period[j] = (j * 31 + 7) % 251;
  }
  // Tile period * 4096 (= 1,028,096 bytes) so repeating the single typed array keeps alignment exact
  const unit = new Uint8Array(251 * 4096);
  for (let offset = 0; offset < unit.length; offset += 251) {
    unit.set(period, offset);
  }
  const parts: Uint8Array[] = [];
  let remaining = size;
  while (remaining >= unit.length) {
    parts.push(unit);
    remaining -= unit.length;
  }
  if (remaining > 0) {
    parts.push(unit.subarray(0, remaining));
  }
  return new Blob(parts);
}

describe("normative a2t-qh-v1 quickHash & streaming Sha256", () => {
  it("matches every vector in docs/specs/quick-hash-vectors.json", async () => {
    const vectorsPath = resolve(__dirname, "../../../../docs/specs/quick-hash-vectors.json");
    const parsed = JSON.parse(readFileSync(vectorsPath, "utf-8")) as VectorsFile;
    expect(parsed.algorithm).toBe("a2t-qh-v1");
    expect(parsed.vectors.length).toBe(7);

    for (const vec of parsed.vectors) {
      const blob = makeDeterministicBlob(vec.size);
      expect(blob.size).toBe(vec.size);
      const qh = await computeQuickHashV1(blob);
      expect(qh).toBe(vec.quick_hash);

      const fullSha = await computeFullSha256(blob);
      expect(fullSha).toBe(vec.sha256);
    }
  });
});
