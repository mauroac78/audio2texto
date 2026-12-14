import { describe, expect, it } from "vitest";
import { diffWords } from "../wordDiff";

const words = (tokens: { word: string; kind: string }[], kind: string) =>
  tokens.filter((t) => t.kind === kind).map((t) => t.word);

describe("diffWords", () => {
  it("marks only the words that changed", () => {
    const d = diffWords("Empezó hace tres años en Rosario", "Empezó hace cuatro años en Rosario");
    expect(words(d.before, "removed")).toEqual(["tres"]);
    expect(words(d.after, "added")).toEqual(["cuatro"]);
    expect(words(d.after, "same")).toEqual(["Empezó", "hace", "años", "en", "Rosario"]);
  });

  it("ignores case and surrounding punctuation", () => {
    const d = diffWords("hola mundo", "Hola, mundo.");
    expect(d.after.every((t) => t.kind === "same")).toBe(true);
  });

  it("handles words added at the end and removed at the start", () => {
    const d = diffWords("eh bueno gracias", "bueno gracias a todos");
    expect(words(d.before, "removed")).toEqual(["eh"]);
    expect(words(d.after, "added")).toEqual(["a", "todos"]);
  });

  it("keeps every word of both texts, in order", () => {
    const d = diffWords("a b c", "x b y");
    expect(d.before.map((t) => t.word)).toEqual(["a", "b", "c"]);
    expect(d.after.map((t) => t.word)).toEqual(["x", "b", "y"]);
  });
});
