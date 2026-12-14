import { describe, expect, it } from "vitest";
import { getSpeakerPalette } from "../speakerColors";

describe("getSpeakerPalette", () => {
  it("assigns distinct deterministic palettes to SPEAKER_00, SPEAKER_01, SPEAKER_02", () => {
    const p0 = getSpeakerPalette("SPEAKER_00");
    const p1 = getSpeakerPalette("SPEAKER_01");
    const p2 = getSpeakerPalette("SPEAKER_02");
    expect(p0.borderHex).not.toBe(p1.borderHex);
    expect(p1.borderHex).not.toBe(p2.borderHex);
    expect(getSpeakerPalette("SPEAKER_00").key).toBe(p0.key);
  });

  it("returns the brand palette when speakerId is null", () => {
    const neutral = getSpeakerPalette(null);
    expect(neutral.key).toBe("brand");
    expect(neutral.activeWordClass).toContain("bg-brand-");
  });

  it("keeps voices apart from the brand and the review and search colors", () => {
    for (let i = 0; i < 6; i += 1) {
      const p = getSpeakerPalette(`SPEAKER_0${i}`);
      expect(["brand", "violet", "indigo", "amber", "yellow"]).not.toContain(p.key);
    }
  });
});
