import { formatClock } from "./format";
import { useEffect, useState } from "react";

const STAGE_LABELS: Record<string, string> = {
  queued: "En cola",
  extracting_audio: "Extrayendo audio",
  transcribing: "Transcribiendo",
  diarizing: "Identificando hablantes",
  translating: "Traduciendo",
  finalizing: "Finalizando",
};

export function stageLabel(stage: string | null | undefined): string {
  if (!stage) return "Esperando turno";
  return STAGE_LABELS[stage] ?? stage.replace(/_/g, " ");
}

/** Same clock format as everywhere else (lib/format). */
export function formatElapsed(seconds: number): string {
  return formatClock(seconds);
}

/**
 * Rough time left from how long it has taken so far; null until there is enough progress to guess.
 * Linear extrapolation: honest enough for a "~2 min" hint, never shown as exact.
 */
export function estimateRemainingSeconds(progressPct: number, elapsedSeconds: number): number | null {
  if (!Number.isFinite(progressPct) || progressPct < 5 || progressPct >= 100 || elapsedSeconds < 5) return null;
  return Math.round((elapsedSeconds * (100 - progressPct)) / progressPct);
}

/** "menos de 1 min", "~3 min", "~1 h 10 min". */
export function formatRemaining(seconds: number): string {
  if (seconds < 60) return "menos de 1 min";
  const m = Math.round(seconds / 60);
  if (m < 60) return `~${m} min`;
  return `~${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Paused and out of the way: nothing will happen to it until somebody resumes it. */
export function isHeld(job: { status: string; is_paused?: boolean }): boolean {
  return job.status === "queued" && job.is_paused === true;
}

/** Waiting for its turn or being processed right now. */
export function isInProgress(job: { status: string; is_paused?: boolean }): boolean {
  return ["queued", "running", "cancelling"].includes(job.status) && !isHeld(job);
}

interface TimedJob {
  status: string;
  is_paused?: boolean;
  created_at: string;
  updated_at?: string | null;
  started_at?: string | null;
  translating_to?: string | null;
}

/** Elapsed processing time (running) or waiting time (queued); null once the job is finished. */
export function elapsedInfo(job: TimedJob, nowMs: number): { label: string; seconds: number } | null {
  const running = job.status === "running" || job.status === "cancelling";
  if ((!running && job.status !== "queued") || isHeld(job)) return null;
  // A finished transcript waiting to be translated has been waiting since it was asked for, not uploaded
  const queuedSince = job.translating_to ? job.updated_at ?? job.created_at : job.created_at;
  const from = Date.parse((running && job.started_at) || queuedSince);
  if (!Number.isFinite(from)) return null;
  return {
    label: running ? "Procesando hace" : "En espera hace",
    seconds: Math.max(0, Math.round((nowMs - from) / 1000)),
  };
}

/** Current time that re-renders every second while `active`. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

/** The server counts places from 1, so the next one to start has nobody before it. */
export function queueLabel(position: number | null): string {
  if (!position) return "Esperando turno";
  return position === 1 ? "Es la próxima en empezar" : `Hay ${position - 1} antes`;
}
