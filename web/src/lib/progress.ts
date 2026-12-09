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

export function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

interface TimedJob {
  status: string;
  created_at: string;
  started_at?: string | null;
}

/** Elapsed processing time (running) or waiting time (queued); null once the job is finished. */
export function elapsedInfo(job: TimedJob, nowMs: number): { label: string; seconds: number } | null {
  const running = job.status === "running" || job.status === "cancelling";
  if (!running && job.status !== "queued") return null;
  const from = Date.parse((running && job.started_at) || job.created_at);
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
