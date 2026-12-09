import { describe, expect, it } from "vitest";
import { SegmentItem } from "../../api/client";
import {
  computeContainerScrollTarget,
  findActiveKaraokePosition,
  getWordKaraokeState,
} from "../karaoke";

const SAMPLE_SEGMENTS: SegmentItem[] = [
  {
    id: 0,
    source_segment_id: 0,
    start: 0.0,
    end: 2.0,
    speaker: "SPEAKER_00",
    text: "Hola mundo hoy",
    translated_text: null,
    flags: [],
    words: [
      { start: 0.0, end: 0.5, word: "Hola" },
      { start: 0.7, end: 1.2, word: "mundo" },
      { start: 1.3, end: 1.9, word: "hoy" },
    ],
  },
  {
    id: 1,
    source_segment_id: 1,
    start: 2.4,
    end: 4.0,
    speaker: "SPEAKER_01",
    text: "Cómo estás",
    translated_text: null,
    flags: [],
    words: [
      { start: 2.4, end: 3.0, word: "Cómo" },
      { start: 3.1, end: 3.9, word: "estás" },
    ],
  },
  {
    id: 2,
    source_segment_id: 2,
    start: 4.5,
    end: 6.0,
    speaker: "SPEAKER_01",
    text: "Sin timestamps por palabra",
    translated_text: null,
    flags: [],
  },
];

describe("karaoke helpers", () => {
  it("returns -1 when segments are empty or currentTime is negative", () => {
    expect(findActiveKaraokePosition([], 1.0)).toEqual({ segmentIndex: -1, wordIndex: -1 });
    expect(findActiveKaraokePosition(SAMPLE_SEGMENTS, -0.2)).toEqual({
      segmentIndex: -1,
      wordIndex: -1,
    });
  });

  it("highlights the exact word at start and inside word intervals", () => {
    expect(findActiveKaraokePosition(SAMPLE_SEGMENTS, 0.0)).toEqual({
      segmentIndex: 0,
      wordIndex: 0,
    });
    expect(findActiveKaraokePosition(SAMPLE_SEGMENTS, 0.9)).toEqual({
      segmentIndex: 0,
      wordIndex: 1,
    });
    expect(findActiveKaraokePosition(SAMPLE_SEGMENTS, 3.5)).toEqual({
      segmentIndex: 1,
      wordIndex: 1,
    });
  });

  it("keeps last started word highlighted across micro-gaps within the same segment", () => {
    // Gap between "Hola" (ends 0.5) and "mundo" (starts 0.7) inside segment 0
    expect(findActiveKaraokePosition(SAMPLE_SEGMENTS, 0.6)).toEqual({
      segmentIndex: 0,
      wordIndex: 0,
    });
  });

  it("handles gaps between segments and segments without word timings", () => {
    // Gap between segment 0 (ends 2.0) and segment 1 (starts 2.4)
    expect(findActiveKaraokePosition(SAMPLE_SEGMENTS, 2.2)).toEqual({
      segmentIndex: -1,
      wordIndex: -1,
    });
    // Segment without words falls back to segment-level highlight
    expect(findActiveKaraokePosition(SAMPLE_SEGMENTS, 5.0)).toEqual({
      segmentIndex: 2,
      wordIndex: -1,
    });
  });

  it("classifies word states as spoken, active, and upcoming", () => {
    const active = { segmentIndex: 0, wordIndex: 1 };
    const words = SAMPLE_SEGMENTS[0].words!;
    expect(getWordKaraokeState(0, 0, active, words[0], 0.9)).toBe("spoken");
    expect(getWordKaraokeState(0, 1, active, words[1], 0.9)).toBe("active");
    expect(getWordKaraokeState(0, 2, active, words[2], 0.9)).toBe("upcoming");
    expect(
      getWordKaraokeState(1, 0, active, SAMPLE_SEGMENTS[1].words![0], 0.9)
    ).toBe("upcoming");
  });
});

describe("computeContainerScrollTarget", () => {
  it("returns null when container does not overflow", () => {
    expect(
      computeContainerScrollTarget({
        scrollTop: 0,
        scrollHeight: 400,
        clientHeight: 420,
        containerTop: 100,
        elementTop: 350,
        elementBottom: 374,
      })
    ).toBeNull();
  });

  it("returns null when active word is inside the safe reading zone", () => {
    // clientHeight=400 -> topZone=60 (15%), bottomZone=288 (72%)
    expect(
      computeContainerScrollTarget({
        scrollTop: 120,
        scrollHeight: 1200,
        clientHeight: 400,
        containerTop: 100,
        elementTop: 240, // relTop=140
        elementBottom: 264, // relBottom=164
      })
    ).toBeNull();
  });

  it("scrolls down and clamps when active word goes below bottom zone", () => {
    // relTop=340, relBottom=364 (> 288) -> target = 0 + 340 - 120 = 220
    expect(
      computeContainerScrollTarget({
        scrollTop: 0,
        scrollHeight: 1200,
        clientHeight: 400,
        containerTop: 100,
        elementTop: 440,
        elementBottom: 464,
      })
    ).toBe(220);

    // Clamps to maxScroll = 1200 - 400 = 800
    expect(
      computeContainerScrollTarget({
        scrollTop: 760,
        scrollHeight: 1200,
        clientHeight: 400,
        containerTop: 100,
        elementTop: 480,
        elementBottom: 504,
      })
    ).toBe(800);
  });

  it("scrolls up and clamps to 0 when seeking above top zone", () => {
    // relTop=20 (< 60) -> target = 400 + 20 - 120 = 300
    expect(
      computeContainerScrollTarget({
        scrollTop: 400,
        scrollHeight: 1200,
        clientHeight: 400,
        containerTop: 100,
        elementTop: 120,
        elementBottom: 144,
      })
    ).toBe(300);

    // Near top clamps to 0
    expect(
      computeContainerScrollTarget({
        scrollTop: 50,
        scrollHeight: 1200,
        clientHeight: 400,
        containerTop: 100,
        elementTop: 110,
        elementBottom: 134,
      })
    ).toBe(0);
  });
});
