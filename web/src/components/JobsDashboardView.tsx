import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "./ConfirmDialog";
import { FavoriteButton } from "./FavoriteButton";
import { JobBriefCard, useBriefPeek } from "./JobBrief";
import { Menu } from "./Menu";
import { SearchMatches } from "./SearchMatches";
import { TranslateDialog } from "./TranslateDialog";
import { ApiKeyInfo, Audio2TextClient, JobSummary, SearchMatch, SystemStatus } from "../api/client";
import { IconAlert, IconAudioFile, IconMore, IconPause, IconPencil, IconPlus, IconRefresh, IconSearch, IconSparkles, IconVideoFile } from "./icons";
import { resolveMediaKind } from "../lib/mediaKind";
import { PendingFavorites, settlePendingFavorite, withPendingFavorite } from "../lib/favorites";
import {
  elapsedInfo,
  estimateRemainingSeconds,
  formatElapsed,
  formatRemaining,
  isHeld,
  isInProgress,
  stageLabel,
  useNow,
} from "../lib/progress";
import { formatClock, formatDateTime, jobStatusLabel, languageName, relativeTime, STATUS_LABEL } from "../lib/format";
import { describeError, messageForCode } from "../lib/errors";
import { btnPrimary, btnSecondary, btnSecondarySm, focusRing, inputBase } from "../lib/ui";
import { Wave } from "./Wave";

interface JobsDashboardViewProps {
  client: Audio2TextClient;
  selectedJobId: string | null;
  /** ``at``: the moment to open it in, when it comes from a search */
  onOpenJobInEditor: (jobId: string, at?: SearchMatch) => void;
  onOpenMetrics: (jobId: string) => void;
  onNewTranscription: () => void;
  onCountsChange?: (counts: { total: number; active: number }) => void;
  /** The jobs of each look at the server, as they come. */
  onJobsSeen?: (jobs: JobSummary[]) => void;
  refreshSignal: number;
  /** Shows whose each job is, the filter by user and the pause of the whole queue */
  isAdmin?: boolean;
  onQueuePausedChange?: (paused: boolean) => void;
  /** What the server can do; offers «Traducir» when it has a translator. */
  capabilities?: SystemStatus["capabilities"] | null;
}

type StatusFilter = "all" | "favorites" | "active" | "completed" | "failed" | "cancelled";
type SortKey = "newest" | "oldest" | "name" | "longest";

const ACTIVE_STATUSES = new Set<JobSummary["status"]>(["queued", "running", "cancelling"]);
const PAGE_SIZE = 50;

const FILTERS: Array<{ key: StatusFilter; label: string }> = [
  { key: "all", label: "Todas" },
  { key: "favorites", label: "Favoritas" },
  { key: "active", label: "En curso" },
  { key: "completed", label: "Completadas" },
  { key: "failed", label: "Con error" },
  { key: "cancelled", label: "Canceladas" },
];

const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: "newest", label: "Más recientes" },
  { key: "oldest", label: "Más antiguas" },
  { key: "name", label: "Nombre (A-Z)" },
  { key: "longest", label: "Más largas" },
];

const STATUS_TEXT_CLASS: Record<JobSummary["status"], string> = {
  queued: "text-ink-700 dark:text-ink-300",
  running: "text-brand-700 dark:text-brand-300",
  cancelling: "text-amber-800 dark:text-amber-300",
  completed: "text-emerald-700 dark:text-emerald-400",
  failed: "text-rose-700 dark:text-rose-400",
  cancelled: "text-ink-600 dark:text-ink-400",
};

const STATUS_DOT_CLASS: Record<JobSummary["status"], string> = {
  queued: "bg-ink-400",
  running: "bg-brand-600 dark:bg-brand-400",
  cancelling: "bg-amber-500",
  completed: "bg-emerald-600 dark:bg-emerald-400",
  failed: "bg-rose-600 dark:bg-rose-400",
  cancelled: "bg-ink-400",
};

/** "3:15", or null without a duration. Kept for callers that format list durations. */
export function formatDuration(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return null;
  return formatClock(Math.round(seconds));
}

/** Plain summary line: "Video · 10:21 · Español → Inglés · 5 hablantes". */
function summaryLine(job: JobSummary): string {
  const parts: string[] = [];
  parts.push(resolveMediaKind(job.media_type, job.original_filename) === "video" ? "Video" : "Audio");
  const dur = formatDuration(job.duration_seconds);
  if (dur) parts.push(dur);
  const lang = job.detected_language || job.requested_language;
  if (lang && job.translate_to) parts.push(`${languageName(lang)} → ${languageName(job.translate_to)}`);
  else if (lang) parts.push(languageName(lang));
  else if (job.translate_to) parts.push(`Traducida al ${languageName(job.translate_to).toLowerCase()}`);
  if (typeof job.speaker_count === "number" && job.speaker_count > 0) {
    parts.push(`${job.speaker_count} ${job.speaker_count === 1 ? "hablante" : "hablantes"}`);
  } else if (job.enable_diarization && ACTIVE_STATUSES.has(job.status)) {
    parts.push("separando voces");
  }
  return parts.join(" · ");
}

function sortJobs(jobs: JobSummary[], key: SortKey): JobSummary[] {
  const copy = [...jobs];
  const t = (j: JobSummary) => Date.parse(j.created_at) || 0;
  if (key === "newest") copy.sort((a, b) => t(b) - t(a));
  else if (key === "oldest") copy.sort((a, b) => t(a) - t(b));
  else if (key === "name") copy.sort((a, b) => a.original_filename.localeCompare(b.original_filename, "es"));
  else copy.sort((a, b) => (b.duration_seconds ?? 0) - (a.duration_seconds ?? 0));
  return copy;
}

export const JobsDashboardView: React.FC<JobsDashboardViewProps> = ({
  client,
  selectedJobId,
  onOpenJobInEditor,
  onOpenMetrics,
  onNewTranscription,
  onCountsChange,
  onJobsSeen,
  refreshSignal,
  isAdmin = false,
  onQueuePausedChange,
  capabilities = null,
}) => {
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  // What is asked to the server: the box, once the person stops typing
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<SortKey>("newest");
  const [pages, setPages] = useState(1);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ message: string; detail: string | null } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<JobSummary[] | null>(null);
  const [toTranslate, setToTranslate] = useState<JobSummary | null>(null);
  /** "all", "mine" or the id of somebody's key */
  const [ownerFilter, setOwnerFilter] = useState("all");
  const [owners, setOwners] = useState<ApiKeyInfo[]>([]);
  const [queuePaused, setQueuePaused] = useState(false);
  const [pendingPause, setPendingPause] = useState<JobSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [announcement, setAnnouncement] = useState("");
  const pendingFavoritesRef = useRef<PendingFavorites>(new Map());
  const prevStatusRef = useRef<Map<string, JobSummary["status"]>>(new Map());
  const filterRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onCountsChangeRef = useRef(onCountsChange);
  onCountsChangeRef.current = onCountsChange;
  const onJobsSeenRef = useRef(onJobsSeen);
  onJobsSeenRef.current = onJobsSeen;
  const onQueuePausedChangeRef = useRef(onQueuePausedChange);
  onQueuePausedChangeRef.current = onQueuePausedChange;

  useEffect(() => {
    const next = search.trim();
    const id = window.setTimeout(() => setQuery(next), next ? 300 : 0);
    return () => window.clearTimeout(id);
  }, [search]);

  // Only the latest question may answer: a slow one must not cover the results of a newer search
  const turnRef = useRef(0);
  const fetchJobs = useCallback(async () => {
    const turn = ++turnRef.current;
    try {
      const q = query || undefined;
      const serverStatus =
        filter === "completed" || filter === "failed" || filter === "cancelled" ? filter : undefined;
      const responses = await Promise.all(
        Array.from({ length: pages }, (_, i) =>
          client.listJobs({
            limit: PAGE_SIZE,
            offset: i * PAGE_SIZE,
            status: serverStatus,
            q,
            favorite: filter === "favorites",
            mine: ownerFilter === "mine",
            ownerId: ownerFilter === "all" || ownerFilter === "mine" ? undefined : ownerFilter,
          })
        )
      );
      if (turn !== turnRef.current) return;
      const paused = responses[0]?.queue_paused === true;
      setQueuePaused(paused);
      onQueuePausedChangeRef.current?.(paused);
      const seen = new Set<string>();
      const rawItems = responses.flatMap((r) => r.items).filter((j) => (seen.has(j.id) ? false : (seen.add(j.id), true)));
      onJobsSeenRef.current?.(rawItems);
      const respTotal = responses[0]?.total ?? 0;
      const pending = pendingFavoritesRef.current;
      const items = rawItems
        .map((j) => withPendingFavorite(j, pending))
        .filter((j) => (filter === "active" ? ACTIVE_STATUSES.has(j.status) : true))
        .filter((j) => (filter === "favorites" ? j.is_favorite : true));

      // Announce jobs that just finished, for people not looking at the row
      const prev = prevStatusRef.current;
      const finished = items.filter((j) => {
        const before = prev.get(j.id);
        return before !== undefined && ACTIVE_STATUSES.has(before) && !ACTIVE_STATUSES.has(j.status);
      });
      if (finished.length > 0) {
        setAnnouncement(
          finished.map((j) => `${j.original_filename}: ${STATUS_LABEL[j.status].toLowerCase()}`).join(". ")
        );
      }
      prevStatusRef.current = new Map(items.map((j) => [j.id, j.status]));

      setJobs(items);
      setTotal(filter === "active" ? items.length : respTotal - (rawItems.length - items.length));
      setLoaded(true);
      setLoadError(null);

      if (filter === "all" && !q && ownerFilter === "all") {
        onCountsChangeRef.current?.({
          total: respTotal,
          active: rawItems.filter(isInProgress).length,
        });
      }
    } catch (err) {
      if (turn !== turnRef.current) return;
      // Polling keeps going; the message says the list may be stale
      setLoadError(describeError(err, "No se pudo actualizar la lista.").message);
    }
  }, [client, filter, query, pages, ownerFilter]);

  useEffect(() => {
    void fetchJobs();
  }, [fetchJobs, refreshSignal]);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    client
      .listKeys()
      .then((r) => {
        if (!cancelled) setOwners(r.items);
      })
      .catch(() => {
        // Without the names the list still works, with "Todos" and "Mías"
      });
    return () => {
      cancelled = true;
    };
  }, [client, isAdmin]);
  const ownKey = owners.find((k) => k.is_current);
  const isFiltered = search !== "" || filter !== "all" || ownerFilter !== "all";

  // A new filter or search starts from the first page and clears the selection
  useEffect(() => {
    setPages(1);
    setSelected(new Set());
  }, [filter, query, ownerFilter]);

  const hasActive = jobs.some((j) => ACTIVE_STATUSES.has(j.status));
  // Paused jobs change only when somebody resumes them, maybe from another window: look less often
  const hasInProgress = jobs.some(isInProgress);
  const now = useNow(hasInProgress);
  const { peek, rowProps } = useBriefPeek();

  useEffect(() => {
    if (!hasActive) return;
    let cancelled = false;
    let timerId: number | undefined;
    const schedule = () => {
      const delay = document.hidden || !hasInProgress ? 10000 : 2000;
      timerId = window.setTimeout(async () => {
        await fetchJobs();
        // The view may have closed while this request was on its way: without this check it would
        // keep asking forever, and on Modal that keeps the web and the database awake
        if (!cancelled) schedule();
      }, delay);
    };
    schedule();
    const onVis = () => {
      if (!document.hidden) void fetchJobs();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [hasActive, hasInProgress, fetchJobs]);

  const sortedJobs = useMemo(() => sortJobs(jobs, sort), [jobs, sort]);
  const selectedJobs = sortedJobs.filter((j) => selected.has(j.id));
  const selectedDeletable = selectedJobs.filter((j) => !ACTIVE_STATUSES.has(j.status));

  const runAction = async (fn: () => Promise<unknown>, fallback: string) => {
    setActionError(null);
    try {
      await fn();
      await fetchJobs();
    } catch (err) {
      setActionError(describeError(err, fallback));
    }
  };

  const pauseJob = (job: JobSummary) => runAction(() => client.pauseJob(job.id), "No se pudo pausar.");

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
      setActionError(describeError(err, "No se pudo actualizar el favorito."));
    }
  };

  const cancelDelete = useCallback(() => {
    if (!deleting) setPendingDelete(null);
  }, [deleting]);

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setActionError(null);
    const failures: string[] = [];
    for (const job of pendingDelete) {
      try {
        await client.deleteJob(job.id);
      } catch {
        failures.push(job.original_filename);
      }
    }
    if (failures.length > 0) {
      setActionError({
        message:
          failures.length === 1
            ? `No se pudo eliminar ${failures[0]}. Probá de nuevo.`
            : `No se pudieron eliminar ${failures.length} transcripciones. Probá de nuevo.`,
        detail: failures.join(", "),
      });
    }
    setSelected(new Set());
    await fetchJobs();
    setDeleting(false);
    setPendingDelete(null);
  };

  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const allVisibleSelected = sortedJobs.length > 0 && sortedJobs.every((j) => selected.has(j.id));

  const onFilterKey = (e: React.KeyboardEvent, index: number) => {
    let next = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (index + 1) % FILTERS.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (index - 1 + FILTERS.length) % FILTERS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = FILTERS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    setFilter(FILTERS[next].key);
    filterRefs.current[next]?.focus();
  };

  const deleteCount = pendingDelete?.length ?? 0;

  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6">
      <ConfirmDialog
        open={pendingDelete !== null}
        title={deleteCount > 1 ? `¿Eliminar ${deleteCount} transcripciones?` : "¿Eliminar esta transcripción?"}
        message={
          <>
            {deleteCount === 1 ? (
              <p className="break-all font-medium text-ink-900 dark:text-white">
                {pendingDelete?.[0]?.original_filename}
              </p>
            ) : (
              <ul className="max-h-32 list-disc overflow-y-auto pl-5 font-medium text-ink-900 dark:text-white">
                {pendingDelete?.map((j) => (
                  <li key={j.id} className="break-all">
                    {j.original_filename}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2">
              Se borran el texto, la traducción, el audio y las métricas. No se puede deshacer.
            </p>
          </>
        }
        confirmLabel={deleting ? "Eliminando…" : "Eliminar"}
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={cancelDelete}
      />

      <TranslateDialog
        open={toTranslate !== null}
        sourceLanguage={toTranslate?.detected_language}
        currentTranslation={toTranslate?.translate_to}
        capabilities={capabilities}
        onClose={() => setToTranslate(null)}
        onTranslate={async (target, translator) => {
          if (!toTranslate) return;
          try {
            await client.translateJob(toTranslate.id, target, translator);
          } catch (err) {
            throw new Error(describeError(err, "No se pudo empezar a traducir. Probá de nuevo.").message);
          }
          setToTranslate(null);
          await fetchJobs();
        }}
      />

      <ConfirmDialog
        open={pendingPause !== null}
        title="¿Pausar esta transcripción?"
        message={
          <>
            <p className="break-all font-medium text-ink-900 dark:text-white">{pendingPause?.original_filename}</p>
            <p className="mt-2">Se detiene ahora. Al reanudar se conservan las etapas ya terminadas y se rehace la que estaba en curso.</p>
          </>
        }
        confirmLabel="Pausar"
        cancelLabel="Seguir procesando"
        onConfirm={() => {
          if (pendingPause) void pauseJob(pendingPause);
          setPendingPause(null);
        }}
        onCancel={() => setPendingPause(null)}
      />

      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-ink-900 dark:text-white">Transcripciones</h1>
          <p className="mt-0.5 text-sm text-ink-600 dark:text-ink-400" aria-live="polite">
            {loaded
              ? total === 0
                ? "Sin resultados"
                : jobs.length < total
                ? `Mostrando ${jobs.length} de ${total}`
                : `${total} en total`
              : "Cargando…"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && loaded && !queuePaused && (
            <button
              type="button"
              onClick={() =>
                void runAction(() => client.setQueuePaused(true), "No se pudo pausar el procesamiento.")
              }
              title="No empieza ninguna transcripción nueva; las que ya se están procesando terminan."
              className={btnSecondary}
            >
              <IconPause className="h-4 w-4" />
              Pausar procesamiento
            </button>
          )}
          <button type="button" onClick={() => void fetchJobs()} className={btnSecondary}>
            <IconRefresh className="h-4 w-4" />
            Actualizar
          </button>
          <button type="button" onClick={onNewTranscription} className={btnPrimary}>
            <IconPlus className="h-4 w-4" />
            Nueva transcripción
          </button>
        </div>
      </div>

      {/* Search, filters and order */}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-72">
          <label htmlFor="jobs-search" className="sr-only">
            Buscar en los nombres y en lo que se dice
          </label>
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500 dark:text-ink-400" />
          <input
            id="jobs-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar en nombres y textos"
            maxLength={200}
            className={`${inputBase} py-2 pl-9 pr-3`}
          />
        </div>
        <div
          role="radiogroup"
          aria-label="Mostrar"
          className="order-last flex w-full flex-wrap gap-1.5 2xl:order-none 2xl:w-auto"
        >
          {FILTERS.map((f, i) => (
            <button
              key={f.key}
              ref={(el) => (filterRefs.current[i] = el)}
              type="button"
              role="radio"
              aria-checked={filter === f.key}
              tabIndex={filter === f.key ? 0 : -1}
              onClick={() => setFilter(f.key)}
              onKeyDown={(e) => onFilterKey(e, i)}
              className={`min-h-9 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${focusRing} ${
                filter === f.key
                  ? "border-brand-600 bg-brand-600 text-white dark:border-brand-400 dark:bg-brand-500/20 dark:text-brand-100"
                  : "border-ink-300 bg-white text-ink-700 hover:border-brand-400 hover:text-ink-900 dark:border-ink-700 dark:bg-ink-900 dark:text-ink-300 dark:hover:text-white"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        {isAdmin && (
          <div className="flex min-w-0 items-center gap-2">
            <label htmlFor="jobs-owner" className="text-sm text-ink-700 dark:text-ink-300">
              Usuario
            </label>
            <select
              id="jobs-owner"
              value={ownerFilter}
              onChange={(e) => setOwnerFilter(e.target.value)}
              className={`${inputBase} w-auto min-w-0 max-w-[16rem] py-2 pl-3 pr-8`}
            >
              <option value="all">Todos</option>
              <option value="mine">{ownKey ? `Mías (${ownKey.label})` : "Mías"}</option>
              {owners
                .filter((k) => !k.is_current)
                .map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                    {owners.some((o) => o.id !== k.id && o.label === k.label) ? ` · ${k.key_prefix}…` : ""}
                    {k.is_active ? "" : " (anulada)"}
                  </option>
                ))}
            </select>
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <label htmlFor="jobs-sort" className="text-sm text-ink-700 dark:text-ink-300">
            Ordenar
          </label>
          <select
            id="jobs-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            className={`${inputBase} w-auto py-2 pl-3 pr-8`}
          >
            {SORTS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loadError && (
        <p role="status" className="mt-3 flex items-center gap-2 text-sm text-amber-800 dark:text-amber-300">
          <IconAlert className="h-4 w-4 shrink-0" />
          {loadError} La lista puede no estar al día.
        </p>
      )}

      {actionError && (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
        >
          <p>{actionError.message}</p>
          {actionError.detail && (
            <details className="mt-1 text-xs">
              <summary className={`cursor-pointer rounded-sm ${focusRing}`}>Detalle técnico</summary>
              <p className="mt-1 break-all font-mono">{actionError.detail}</p>
            </details>
          )}
        </div>
      )}

      {/* Batch bar */}
      {sortedJobs.length > 0 && (
        <div className="mt-4 flex min-h-10 flex-wrap items-center gap-3 px-1">
          <label className="flex items-center gap-2 text-sm text-ink-700 dark:text-ink-300">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              ref={(el) => {
                if (el) el.indeterminate = selected.size > 0 && !allVisibleSelected;
              }}
              onChange={() =>
                setSelected(allVisibleSelected ? new Set() : new Set(sortedJobs.map((j) => j.id)))
              }
              className="h-4 w-4 rounded border-ink-400 text-brand-600 focus-visible:ring-2 focus-visible:ring-brand-500 dark:border-ink-600 dark:bg-ink-900"
            />
            {selected.size > 0 ? `${selected.size} seleccionadas` : "Seleccionar todas"}
          </label>
          {selected.size > 0 && (
            <>
              <button
                type="button"
                disabled={selectedDeletable.length === 0}
                onClick={() => setPendingDelete(selectedDeletable)}
                title={
                  selectedDeletable.length < selectedJobs.length
                    ? "Las que siguen en curso no se pueden eliminar hasta que terminen o las canceles."
                    : undefined
                }
                className={`${btnSecondarySm} border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-500/40 dark:text-rose-300 dark:hover:bg-rose-950/40`}
              >
                Eliminar {selectedDeletable.length === selectedJobs.length ? "" : `${selectedDeletable.length} `}
                seleccionadas
              </button>
              <button type="button" onClick={() => setSelected(new Set())} className={btnSecondarySm}>
                Quitar selección
              </button>
            </>
          )}
        </div>
      )}

      {/* Rows */}
      {!loaded ? (
        <ul aria-hidden="true" className="mt-3 space-y-2.5">
          {[0, 1, 2].map((i) => (
            <li key={i} className="h-[76px] animate-pulse rounded-xl border border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900" />
          ))}
        </ul>
      ) : sortedJobs.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-ink-300 bg-white px-6 py-14 text-center dark:border-ink-700 dark:bg-ink-900/60">
          {!isFiltered && <Wave className="mx-auto mb-4 h-8 w-28" />}
          <p className="text-sm text-ink-700 dark:text-ink-300">
            {isFiltered
              ? "Ninguna transcripción coincide con la búsqueda o el filtro."
              : "Todavía no hay transcripciones."}
          </p>
          {isFiltered ? (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setFilter("all");
                setOwnerFilter("all");
              }}
              className={`${btnSecondary} mt-4`}
            >
              Ver todas
            </button>
          ) : (
            <button type="button" onClick={onNewTranscription} className={`${btnPrimary} mt-4`}>
              Subir la primera grabación
            </button>
          )}
        </div>
      ) : (
        <ul className="mt-1 space-y-2.5" aria-label="Transcripciones">
          {sortedJobs.map((job) => {
            const isActive = ACTIVE_STATUSES.has(job.status);
            const held = isHeld(job);
            const isSelected = job.id === selectedJobId;
            const kind = resolveMediaKind(job.media_type, job.original_filename);
            const el = elapsedInfo(job, now);
            const remaining = el && job.status === "running" ? estimateRemainingSeconds(job.progress_pct, el.seconds) : null;
            const failReason = job.status === "failed" && job.error ? messageForCode(job.error.code) ?? job.error.message : null;
            const menuItems = [
              ...(job.status === "completed"
                ? [{ label: "Ver métricas", onSelect: () => onOpenMetrics(job.id) }]
                : []),
              ...(job.status === "completed" && (capabilities?.translation_pairs?.length ?? 0) > 0
                ? [
                    {
                      label: job.translate_to ? "Traducir a otro idioma…" : "Traducir…",
                      onSelect: () => setToTranslate(job),
                    },
                  ]
                : []),
              ...(job.status === "failed" || job.status === "cancelled"
                ? [
                    {
                      label: "Reintentar",
                      onSelect: () => void runAction(() => client.retryJob(job.id), "No se pudo reintentar."),
                    },
                  ]
                : []),
              {
                label: "Eliminar…",
                danger: true,
                disabled: isActive,
                onSelect: () => setPendingDelete([job]),
              },
            ];
            return (
              <li
                key={job.id}
                // While searching, what is found takes the place of the description
                {...rowProps(job.id, job.matches?.length ? null : job.summary_brief)}
                className={`relative rounded-xl border bg-white px-3 py-3 shadow-sm transition-colors focus-within:z-20 focus-within:border-brand-400 hover:border-brand-400 dark:bg-ink-900/90 dark:hover:border-brand-500/60 sm:px-4 ${peek?.id === job.id ? "z-20" : ""} ${
                  isSelected
                    ? "border-brand-400 ring-1 ring-brand-400/40 dark:border-brand-500/60"
                    : "border-ink-200 dark:border-ink-800"
                }`}
              >
                <div className="flex items-start gap-2 sm:items-center sm:gap-3">
                  <input
                    type="checkbox"
                    checked={selected.has(job.id)}
                    onChange={() => toggleSelected(job.id)}
                    aria-label={`Seleccionar ${job.original_filename}`}
                    className="relative z-10 mt-2 h-4 w-4 shrink-0 rounded border-ink-400 text-brand-600 focus-visible:ring-2 focus-visible:ring-brand-500 dark:border-ink-600 dark:bg-ink-900 sm:mt-0"
                  />
                  <FavoriteButton
                    isFavorite={job.is_favorite}
                    onToggle={() => void toggleFavorite(job)}
                    itemName={job.original_filename}
                  />
                  <span
                    aria-hidden="true"
                    className={`hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg sm:flex ${
                      kind === "video"
                        ? "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
                        : "bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300"
                    }`}
                  >
                    {kind === "video" ? <IconVideoFile className="h-4 w-4" /> : <IconAudioFile className="h-4 w-4" />}
                  </span>

                  <div className="min-w-0 flex-1">
                    {/* The name is the row's link: its ::after covers the whole card */}
                    <button
                      type="button"
                      data-job-name
                      onClick={() => onOpenJobInEditor(job.id)}
                      // With a summary the card shows the whole name
                      title={job.summary_brief ? undefined : job.original_filename}
                      aria-describedby={job.summary_brief ? `brief-${job.id}` : undefined}
                      className={`block max-w-full break-all rounded-sm text-left sm:truncate sm:break-normal text-sm font-semibold text-ink-900 after:absolute after:inset-0 after:rounded-xl after:content-[''] hover:text-brand-700 dark:text-ink-100 dark:hover:text-brand-300 ${focusRing}`}
                    >
                      <span className="sr-only">Abrir </span>
                      {job.original_filename}
                    </button>
                    <p className="mt-0.5 text-sm text-ink-600 dark:text-ink-400 sm:truncate">
                      {isAdmin && (
                        <span className="font-medium text-ink-800 dark:text-ink-200">
                          {job.owner_label ?? "Sin dueño"}
                          {" · "}
                        </span>
                      )}
                      {summaryLine(job)}
                      {(job.edited_segments ?? 0) > 0 && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span
                            title="Tiene fragmentos corregidos a mano en el editor"
                            className="inline-flex items-center gap-1 whitespace-nowrap align-bottom font-medium text-brand-700 dark:text-brand-300"
                          >
                            <IconPencil className="h-3.5 w-3.5" />
                            {job.edited_segments === 1 ? "1 corrección" : `${job.edited_segments} correcciones`}
                          </span>
                        </>
                      )}
                      {job.summary_brief && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span className="inline-flex items-center gap-1 whitespace-nowrap align-bottom font-medium text-brand-700 dark:text-brand-300">
                            <IconSparkles className="h-3.5 w-3.5" />
                            Con resumen
                          </span>
                        </>
                      )}
                    </p>
                    {job.summary_brief && (
                      // Read out with the name; on touch screens, where nothing hovers, also seen
                      <p
                        id={`brief-${job.id}`}
                        className="sr-only [@media(hover:none)]:not-sr-only [@media(hover:none)]:mt-1 [@media(hover:none)]:text-sm [@media(hover:none)]:text-ink-700 dark:[@media(hover:none)]:text-ink-300"
                      >
                        {job.summary_brief}
                      </p>
                    )}
                    <SearchMatches job={job} query={query} onOpen={(m) => onOpenJobInEditor(job.id, m)} />
                    {failReason && (
                      <p className="mt-1 flex items-start gap-1.5 text-sm text-rose-800 dark:text-rose-300">
                        <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{failReason}</span>
                      </p>
                    )}
                    {isActive && (
                      <div className="mt-2 max-w-md">
                        <div className="flex justify-between gap-2 text-xs text-ink-700 dark:text-ink-300">
                          <span className="truncate">
                            {held
                              ? "En pausa"
                              : job.status === "queued"
                              ? job.translating_to
                                ? `En cola para traducir al ${languageName(job.translating_to).toLowerCase()}`
                                : "En cola, esperando turno"
                              : job.translating_to && job.status === "running" && !job.is_paused
                              ? `Traduciendo al ${languageName(job.translating_to).toLowerCase()}`
                              : job.is_paused && job.status === "running"
                              ? "Pausando…"
                              : job.status === "cancelling"
                              ? "Cancelando…"
                              : stageLabel(job.stage)}
                          </span>
                          <span className="shrink-0 tabular-nums">
                            {job.progress_pct} %
                            {remaining !== null
                              ? ` · quedan ${formatRemaining(remaining)}`
                              : el
                              ? ` · ${formatElapsed(el.seconds)}`
                              : ""}
                          </span>
                        </div>
                        <div
                          role="progressbar"
                          aria-label={`Progreso de ${job.original_filename}`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={job.progress_pct}
                          aria-valuetext={`${job.progress_pct} %, ${stageLabel(job.stage).toLowerCase()}`}
                          className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-ink-200 dark:bg-ink-800"
                        >
                          <div
                            className={`h-full rounded-full transition-[width] ${
                              job.status === "cancelling" ? "bg-amber-500" : "bg-gradient-to-r from-brand-500 to-brand-700 dark:from-brand-500 dark:to-brand-300"
                            }`}
                            style={{ width: `${Math.max(0, Math.min(100, job.progress_pct))}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="hidden shrink-0 flex-col items-end gap-0.5 text-right sm:flex">
                    <span className={`flex items-center gap-1.5 text-sm font-medium ${STATUS_TEXT_CLASS[job.status]}`}>
                      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${STATUS_DOT_CLASS[job.status]}`} />
                      {jobStatusLabel(job)}
                    </span>
                    <time
                      dateTime={job.created_at}
                      title={formatDateTime(job.created_at)}
                      className="text-xs text-ink-600 dark:text-ink-400"
                    >
                      {relativeTime(job.created_at, now)}
                    </time>
                  </div>

                  <div className="relative z-10 flex shrink-0 items-center gap-1">
                    {(job.status === "queued" || job.status === "running") && (
                      <button
                        type="button"
                        onClick={() => {
                          if (job.is_paused)
                            void runAction(() => client.resumeJob(job.id), "No se pudo reanudar.");
                          else if (job.status === "running") setPendingPause(job);
                          else void pauseJob(job);
                        }}
                        className={btnSecondarySm}
                      >
                        {job.is_paused ? "Reanudar" : "Pausar"}
                        <span className="sr-only"> {job.original_filename}</span>
                      </button>
                    )}
                    {isActive && job.status !== "cancelling" && (
                      <button
                        type="button"
                        onClick={() => void runAction(() => client.cancelJob(job.id), "No se pudo cancelar.")}
                        className={`${btnSecondarySm} border-amber-300 text-amber-900 hover:bg-amber-50 dark:border-amber-500/40 dark:text-amber-200 dark:hover:bg-amber-950/40`}
                      >
                        Cancelar
                        <span className="sr-only"> {job.original_filename}</span>
                      </button>
                    )}
                    <Menu
                      label={`Más acciones para ${job.original_filename}`}
                      trigger={<IconMore className="h-5 w-5" />}
                      items={menuItems}
                    />
                  </div>
                </div>
                {/* Status for small screens, where the right column is hidden */}
                <p className="mt-1 flex items-center gap-1.5 pl-[4.5rem] text-xs sm:hidden">
                  <span className={`font-medium ${STATUS_TEXT_CLASS[job.status]}`}>{jobStatusLabel(job)}</span>
                  <span className="text-ink-600 dark:text-ink-400">· {relativeTime(job.created_at, now)}</span>
                </p>
                {job.summary_brief && !job.matches?.length && peek?.id === job.id && (
                  <JobBriefCard name={job.original_filename} brief={job.summary_brief} above={peek.above} />
                )}
              </li>
            );
          })}
        </ul>
      )}

      {loaded && jobs.length < total && filter !== "active" && (
        <div className="mt-4 flex justify-center">
          <button type="button" onClick={() => setPages((p) => p + 1)} className={btnSecondary}>
            Cargar más ({total - jobs.length} restantes)
          </button>
        </div>
      )}
    </div>
  );
};
