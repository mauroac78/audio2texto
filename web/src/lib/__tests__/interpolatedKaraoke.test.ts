import { describe, expect, it } from "vitest";
import { estimateInterpolatedWordIndex, splitWords } from "../karaoke";

describe("splitWords", () => {
  it("splits on whitespace and drops empties", () => {
    expect(splitWords("  Hello   big world ")).toEqual(["Hello", "big", "world"]);
    expect(splitWords("")).toEqual([]);
  });
});

describe("estimateInterpolatedWordIndex", () => {
  const words = ["aa", "bb", "cc", "dd"]; // equal weights -> 4 equal slices of [0, 4]

  it("returns -1 before the segment starts", () => {
    expect(estimateInterpolatedWordIndex(words, 0, 4, -0.1)).toBe(-1);
  });

  it("maps time proportionally onto word slices", () => {
    expect(estimateInterpolatedWordIndex(words, 0, 4, 0)).toBe(0);
    expect(estimateInterpolatedWordIndex(words, 0, 4, 1.5)).toBe(1);
    expect(estimateInterpolatedWordIndex(words, 0, 4, 3.99)).toBe(3);
  });

  it("returns words.length once the segment is over", () => {
    expect(estimateInterpolatedWordIndex(words, 0, 4, 4)).toBe(4);
    expect(estimateInterpolatedWordIndex(words, 0, 4, 10)).toBe(4);
  });

  it("weights longer words with more time", () => {
    // weights 2, 10, 2 (len + 1) over a 14s span: slices [0,2) [2,12) [12,14)
    const w = ["a", "aaaaaaaaa", "a"];
    expect(estimateInterpolatedWordIndex(w, 0, 14, 1.9)).toBe(0);
    expect(estimateInterpolatedWordIndex(w, 0, 14, 2.1)).toBe(1);
    expect(estimateInterpolatedWordIndex(w, 0, 14, 12.5)).toBe(2);
  });

  it("handles empty words and zero-length segments", () => {
    expect(estimateInterpolatedWordIndex([], 0, 4, 2)).toBe(-1);
    expect(estimateInterpolatedWordIndex(words, 2, 2, 2)).toBe(4);
  });
});
