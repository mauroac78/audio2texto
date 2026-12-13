import { describe, expect, it } from "vitest";
import {
  pickTranslator,
  translatorHint,
  translatorLabel,
  translatorName,
  translatorsFor,
  type TranslatorInfo,
} from "../translators";

const pairs = (codes: string[]) =>
  codes.flatMap((s) => codes.filter((t) => t !== s).map((t) => ({ source: s, target: t })));

const hymt3: TranslatorInfo = { id: "hymt3", pairs: pairs(["es", "en", "pt", "ja"]) };
const argos: TranslatorInfo = {
  id: "argos",
  pairs: [
    { source: "es", target: "en" },
    { source: "en", target: "es" },
  ],
};

describe("translators", () => {
  it("names the known translators plainly and falls back to the id", () => {
    expect(translatorLabel("hymt3")).toBe("Mejor calidad · Hy-MT3");
    expect(translatorLabel("argos")).toBe("Rápida · Argos");
    expect(translatorName("hymt3")).toBe("Hy-MT3");
    expect(translatorName("madlad")).toBe("madlad");
    expect(translatorName(null)).toBe("");
    expect(translatorHint("argos")).toContain("segundos");
    expect(translatorHint("madlad")).toBeNull();
  });

  it("offers only the translators that can do the pair", () => {
    const all = [hymt3, argos];
    expect(translatorsFor(all, "es", "en").map((t) => t.id)).toEqual(["hymt3", "argos"]);
    expect(translatorsFor(all, "es", "ja").map((t) => t.id)).toEqual(["hymt3"]);
    // Language detected later: any translator that reaches the target
    expect(translatorsFor(all, "", "es").map((t) => t.id)).toEqual(["hymt3", "argos"]);
    expect(translatorsFor(all, "es", "")).toEqual([]);
  });

  it("keeps the chosen translator while it can still be used, else the server default", () => {
    const both = [hymt3, argos];
    expect(pickTranslator(both, "argos", "hymt3")).toBe("argos");
    expect(pickTranslator(both, "", "hymt3")).toBe("hymt3");
    // Argos was picked, then the target changed to one only Hy-MT3 can do
    expect(pickTranslator([hymt3], "argos", "argos")).toBe("hymt3");
    expect(pickTranslator([], "argos", "hymt3")).toBe("");
  });
});
