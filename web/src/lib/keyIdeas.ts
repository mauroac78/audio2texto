import type { SegmentItem } from "../api/client";

export interface KeyIdea {
  segmentId: number;
  start: number;
  end: number;
  speaker: string | null;
  text: string;
}

export interface KeyIdeasOptions {
  min?: number;
  max?: number;
  ratio?: number;
}

const MIN_WORDS = 4;
const MIN_TERM_LENGTH = 3;

// Accent-free, lowercase (terms are compared after normalization)
const STOPWORDS = new Set(
  (
    // Spanish
    "que los las del por para con una uno unos unas como pero mas sus les este esta estos estas " +
    "ese esa esos esas eso esto aqui alli ahi muy hay fue ser son era han has hemos sin sobre " +
    "entre hasta desde cuando donde porque tambien ya asi bien todo toda todos todas otro otra " +
    "otros otras mismo misma algo nada cada solo cual cuales quien yo tu usted ustedes nosotros " +
    "ellos ellas ella mis tus nos vos lo le se al el la de en y o a es no si mi su sea estan esta " +
    "estamos estoy tiene tienen tener hace hacer puede pueden vamos va voy entonces bueno pues " +
    "digamos osea tipo decir dice dijo" +
    // English
    " the and for are but not you all any can had her was one our out has have his how its may " +
    "new now old see two way who did get let say she too use that with this from they will would " +
    "there their what about which when your been were into than them then these some just"
  ).split(/\s+/)
);

function normalize(word: string): string {
  return word.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function terms(text: string): string[] {
  return (normalize(text).match(/[\p{L}\p{N}]+/gu) || []).filter(
    (t) => t.length >= MIN_TERM_LENGTH && !STOPWORDS.has(t)
  );
}

/**
 * Extractive "key ideas": the most representative segments, scored by how much their
 * meaningful terms recur across the recording. Returned in chronological order.
 */
export function extractKeyIdeas(segments: SegmentItem[], opts: KeyIdeasOptions = {}): KeyIdea[] {
  const { min = 3, max = 8, ratio = 0.2 } = opts;

  const eligible = segments
    .filter((s) => !s.flags?.includes("possible_hallucination"))
    .filter((s) => s.text.trim().split(/\s+/).filter(Boolean).length >= MIN_WORDS)
    .map((s) => ({ seg: s, terms: terms(s.text) }));

  let chosen = eligible;
  if (eligible.length > max) {
    const freq = new Map<string, number>();
    for (const e of eligible) for (const t of e.terms) freq.set(t, (freq.get(t) || 0) + 1);

    const score = (ts: string[]) =>
      ts.length === 0 ? 0 : ts.reduce((acc, t) => acc + (freq.get(t) || 0), 0) / Math.sqrt(ts.length);

    const k = Math.min(max, Math.max(min, Math.round(eligible.length * ratio)));
    chosen = eligible
      .map((e) => ({ ...e, score: score(e.terms) }))
      .sort((a, b) => b.score - a.score || a.seg.start - b.seg.start)
      .slice(0, k);
  }

  return chosen
    .map(({ seg }) => ({
      segmentId: seg.id,
      start: seg.start,
      end: seg.end,
      speaker: seg.speaker,
      text: seg.text.trim(),
    }))
    .sort((a, b) => a.start - b.start);
}
