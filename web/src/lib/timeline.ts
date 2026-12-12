import { SegmentItem, SpeakerInfo } from "../api/client";
import { voiceLabel } from "./metrics";
import { getSpeakerPalette, SpeakerPalette } from "./speakerColors";

export interface TimelineTrack {
  id: string;
  speakerId: string | null;
  label: string;
  speechSeconds: number;
  palette: SpeakerPalette;
  segments: SegmentItem[];
}

export function timeToPx(seconds: number, pxPerSecond: number): number {
  return Math.max(0, seconds * pxPerSecond);
}

export function pxToTime(px: number, pxPerSecond: number, durationSeconds: number): number {
  if (pxPerSecond <= 0 || durationSeconds <= 0) return 0;
  return Math.max(0, Math.min(durationSeconds, px / pxPerSecond));
}

export function chooseRulerStepSeconds(pxPerSecond: number): number {
  const candidates = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const minSpacingPx = 75;
  for (const step of candidates) {
    if (step * pxPerSecond >= minSpacingPx) {
      return step;
    }
  }
  return 600;
}

export function slicePeaksForInterval(
  peaks: number[],
  peaksPerSecond: number,
  startSec: number,
  endSec: number,
  targetBars: number
): number[] {
  const count = Math.max(1, Math.floor(targetBars));
  if (peaks.length === 0 || peaksPerSecond <= 0 || endSec <= startSec) {
    return new Array<number>(count).fill(0.35);
  }
  const startIdx = Math.max(0, Math.floor(startSec * peaksPerSecond));
  const endIdx = Math.min(peaks.length, Math.max(startIdx + 1, Math.ceil(endSec * peaksPerSecond)));
  const slice = peaks.slice(startIdx, endIdx);
  if (slice.length === 0) {
    return new Array<number>(count).fill(0.25);
  }

  const out: number[] = [];
  for (let b = 0; b < count; b += 1) {
    const from = Math.floor((b * slice.length) / count);
    const to = Math.max(from + 1, Math.floor(((b + 1) * slice.length) / count));
    let maxVal = 0;
    for (let j = from; j < to && j < slice.length; j += 1) {
      if (slice[j] > maxVal) maxVal = slice[j];
    }
    out.push(Math.round(maxVal * 1000) / 1000);
  }
  return out;
}

export function buildTimelineTracks(
  segments: SegmentItem[],
  speakers: SpeakerInfo[],
  speakerNames?: Record<string, string>
): TimelineTrack[] {
  const segBySpeaker = new Map<string, SegmentItem[]>();
  for (const seg of segments) {
    if (!seg.speaker) continue;
    const list = segBySpeaker.get(seg.speaker) || [];
    list.push(seg);
    segBySpeaker.set(seg.speaker, list);
  }

  // Voices added by hand that have no fragment yet get no empty track
  const speakerIds = speakers.length > 0
    ? speakers.map((s) => s.id).filter((id) => segBySpeaker.has(id))
    : Array.from(segBySpeaker.keys());

  if (speakerIds.length === 0) {
    const totalDur = segments.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0);
    return [
      {
        id: "__audio__",
        speakerId: null,
        label: "Audio",
        speechSeconds: totalDur,
        palette: getSpeakerPalette(null),
        segments,
      },
    ];
  }

  return speakerIds.map((spkId) => {
    const meta = speakers.find((s) => s.id === spkId);
    const spkSegs = segBySpeaker.get(spkId) || [];
    const custom = speakerNames?.[spkId]?.trim() || meta?.name?.trim();
    const speechSeconds =
      meta?.total_speech_seconds ??
      spkSegs.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0);
    return {
      id: spkId,
      speakerId: spkId,
      label: custom || voiceLabel(spkId),
      speechSeconds,
      palette: getSpeakerPalette(spkId),
      segments: spkSegs,
    };
  });
}
