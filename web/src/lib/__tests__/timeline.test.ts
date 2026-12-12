import { describe, expect, it } from "vitest";
import {
  buildTimelineTracks,
  chooseRulerStepSeconds,
  pxToTime,
  slicePeaksForInterval,
  timeToPx,
} from "../timeline";

describe("timeline geometry & peak slicing", () => {
  it("converts between seconds and pixels and clamps pxToTime to [0, duration]", () => {
    expect(timeToPx(10, 40)).toBe(400);
    expect(pxToTime(200, 40, 60)).toBe(5);
    expect(pxToTime(-50, 40, 60)).toBe(0);
    expect(pxToTime(9999, 40, 60)).toBe(60);
  });

  it("picks human-readable ruler tick intervals according to zoom level", () => {
    expect(chooseRulerStepSeconds(150)).toBe(1);
    expect(chooseRulerStepSeconds(30)).toBe(5);
    expect(chooseRulerStepSeconds(3)).toBe(30);
  });

  it("slices and downsamples peaks accurately for a time interval", () => {
    const peaks = [0.1, 0.2, 0.8, 0.9, 0.4, 0.3, 0.05, 0.05, 0.6, 0.7];
    // 2 peaks/sec -> [1.0s, 3.0s] spans indices 2..6 -> [0.8, 0.9, 0.4, 0.3]
    const bars = slicePeaksForInterval(peaks, 2, 1.0, 3.0, 2);
    expect(bars).toEqual([0.9, 0.4]);
  });

  it("builds one track per diarized speaker or a single Audio track when undiarized", () => {
    const diarTracks = buildTimelineTracks(
      [
        { id: 0, source_segment_id: 0, start: 0, end: 2, speaker: "SPEAKER_00", text: "Hola", translated_text: null, flags: [] },
        { id: 1, source_segment_id: 1, start: 2, end: 5, speaker: "SPEAKER_01", text: "Buenas", translated_text: null, flags: [] },
      ],
      [
        { id: "SPEAKER_00", total_speech_seconds: 2 },
        { id: "SPEAKER_01", total_speech_seconds: 3 },
      ],
      { SPEAKER_00: "Ana" }
    );
    expect(diarTracks).toHaveLength(2);
    expect(diarTracks[0].label).toBe("Ana");
    expect(diarTracks[0].segments).toHaveLength(1);
    expect(diarTracks[1].label).toBe("Voz 2");

    // A voice added by hand with no fragment yet gets no empty track
    const withEmpty = buildTimelineTracks(
      [{ id: 0, source_segment_id: 0, start: 0, end: 2, speaker: "SPEAKER_00", text: "Hola", translated_text: null, flags: [] }],
      [
        { id: "SPEAKER_00", total_speech_seconds: 2 },
        { id: "SPEAKER_03", total_speech_seconds: 0 },
      ]
    );
    expect(withEmpty.map((t) => t.id)).toEqual(["SPEAKER_00"]);

    const monoTracks = buildTimelineTracks(
      [{ id: 0, source_segment_id: 0, start: 0, end: 4, speaker: null, text: "Texto", translated_text: null, flags: [] }],
      []
    );
    expect(monoTracks).toHaveLength(1);
    expect(monoTracks[0].id).toBe("__audio__");
    expect(monoTracks[0].label).toBe("Audio");
  });
});
