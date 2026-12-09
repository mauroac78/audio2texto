import React, { useCallback, useEffect, useState } from "react";
import { ApiClientError, Audio2TextClient, JobSummary } from "../api/client";

interface JobListProps {
  client: Audio2TextClient;
  selectedJobId: string | null;
  onSelectJob: (jobId: string) => void;
  onOpenMetrics?: (jobId: string) => void;
  refreshSignal: number;
}

const ACTIVE_STATUSES = new Set(["queued", "running", "cancelling"]);

const STATUS_BADGE: Record<JobSummary["status"], string> = {
  queued: "bg-slate-700 text-slate-200",
  running: "bg-sky-600/30 text-sky-300 border border-sky-500/40",
  cancelling: "bg-amber-600/30 text-amber-300 border border-amber-500/40",
  completed: "bg-emerald-600/25 text-emerald-300 border border-emerald-500/40",
  failed: "bg-rose-600/25 text-rose-300 border border-rose-500/40",
  cancelled: "bg-slate-800 text-slate-400",
};

export const JobList: React.FC<JobListProps> = ({
  client,
  selectedJobId,
  onSelectJob,
  onOpenMetrics,
  refreshSignal,
}) => {
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  const fetchJobs = useCallback(async () => {
    try {
      const resp = await client.listJobs({
        limit: 50,
        status: statusFilter || undefined,
        q: search.trim() || undefined,
      });
      setJobs(resp.items);
      setTotal(resp.total);
    } catch {
      // Transient polling errors are ignored silently until next tick
    }
  }, [client, statusFilter, search]);

  useEffect(() => {
    void fetchJobs();
  }, [fetchJobs, refreshSignal]);

  const hasActive = jobs.some((j) => ACTIVE_STATUSES.has(j.status));

  useEffect(() => {
    if (!hasActive) return;
    let timerId: number | undefined;
    const schedule = () => {
      const delay = document.hidden ? 10000 : 2000;
      timerId = window.setTimeout(async () => {
        await fetchJobs();
        schedule();
      }, delay);
    };
    schedule();
    const onVis = () => {
      if (!document.hidden) {
        void fetchJobs();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      if (timerId !== undefined) window.clearTimeout(timerId);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [hasActive, fetchJobs]);

  const handleAction = async (
    e: React.MouseEvent,
    fn: () => Promise<unknown>
  ) => {
    e.stopPropagation();
    setActionError(null);
    try {
      await fn();
      await fetchJobs();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setActionError(`${err.code}: ${err.message}`);
      }
    }
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 shadow-lg">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-white">
          Historial <span className="text-xs font-normal text-slate-400">({total})</span>
        </h2>
        <button
          type="button"
          onClick={() => void fetchJobs()}
          className="rounded border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
        >
          Actualizar
        </button>
      </div>

      <div className="mb-3 flex flex-col gap-2 sm:flex-row">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por archivo..."
          className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-white placeholder-slate-500"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-200"
        >
          <option value="">Todos</option>
          <option value="queued">En cola</option>
          <option value="running">Procesando</option>
          <option value="completed">Completados</option>
          <option value="failed">Fallidos</option>
          <option value="cancelled">Cancelados</option>
        </select>
      </div>

      {actionError && (
        <div className="mb-3 rounded border border-rose-500/40 bg-rose-950/50 px-3 py-1.5 text-xs text-rose-200">
          {actionError}
        </div>
      )}

      {jobs.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">
          Todavía no hay trabajos registrados.
        </p>
      ) : (
        <ul className="space-y-2">
          {jobs.map((job) => {
            const isActive = ACTIVE_STATUSES.has(job.status);
            const isSelected = job.id === selectedJobId;
            return (
              <li
                key={job.id}
                onClick={() => onSelectJob(job.id)}
                className={`cursor-pointer rounded-xl border p-3 transition ${
                  isSelected
                    ? "border-sky-500 bg-slate-800/80"
                    : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-white">
                      {job.original_filename}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      {new Date(job.created_at).toLocaleString()}
                      {job.stage ? ` · ${job.stage}` : ""}
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
                      {job.model_size && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-sky-300">
                          modelo: {job.model_size}
                        </span>
                      )}
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                        idioma: {job.detected_language || job.requested_language || "auto"}
                      </span>
                      {job.device && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-400">
                          {job.device}
                          {job.compute_type ? `·${job.compute_type}` : ""}
                        </span>
                      )}
                      {job.enable_diarization && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-indigo-300">
                          hablantes
                        </span>
                      )}
                      {job.translate_to && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-emerald-300">
                          → {job.translate_to}
                        </span>
                      )}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_BADGE[job.status]}`}
                  >
                    {job.status}
                  </span>
                </div>

                {isActive && (
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-sky-500 transition-all"
                      style={{ width: `${job.progress_pct}%` }}
                    />
                  </div>
                )}

                <div className="mt-2 flex flex-wrap gap-2">
                  {isActive && (
                    <button
                      type="button"
                      onClick={(e) => void handleAction(e, () => client.cancelJob(job.id))}
                      className="rounded border border-amber-500/40 px-2 py-0.5 text-xs text-amber-300 hover:bg-amber-950/40"
                    >
                      Cancelar
                    </button>
                  )}
                  {(job.status === "failed" || job.status === "cancelled") && (
                    <button
                      type="button"
                      onClick={(e) => void handleAction(e, () => client.retryJob(job.id))}
                      className="rounded border border-sky-500/40 px-2 py-0.5 text-xs text-sky-300 hover:bg-sky-950/40"
                    >
                      Reintentar
                    </button>
                  )}
                  {job.status === "completed" && onOpenMetrics && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenMetrics(job.id);
                      }}
                      className="rounded border border-emerald-500/40 px-2 py-0.5 text-xs text-emerald-300 hover:bg-emerald-950/40"
                    >
                      Métricas
                    </button>
                  )}
                  {!isActive && (
                    <button
                      type="button"
                      onClick={(e) => void handleAction(e, () => client.deleteJob(job.id))}
                      className="rounded border border-rose-500/30 px-2 py-0.5 text-xs text-rose-300 hover:bg-rose-950/40"
                    >
                      Eliminar
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
