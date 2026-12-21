import type { JobSummary } from "../api/client";

const NOTIFY_KEY = "a2t_notify_finished";
const ACTIVE = new Set<JobSummary["status"]>(["queued", "running", "cancelling"]);

/**
 * Whether this browser can show notices from an open page. Outside https and localhost it has no
 * Notification, and Chrome on Android has it but only lets a service worker use it.
 */
export function canNotify(): boolean {
  return typeof window !== "undefined" && "Notification" in window && window.isSecureContext && !/Android/i.test(navigator.userAgent);
}

/** The person asked for notices and the browser still allows them. */
export function notifyEnabled(): boolean {
  if (!canNotify() || Notification.permission !== "granted") return false;
  try {
    return localStorage.getItem(NOTIFY_KEY) === "1";
  } catch {
    return false;
  }
}

/** Turns the notices on or off, asking the browser if needed. Says whether they are on. */
export async function setNotifyEnabled(on: boolean): Promise<boolean> {
  const allowed = on && canNotify() && (await Notification.requestPermission()) === "granted";
  try {
    localStorage.setItem(NOTIFY_KEY, allowed ? "1" : "0");
  } catch {
    // storage unavailable
  }
  return allowed;
}

/**
 * Remembers which jobs were being processed, and tells which ones have ended since the last look.
 * A finished transcript that was being translated comes back with ``translating_to`` still set.
 */
export function createFinishedTracker(): (jobs: JobSummary[]) => JobSummary[] {
  const active = new Map<string, string | null>();
  return (jobs) => {
    const finished: JobSummary[] = [];
    for (const job of jobs) {
      // An administrator sees everybody's jobs: the notices are only for their own
      if (job.is_mine === false) continue;
      if (ACTIVE.has(job.status)) active.set(job.id, job.translating_to ?? null);
      else if (active.has(job.id)) {
        const translatingTo = active.get(job.id) ?? null;
        active.delete(job.id);
        if (job.status !== "cancelled") finished.push(translatingTo ? { ...job, translating_to: translatingTo } : job);
      }
    }
    return finished;
  };
}

function noticeTitle(job: JobSummary): string {
  if (job.translating_to) {
    return job.translate_to === job.translating_to ? "Traducción lista" : "La traducción no terminó";
  }
  return job.status === "completed" ? "Transcripción lista" : "No se pudo transcribir";
}

/** One notice per job, only when the person is looking at something else. */
export function notifyFinished(jobs: JobSummary[], onOpen: (jobId: string) => void): void {
  if (jobs.length === 0 || !notifyEnabled() || (!document.hidden && document.hasFocus())) return;
  for (const job of jobs) {
    const title = noticeTitle(job);
    try {
      const notice = new Notification(title, { body: job.original_filename, tag: job.id, icon: "/favicon.png" });
      notice.onclick = () => {
        window.focus();
        onOpen(job.id);
        notice.close();
      };
    } catch {
      // This browser does not let a page show them
    }
  }
}
