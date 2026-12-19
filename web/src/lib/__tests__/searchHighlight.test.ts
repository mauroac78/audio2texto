import { describe, expect, it } from "vitest";
import { highlightParts } from "../searchHighlight";

const hits = (text: string, query: string) =>
  highlightParts(text, query)
    .filter((p) => p.hit)
    .map((p) => p.text);

describe("highlightParts", () => {
  it("marks every word, with or without accents and capitals", () => {
    expect(hits("La Reunión del presupuesto", "REUNION presupuesto")).toEqual(["Reunión", "presupuesto"]);
    expect(hits("reuniones y reunión", "reunión")).toEqual(["reunion", "reunión"]);
  });

  it("keeps the text whole and marks nothing without a match", () => {
    const text = "Año ﬁnal 😀 fin";
    expect(highlightParts(text, "fin").map((p) => p.text).join("")).toBe(text);
    expect(hits("hola", "a")).toEqual([]);
    expect(highlightParts("", "x")).toEqual([]);
  });
});
