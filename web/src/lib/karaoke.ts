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

export interface ScrollContainerMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  containerTop: number;
  elementTop: number;
  elementBottom: number;
}

export function computeContainerScrollTarget(
  metrics: ScrollContainerMetrics,
  options?: {
    topZoneRatio?: number;
    bottomZoneRatio?: number;
    targetOffsetRatio?: number;
  }
): number | null {
  const {
    scrollTop,
    scrollHeight,
    clientHeight,
    containerTop,
    elementTop,
    elementBottom,
  } = metrics;

  if (clientHeight <= 0 || scrollHeight <= clientHeight + 1) {
    return null;
  }

  const topZone = clientHeight * (options?.topZoneRatio ?? 0.15);
  const bottomZone = clientHeight * (options?.bottomZoneRatio ?? 0.72);
  const targetOffset = clientHeight * (options?.targetOffsetRatio ?? 0.3);

  const relTop = elementTop - containerTop;
  const relBottom = elementBottom - containerTop;

  if (relTop >= topZone && relBottom <= bottomZone) {
    return null;
  }

  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  let desired = Math.max(0, Math.min(maxScroll, scrollTop + relTop - targetOffset));
  // Guard against upward scroll if a tall element overflows past bottomZone
  if (relBottom > bottomZone && relTop >= topZone && desired <= scrollTop) {
    desired = Math.max(0, Math.min(maxScroll, scrollTop + (relBottom - bottomZone)));
  }

  if (Math.abs(desired - scrollTop) < 2) {
    return null;
  }
  return Math.round(desired);
}

export function splitWords(text: string): string[] {
  return text.split(/\s+/).filter((w) => w.length > 0);
}

/**
 * Estimates which word of an untimed text (e.g. a translation) is being "spoken",
 * spreading the segment's time span across words proportionally to their length.
 * Returns -1 before the segment, words.length once it is over.
 */
export function estimateInterpolatedWordIndex(
  words: string[],
  segStart: number,
  segEnd: number,
  currentTime: number
): number {
  if (words.length === 0 || currentTime < segStart) return -1;
  const span = segEnd - segStart;
  if (span <= 0 || currentTime >= segEnd) return words.length;
  const weights = words.map((w) => w.length + 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const target = ((currentTime - segStart) / span) * total;
  let acc = 0;
  for (let i = 0; i < weights.length; i += 1) {
    acc += weights[i];
    if (target < acc) return i;
  }
  return words.length - 1;
}
