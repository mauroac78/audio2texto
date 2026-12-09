import { SegmentItem, WordTimingItem } from "../api/client";

export interface ActiveKaraokePosition {
  segmentIndex: number;
  wordIndex: number;
}

export type WordKaraokeState = "active" | "spoken" | "upcoming";

const SEGMENT_TOLERANCE_SEC = 0.05;
const WORD_TOLERANCE_SEC = 0.02;

function pickSegmentIndex(segments: SegmentItem[], currentTime: number): number {
  const exactMatches: number[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (currentTime >= seg.start && currentTime <= seg.end) {
      exactMatches.push(i);
    }
  }
  if (exactMatches.length > 0) {
    const strict = exactMatches.find((idx) => currentTime < segments[idx].end);
    return strict ?? exactMatches[exactMatches.length - 1];
  }

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (
      currentTime >= seg.start - SEGMENT_TOLERANCE_SEC &&
      currentTime <= seg.end + SEGMENT_TOLERANCE_SEC
    ) {
      return i;
    }
  }
  return -1;
}

function pickWordIndex(words: WordTimingItem[], currentTime: number): number {
  if (words.length === 0) return -1;

  // Prefer an exact span first so boundary timestamps land cleanly on the new word
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (currentTime >= w.start && currentTime < w.end) {
      return i;
    }
  }

  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (
      currentTime >= w.start - WORD_TOLERANCE_SEC &&
      currentTime <= w.end + WORD_TOLERANCE_SEC
    ) {
      return i;
    }
  }

  // Keep steady highlight across short inter-word pauses within the same segment
  let lastStarted = -1;
  for (let i = 0; i < words.length; i += 1) {
    if (words[i].start <= currentTime) {
      lastStarted = i;
    } else {
      break;
    }
  }
  return lastStarted;
}

export function findActiveKaraokePosition(
  segments: SegmentItem[],
  currentTime: number
): ActiveKaraokePosition {
  if (segments.length === 0 || !Number.isFinite(currentTime) || currentTime < 0) {
    return { segmentIndex: -1, wordIndex: -1 };
  }

  const segmentIndex = pickSegmentIndex(segments, currentTime);
  if (segmentIndex < 0) {
    return { segmentIndex: -1, wordIndex: -1 };
  }

  const words = segments[segmentIndex].words || [];
  const wordIndex = pickWordIndex(words, currentTime);
  return { segmentIndex, wordIndex };
}

export function getWordKaraokeState(
  segIdx: number,
  wordIdx: number,
  active: ActiveKaraokePosition,
  word: WordTimingItem,
  currentTime: number
): WordKaraokeState {
  if (active.segmentIndex === segIdx && active.wordIndex === wordIdx) {
    return "active";
  }
  if (active.segmentIndex >= 0) {
    if (segIdx < active.segmentIndex) {
      return "spoken";
    }
    if (segIdx === active.segmentIndex && active.wordIndex >= 0 && wordIdx < active.wordIndex) {
      return "spoken";
    }
  }
  if (currentTime > word.end + WORD_TOLERANCE_SEC) {
    return "spoken";
  }
  return "upcoming";
}
