import { JobDetail, JobResult } from "../api/client";

export interface StageMetric {
  key: string;
  label: string;
  seconds: number;
  pct: number;
}

export interface SpeakerMetric {
  id: string;
  displayName: string;
  speechSeconds: number;
  speechPct: number;
  wordCount: number;
  segmentCount: number;
}

export interface RunMetricsSummary {
  wordCount: number;
  segmentCount: number;
  speakerCount: number;
  durationSeconds: number;
  wordsPerMinute: number | null;
  totalProcessingSeconds: number;
  modelLoadSeconds: number | null;
  rtf: number | null;
  speedupFactor: number | null;
  stages: StageMetric[];
  reusedLayers: string[];
  savedSecondsEstimate: number | null;
  speakerStats: SpeakerMetric[];
}

const STAGE_ORDER = ["extracting_audio", "transcribing", "diarizing", "translating"];

const STAGE_LABELS: Record<string, string> = {
  extracting_audio: "Extracción de audio",
  transcribing: "Transcripción (ASR)",
  diarizing: "Diarización (hablantes)",
  translating: "Traducción",
};

function countTokens(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function resolveSpeakerDisplayName(
  speakerId: string,
  result: JobResult | null
): string {
  const mapped = result?.speaker_names?.[speakerId]?.trim();
  if (mapped) return mapped;
  const fromList = result?.speakers?.find((s) => s.id === speakerId)?.name?.trim();
  return fromList || voiceLabel(speakerId);
}

/** "Voz 3" for SPEAKER_02: tied to the id, so joining or adding voices never renumbers the others. */
export function voiceLabel(speakerId: string): string {
  const m = speakerId.match(/(\d+)$/);
  return m ? `Voz ${Number(m[1]) + 1}` : speakerId;
}

export function computeRunMetrics(
  detail: JobDetail,
  result: JobResult | null
): RunMetricsSummary {
  const metricsObj = detail.metrics || result?.metrics || null;
  const durationSeconds = detail.duration_seconds ?? result?.duration_seconds ?? 0;

  let wordCount = 0;
  let segmentCount = 0;

  if (result) {
    segmentCount = result.segments.length;
    if (result.segments.length > 0) {
      wordCount = result.segments.reduce((acc, seg) => {
        const segWords = seg.words && seg.words.length > 0 ? seg.words.length : countTokens(seg.text);
        return acc + segWords;
      }, 0);
    } else {
      wordCount = countTokens(result.full_text);
    }
  } else {
    wordCount = typeof metricsObj?.word_count === "number" ? metricsObj.word_count : 0;
    segmentCount = typeof metricsObj?.segment_count === "number" ? metricsObj.segment_count : 0;
  }

  const rawStages = metricsObj?.stage_seconds || {};
  const orderedKeys = [
    ...STAGE_ORDER.filter((k) => k in rawStages),
    ...Object.keys(rawStages).filter((k) => !STAGE_ORDER.includes(k)),
  ];
  const totalProcessingSeconds =
    Math.round(
      orderedKeys.reduce((sum, k) => sum + Math.max(0, Number(rawStages[k] || 0)), 0) * 1000
    ) / 1000;

  const stages: StageMetric[] = orderedKeys.map((key) => {
    const sec = Math.max(0, Number(rawStages[key] || 0));
    const pct =
      totalProcessingSeconds > 0
        ? Math.round((sec / totalProcessingSeconds) * 1000) / 10
        : 0;
    return {
      key,
      label: STAGE_LABELS[key] || key,
      seconds: Math.round(sec * 1000) / 1000,
      pct,
    };
  });

  const modelLoadSeconds =
    typeof metricsObj?.model_load_seconds === "number" ? metricsObj.model_load_seconds : null;

  let rtf: number | null = typeof metricsObj?.rtf === "number" ? metricsObj.rtf : null;
  if (rtf === null && durationSeconds > 0 && totalProcessingSeconds > 0) {
    rtf = Math.round((totalProcessingSeconds / durationSeconds) * 10000) / 10000;
  }
  const speedupFactor =
    rtf !== null && rtf > 0 ? Math.round((1 / rtf) * 10) / 10 : null;

  const wordsPerMinute =
    durationSeconds > 0 ? Math.round((wordCount / (durationSeconds / 60)) * 10) / 10 : null;

  const reusedLayers = Array.isArray(metricsObj?.reused_layers)
    ? metricsObj.reused_layers
    : [];
  const savedSecondsEstimate =
    detail.reuse?.saved_seconds_estimate ??
    (typeof metricsObj?.saved_seconds_estimate === "number"
      ? metricsObj.saved_seconds_estimate
      : null);

  // Speaker breakdown
  const perSpeakerCounts = new Map<string, { words: number; segments: number; speech: number }>();
  if (result) {
    for (const seg of result.segments) {
      if (!seg.speaker) continue;
      const cur = perSpeakerCounts.get(seg.speaker) || { words: 0, segments: 0, speech: 0 };
      const segWords = seg.words && seg.words.length > 0 ? seg.words.length : countTokens(seg.text);
      cur.words += segWords;
      cur.segments += 1;
      cur.speech += Math.max(0, seg.end - seg.start);
      perSpeakerCounts.set(seg.speaker, cur);
    }
  }

  const baseSpeakerIds = result?.speakers?.length
    ? result.speakers.map((s) => s.id)
    : Array.from(perSpeakerCounts.keys());

  const totalSpeechAll =
    result?.speakers?.reduce((acc, s) => acc + Math.max(0, s.total_speech_seconds), 0) ||
    Array.from(perSpeakerCounts.values()).reduce((acc, v) => acc + v.speech, 0);

  const speakerStats: SpeakerMetric[] = baseSpeakerIds.map((id) => {
    const spkMeta = result?.speakers?.find((s) => s.id === id);
    const counts = perSpeakerCounts.get(id) || { words: 0, segments: 0, speech: 0 };
    const speechSeconds = spkMeta ? spkMeta.total_speech_seconds : counts.speech;
    const denom = totalSpeechAll > 0 ? totalSpeechAll : durationSeconds;
    const speechPct = denom > 0 ? Math.round((speechSeconds / denom) * 1000) / 10 : 0;
    return {
      id,
      displayName: resolveSpeakerDisplayName(id, result),
      speechSeconds: Math.round(speechSeconds * 100) / 100,
      speechPct,
      wordCount: counts.words,
      segmentCount: counts.segments,
    };
  });

  const speakerCount = result
    ? speakerStats.length
    : typeof metricsObj?.speaker_count === "number"
    ? metricsObj.speaker_count
    : 0;

  return {
    wordCount,
    segmentCount,
    speakerCount,
    durationSeconds,
    wordsPerMinute,
    totalProcessingSeconds,
    modelLoadSeconds,
    rtf,
    speedupFactor,
    stages,
    reusedLayers,
    savedSecondsEstimate,
    speakerStats,
  };
}
