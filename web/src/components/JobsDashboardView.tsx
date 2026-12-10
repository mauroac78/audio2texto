import React, { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "./ConfirmDialog";
import { FavoriteButton } from "./FavoriteButton";
import { ApiClientError, Audio2TextClient, JobSummary } from "../api/client";
import { IconAudioFile, IconPlus, IconRefresh, IconSearch, IconVideoFile } from "./icons";
import { resolveMediaKind } from "../lib/mediaKind";
import { PendingFavorites, settlePendingFavorite, withPendingFavorite } from "../lib/favorites";
import { elapsedInfo, formatElapsed, stageLabel, useNow } from "../lib/progress";

interface JobsDashboardViewProps {
  client: Audio2TextClient;
  selectedJobId: string | null;
  onOpenJobInEditor: (jobId: string) => void;
  onOpenMetrics: (jobId: string) => void;
  onNewTranscription: () => void;
  onCountsChange?: (counts: { total: number; active: number }) => void;
  refreshSignal: number;
}

type StatusFilter = "all" | "favorites" | "active" | "completed" | "failed" | "cancelled";

const ACTIVE_STATUSES = new Set<JobSummary["status"]>(["queued", "running", "cancelling"]);

const FILTERS: Array<{ key: StatusFilter; label: string }> = [
  { key: "all", label: "Todos" },
  { key: "favorites", label: "Favoritas ★" },
  { key: "active", label: "En curso" },
  { key: "completed", label: "Completados" },
  { key: "failed", label: "Fallidos" },
  { key: "cancelled", label: "Cancelados" },
];

const STATUS_LABEL: Record<JobSummary["status"], string> = {
  queued: "En cola",
  running: "Procesando",
  cancelling: "Cancelando",
  completed: "Completado",
  failed: "Fallido",
  cancelled: "Cancelado",
};

const STATUS_TEXT_CLASS: Record<JobSummary["status"], string> = {
  queued: "text-slate-600 dark:text-slate-300",
  running: "text-indigo-600 dark:text-indigo-300",
  cancelling: "text-amber-600 dark:text-amber-300",
  completed: "text-emerald-600 dark:text-emerald-400",
  failed: "text-rose-600 dark:text-rose-400",
  cancelled: "text-slate-500 dark:text-slate-400",
};

function progressFillClass(status: JobSummary["status"]): string {
  if (status === "failed") return "bg-rose-500";
  if (status === "cancelled" || status === "cancelling") return "bg-amber-500";
  return "bg-indigo-500";
}

export function formatDuration(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return null;
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const chip =
  "rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-600 dark:border-slate-700/70 dark:bg-slate-800/70 dark:text-slate-300";

const actionBtn =
  "rounded-md border px-2 py-1 text-[11px] font-medium transition";

export const JobsDashboardView: React.FC<JobsDashboardViewProps> = ({
  client,
  selectedJobId,
  onOpenJobInEditor,
  onOpenMetrics,
  onNewTranscription,
  onCountsChange,
  refreshSignal,
}) => {
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [loaded, setLoaded] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<JobSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const pendingFavoritesRef = useRef<PendingFavorites>(new Map());
  const onCountsChangeRef = useRef(onCountsChange);
  onCountsChangeRef.current = onCountsChange;

  const fetchJobs = useCallback(async () => {
    try {
      const q = search.trim() || undefined;
      const serverStatus =
        filter === "completed" || filter === "failed" || filter === "cancelled" ? filter : undefined;
      const resp = await client.listJobs({
        limit: 100,
        status: serverStatus,
        q,
        favorite: filter === "favorites",
      });
      const pending = pendingFavoritesRef.current;
      const items = resp.items
        .map((j) => withPendingFavorite(j, pending))
        .filter((j) => (filter === "active" ? ACTIVE_STATUSES.has(j.status) : true))
        .filter((j) => (filter === "favorites" ? j.is_favorite : true));
      setJobs(items);
      setTotal(filter === "active" ? items.length : resp.total - (resp.items.length - items.length));
      setLoaded(true);

      if (filter === "all" && !q) {
        onCountsChangeRef.current?.({
          total: resp.total,
          active: resp.items.filter((j) => ACTIVE_STATUSES.has(j.status)).length,
        });
      }
    } catch {
      // Transient polling errors are ignored until next tick
    }
  }, [client, filter, search]);

  useEffect(() => {
    void fetchJobs();
  }, [fetchJobs, refreshSignal]);

  const hasActive = jobs.some((j) => ACTIVE_STATUSES.has(j.status));
  const now = useNow(hasActive);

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
      if (!document.hidden) void fetchJobs();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      if (timerId !== undefined) window.clearTimeout(timerId);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [hasActive, fetchJobs]);

  const handleAction = async (e: React.MouseEvent, fn: () => Promise<unknown>) => {
    e.stopPropagation();
    setActionError(null);
    try {
      await fn();
      await fetchJobs();
    } catch (err) {
      setActionError(
        err instanceof ApiClientError ? `${err.code}: ${err.message}` : "No se pudo completar la acción."
      );
    }
  };

  const toggleFavorite = async (job: JobSummary) => {
    const pending = pendingFavoritesRef.current;
    const next = !(pending.get(job.id) ?? job.is_favorite);
    const applyLocal = (value: boolean) => {
      if (filter === "favorites" && !value) {
        setJobs((prev) => prev.filter((j) => j.id !== job.id));
        setTotal((t) => Math.max(0, t - 1));
      } else {
        setJobs((prev) => prev.map((j) => (j.id === job.id ? { ...j, is_favorite: value } : j)));
      }
    };
    pending.set(job.id, next);
    setActionError(null);
    applyLocal(next);
    try {
      await client.setFavorite(job.id, next);
      settlePendingFavorite(pending, job.id, next);
    } catch (err) {
      settlePendingFavorite(pending, job.id, next);
      if (!pending.has(job.id)) {
        // Revert only this job; a row dropped from the Favoritas view comes back on refetch
        if (filter === "favorites" && !next) void fetchJobs();
        else applyLocal(!next);
      }
      setActionError(
        err instanceof ApiClientError ? `${err.code}: ${err.message}` : "No se pudo actualizar el favorito."
      );
    }
  };

  const cancelDelete = useCallback(() => {
    if (!deleting) setPendingDelete(null);
  }, [deleting]);

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setActionError(null);
    try {
      await client.deleteJob(pendingDelete.id);
      await fetchJobs();
    } catch (err) {
      setActionError(
        err instanceof ApiClientError ? `${err.code}: ${err.message}` : "No se pudo eliminar el trabajo."
      );
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1400px] px-6 py-6">
      <ConfirmDialog
        open={pendingDelete !== null}
        title="¿Eliminar este trabajo?"
        message={
          <>
            <p className="break-all font-medium text-slate-900 dark:text-white">
              {pendingDelete?.original_filename}
            </p>
            <p className="mt-2">
              Se borrarán la transcripción, la traducción, el audio y las métricas. Esta acción no se
              puede deshacer.
            </p>
          </>
        }
        confirmLabel={deleting ? "Eliminando..." : "Eliminar"}
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={cancelDelete}
      />
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Jobs{" "}
            <span className="text-base font-normal text-slate-400 dark:text-slate-500">
              — viendo {jobs.length} de {total} trabajos
            </span>
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchJobs()}
            className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <IconRefresh className="h-3.5 w-3.5" />
            Actualizar
          </button>
          <button
            type="button"
            onClick={onNewTranscription}
            className="flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500"
          >
            <IconPlus className="h-3.5 w-3.5" />
            Nueva transcripción
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="mt-5 rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900/80">
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Opciones de filtro
        </p>
        <div className="flex flex-col gap-2.5 md:flex-row md:items-center">
          <div className="relative flex-1">
            <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por nombre de archivo..."
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder-slate-500"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilter(f.key)}
                className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                  filter === f.key
                    ? "bg-slate-900 text-white dark:bg-indigo-500"
                    : "border border-slate-200 bg-white text-slate-600 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {actionError && (
        <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200">
          {actionError}
        </div>
      )}

      {/* Column header */}
      <div className="mt-5 hidden px-4 pb-2 text-[11px] font-semibold uppercase tracking-wider text-indigo-600/80 dark:text-indigo-300/80 lg:grid lg:grid-cols-12 lg:gap-4">
        <div className="col-span-3">Archivo</div>
        <div className="col-span-3">Configuración</div>
        <div className="col-span-2">Métricas</div>
        <div className="col-span-1">Creado</div>
        <div className="col-span-2">Estado / Progreso</div>
        <div className="col-span-1 text-right">Acciones</div>
      </div>

      {/* Rows */}
      {loaded && jobs.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center dark:border-slate-700 dark:bg-slate-900/60">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {search || filter !== "all"
              ? "Ningún trabajo coincide con los filtros."
              : "Todavía no hay trabajos registrados."}
          </p>
          {!search && filter === "all" && (
            <button
              type="button"
              onClick={onNewTranscription}
              className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500"
            >
              Crear la primera transcripción
            </button>
          )}
        </div>
      ) : (
        <ul className="mt-2 space-y-2.5 lg:mt-0">
          {jobs.map((job) => {
            const isActive = ACTIVE_STATUSES.has(job.status);
            const isTerminal = !isActive;
            const isSelected = job.id === selectedJobId;
            const dur = formatDuration(job.duration_seconds);
            const created = new Date(job.created_at);
            return (
              <li
                key={job.id}
                onClick={() => onOpenJobInEditor(job.id)}
                className={`cursor-pointer rounded-xl border bg-white px-4 py-3.5 shadow-sm transition hover:border-indigo-400 hover:shadow-md dark:bg-slate-900/90 dark:hover:border-indigo-500/60 ${
                  isSelected
                    ? "border-indigo-400 ring-1 ring-indigo-400/40 dark:border-indigo-500/60"
                    : "border-slate-200/90 dark:border-slate-800"
                }`}
              >
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-center lg:gap-4">
                  {/* Archivo */}
                  <div className="flex min-w-0 items-center gap-3 lg:col-span-3">
                    <FavoriteButton
                      isFavorite={job.is_favorite}
                      onToggle={() => void toggleFavorite(job)}
                      className="-ml-1 -mr-1.5"
                    />
                    {resolveMediaKind(job.media_type, job.original_filename) === "video" ? (
                      <span
                        title="Video"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300"
                      >
                        <IconVideoFile className="h-4 w-4" />
                      </span>
                    ) : (
                      <span
                        title="Audio"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300"
                      >
                        <IconAudioFile className="h-4 w-4" />
                      </span>
                    )}
                    <div className="min-w-0">
                      <p
                        title={job.original_filename}
                        className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100"
                      >
                        {job.original_filename}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {resolveMediaKind(job.media_type, job.original_filename)}
                        {dur ? ` · ${dur}` : ""}
                      </p>
                    </div>
                  </div>

                  {/* Configuración */}
                  <div className="flex flex-wrap gap-1 lg:col-span-3">
                    {job.model_size && <span className={chip}>modelo: {job.model_size}</span>}
                    <span className={chip}>
                      idioma: {job.detected_language || job.requested_language || "auto"}
                    </span>
                    {job.device && (
                      <span className={chip}>
                        {job.device}
                        {job.compute_type ? `·${job.compute_type}` : ""}
                      </span>
                    )}
                    {job.enable_diarization && (
                      <span className={chip}>
                        {job.diarization_model ? `hablantes · ${job.diarization_model}` : "hablantes"}
                      </span>
                    )}
                    {job.translate_to && <span className={chip}>→ {job.translate_to}</span>}
                  </div>

                  {/* Métricas */}
                  <div className="text-xs text-slate-600 dark:text-slate-300 lg:col-span-2">
                    {isActive ? (
                      <span className="text-slate-500 dark:text-slate-400">{job.stage || "—"}</span>
                    ) : (
                      <div className="space-y-0.5">
                        {(typeof job.word_count === "number" ||
                          (typeof job.speaker_count === "number" && job.speaker_count > 0)) && (
                          <p>
                            {typeof job.word_count === "number" &&
                              `${job.word_count.toLocaleString()} pal.`}
                            {typeof job.word_count === "number" &&
                              typeof job.speaker_count === "number" &&
                              job.speaker_count > 0 &&
                              " · "}
                            {typeof job.speaker_count === "number" &&
                              job.speaker_count > 0 &&
                              `${job.speaker_count} habl.`}
                          </p>
                        )}
                        {typeof job.processing_seconds === "number" && (
                          <p className="text-slate-500 dark:text-slate-400">
                            {job.processing_seconds.toFixed(1)}s
                            {typeof job.rtf === "number" ? ` · RTF ${job.rtf}` : ""}
                          </p>
                        )}
                        {typeof job.word_count !== "number" &&
                          typeof job.processing_seconds !== "number" && (
                            <span className="text-slate-400">—</span>
                          )}
                      </div>
                    )}
                  </div>

                  {/* Creado */}
                  <div className="text-xs text-slate-500 dark:text-slate-400 lg:col-span-1">
                    <p>{created.toLocaleDateString()}</p>
                    <p>{created.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>
                  </div>

                  {/* Estado / Progreso */}
                  <div className="lg:col-span-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className={`font-medium ${STATUS_TEXT_CLASS[job.status]}`}>
                        {STATUS_LABEL[job.status]}
                      </span>
                      <span className="font-mono text-slate-500 dark:text-slate-400">
                        {job.progress_pct}%
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full transition-all ${progressFillClass(job.status)}`}
                        style={{ width: `${Math.max(0, Math.min(100, job.progress_pct))}%` }}
                      />
                    </div>
                    {(() => {
                      const el = elapsedInfo(job, now);
                      if (!el) return null;
                      return (
                        <p className="mt-1 flex justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                          <span className="truncate">{job.status === "queued" ? "En cola" : stageLabel(job.stage)}</span>
                          <span className="shrink-0 font-mono" title={el.label}>
                            ⏱ {formatElapsed(el.seconds)}
                          </span>
                        </p>
                      );
                    })()}
                  </div>

                  {/* Acciones */}
                  <div
                    className="flex flex-wrap justify-start gap-2 lg:col-span-1 lg:justify-end"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {job.status === "completed" && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenMetrics(job.id);
                        }}
                        className={`${actionBtn} border-slate-200 text-slate-700 hover:border-indigo-400 hover:text-indigo-700 dark:border-slate-700 dark:text-slate-200 dark:hover:text-indigo-300`}
                      >
                        Métricas
                      </button>
                    )}
                    {isActive && (
                      <button
                        type="button"
                        onClick={(e) => void handleAction(e, () => client.cancelJob(job.id))}
                        className={`${actionBtn} border-amber-300 text-amber-700 hover:bg-amber-50 dark:border-amber-500/40 dark:text-amber-300 dark:hover:bg-amber-950/40`}
                      >
                        Cancelar
                      </button>
                    )}
                    {(job.status === "failed" || job.status === "cancelled") && (
                      <button
                        type="button"
                        onClick={(e) => void handleAction(e, () => client.retryJob(job.id))}
                        className={`${actionBtn} border-indigo-300 text-indigo-700 hover:bg-indigo-50 dark:border-indigo-500/40 dark:text-indigo-300 dark:hover:bg-indigo-950/40`}
                      >
                        Reintentar
                      </button>
                    )}
                    {isTerminal && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPendingDelete(job);
                        }}
                        className={`${actionBtn} border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-rose-950/40`}
                      >
                        Eliminar
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
