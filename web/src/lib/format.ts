// One place for how times, durations and languages read in the interface.

/** Clock time: "3:15" or "1:02:03". Used for media positions and durations everywhere. */
export function formatClock(seconds: number | null | undefined): string {
  const safe = typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

/** Spoken-length clock for screen readers: "1 min 23 s". */
export function formatClockForSpeech(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h ? `${h} h` : "", m ? `${m} min` : "", `${s} s`].filter(Boolean).join(" ");
}

const numberFmt = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 });

/** Processing time with one decimal: "75,9 s", or "2 min 10 s" past a minute. */
export function formatProcessingSeconds(seconds: number): string {
  if (seconds < 60) return `${numberFmt.format(seconds)} s`;
  return formatClockForSpeech(seconds);
}

export function formatNumber(n: number): string {
  return n.toLocaleString("es-AR");
}

/** "2,6× más rápido que el audio" from a real-time factor (processing time / audio time). */
export function speedLabel(rtf: number | null | undefined): string | null {
  if (typeof rtf !== "number" || !Number.isFinite(rtf) || rtf <= 0) return null;
  const factor = 1 / rtf;
  if (factor >= 1) return `${numberFmt.format(factor)}× más rápido que el audio`;
  return `${numberFmt.format(rtf)}× la duración del audio`;
}

let languageNames: Intl.DisplayNames | null = null;
try {
  languageNames = new Intl.DisplayNames(["es"], { type: "language" });
} catch {
  languageNames = null;
}

/** "Español", "Inglés"… from an ISO code; the code itself when the browser can't name it. */
export function languageName(code: string | null | undefined): string {
  if (!code) return "";
  try {
    const name = languageNames?.of(code);
    if (name && name.toLowerCase() !== code.toLowerCase()) return name.charAt(0).toUpperCase() + name.slice(1);
  } catch {
    // Invalid code: fall through
  }
  return code;
}

const relativeFmt = new Intl.RelativeTimeFormat("es", { numeric: "auto" });

/** "hace 5 minutos", "ayer", or a date for anything older than a week. */
export function relativeTime(iso: string, nowMs: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const diff = Math.round((t - nowMs) / 1000);
  const abs = Math.abs(diff);
  if (abs < 45) return "recién";
  if (abs < 3600) return relativeFmt.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return relativeFmt.format(Math.round(diff / 3600), "hour");
  if (abs < 7 * 86400) return relativeFmt.format(Math.round(diff / 86400), "day");
  return new Date(t).toLocaleDateString("es-AR", { day: "numeric", month: "short", year: "numeric" });
}

export function formatDateTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  return new Date(t).toLocaleString("es-AR", { dateStyle: "medium", timeStyle: "short" });
}

/** "19 de diciembre de 2026" from an ISO date without time, the same day in every time zone. */
export function formatDay(isoDate: string): string {
  const t = Date.parse(`${isoDate}T12:00:00`);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString("es-AR", { dateStyle: "long" }) : "";
}

export function formatMegabytes(bytes: number): string {
  return `${numberFmt.format(bytes / (1024 * 1024))} MB`;
}

export const ROLE_LABEL: Record<"user" | "admin", string> = { user: "Usuario", admin: "Administrador" };

export type JobStatus = "queued" | "running" | "cancelling" | "completed" | "failed" | "cancelled";

/** Status of a transcription (feminine: "la transcripción"). */
export const STATUS_LABEL: Record<JobStatus, string> = {
  queued: "En cola",
  running: "Procesando",
  cancelling: "Cancelando",
  completed: "Completada",
  failed: "Falló",
  cancelled: "Cancelada",
};

/** Status as people see it: a pause is not a status of its own for the server. */
export function jobStatusLabel(job: { status: JobStatus; is_paused?: boolean }): string {
  if (job.is_paused && job.status === "queued") return "En pausa";
  if (job.is_paused && job.status === "running") return "Pausando";
  return STATUS_LABEL[job.status];
}

export function statusLabel(status: string): string {
  return (STATUS_LABEL as Record<string, string>)[status] ?? status;
}

const DEVICE_LABEL: Record<string, string> = { cuda: "Placa de video (GPU)", cpu: "Procesador (CPU)" };

export function deviceLabel(device: string | null | undefined): string {
  if (!device) return "—";
  const d = device.toLowerCase();
  if (d.startsWith("cuda")) return DEVICE_LABEL.cuda;
  return DEVICE_LABEL[d] ?? device;
}
