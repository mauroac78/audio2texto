import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ApiClientError,
  Audio2TextClient,
  AudioPeaksPayload,
  JobDetail,
  JobResult,
  SegmentItem,
  VideoFrameEntry,
} from "../api/client";
import { assignFramesToGroups, createFrameUrlCache } from "../lib/frames";
import { elapsedInfo, formatElapsed, stageLabel, useNow } from "../lib/progress";
import { FrameLightbox, FrameThumb } from "./VideoFrames";
import {
  ActiveKaraokePosition,
  computeContainerScrollTarget,
  estimateInterpolatedWordIndex,
  findActiveKaraokePosition,
  getWordKaraokeState,
  splitWords,
} from "../lib/karaoke";
import { resolveSpeakerDisplayName } from "../lib/metrics";
import { getSpeakerPalette } from "../lib/speakerColors";
import { ThemeMode } from "../lib/theme";
import { ExportMenu } from "./ExportMenu";
import { PendingFavorites, settlePendingFavorite, withPendingFavorite } from "../lib/favorites";
import { FavoriteButton } from "./FavoriteButton";
import { IconBulb, IconChart, IconChevronLeft, IconSearch, IconUsers } from "./icons";
import { KeyIdeasPanel } from "./KeyIdeasPanel";
import { MultiTrackTimeline, SeekRequest } from "./MultiTrackTimeline";
import { formatTs, SpeakerDrawer } from "./SpeakerDrawer";
import { ExportFormat } from "./UploadPanel";

interface TranscriptEditorViewProps {
  client: Audio2TextClient;
  jobId: string;
  theme: ThemeMode;
  preferredExportFormat: ExportFormat;
  onBackToJobs: () => void;
  onOpenMetrics: (jobId: string) => void;
  onPlayingChange?: (playing: boolean) => void;
  onPlayerHeightChange?: (height: number | null) => void;
}

type LangMode = "original" | "translation" | "both";

const LANG_LABELS: Record<LangMode, string> = {
  original: "Original",
  translation: "Traducción",
  both: "Ambos",
};

const SUSPECT_MARK =
  "underline decoration-amber-400 decoration-wavy decoration-1 underline-offset-4 dark:decoration-amber-500/70";

const NO_POS: ActiveKaraokePosition = { segmentIndex: -1, wordIndex: -1 };
const ACTIVE = new Set(["queued", "running", "cancelling"]);
const SEARCH_MARK = "rounded-sm bg-yellow-200/80 text-slate-900 dark:bg-yellow-400/30 dark:text-yellow-50";

function matchesQuery(text: string, q: string): boolean {
  return q.length > 0 && text.toLowerCase().includes(q);
}

export const TranscriptEditorView: React.FC<TranscriptEditorViewProps> = ({
  client,
  jobId,
  theme,
  preferredExportFormat,
  onBackToJobs,
  onOpenMetrics,
  onPlayingChange,
  onPlayerHeightChange,
}) => {
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [result, setResult] = useState<JobResult | null>(null);
  const [peaks, setPeaks] = useState<AudioPeaksPayload | null>(null);
  const [playbackUrl, setPlaybackUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [segmentMode, setSegmentMode] = useState(false);
  const [langMode, setLangMode] = useState<LangMode>("both");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [keyIdeasOpen, setKeyIdeasOpen] = useState(false);
  const [focusedSpeakerId, setFocusedSpeakerId] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const [query, setQuery] = useState("");

  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [autoFollow, setAutoFollow] = useState(true);
  const [seekRequest, setSeekRequest] = useState<SeekRequest | null>(null);
  const [frames, setFrames] = useState<VideoFrameEntry[]>([]);
  const [searchFocusNonce, setSearchFocusNonce] = useState(0);
  const now = useNow(detail !== null && ACTIVE.has(detail.status));
  const [lightboxPos, setLightboxPos] = useState<number | null>(null);

  // Authenticated frame images, fetched lazily and released when leaving the job
  const frameCache = useMemo(
    () => createFrameUrlCache((index) => client.fetchFrameBlob(jobId, index)),
    [client, jobId]
  );
  useEffect(() => () => frameCache.dispose(), [frameCache]);

  const pendingFavoritesRef = useRef<PendingFavorites>(new Map());
  const docScrollRef = useRef<HTMLDivElement | null>(null);
  const segScrollRef = useRef<HTMLDivElement | null>(null);
  const activeWordRef = useRef<HTMLSpanElement | null>(null);
  const activeSegCardRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRef = useRef<{ target: number; expiresAt: number } | null>(null);

  // Load detail / result, polling while the job is active
  useEffect(() => {
    setDetail(null);
    setResult(null);
    setPeaks(null);
    setError(null);
    setQuery("");
    setCurrentTime(0);
    setIsPlaying(false);
    setSeekRequest(null);
    setFocusedSpeakerId(null);
    setKeyIdeasOpen(false);
    pendingScrollRef.current = null;

    let cancelled = false;
    let timer: number | undefined;
    const load = async () => {
      try {
        const d = await client.getJob(jobId);
        if (cancelled) return;
        setDetail(withPendingFavorite(d, pendingFavoritesRef.current));
        if (d.status === "completed") {
          const res = await client.getJobResult(jobId, true);
          if (!cancelled) setResult(res);
        } else if (ACTIVE.has(d.status)) {
          timer = window.setTimeout(load, 2000);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiClientError ? err.message : "No se pudo cargar el trabajo.");
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [client, jobId]);

  // Report playback to the app shell (sidebar indicator); stopped when leaving the editor
  const onPlayingChangeRef = useRef(onPlayingChange);
  onPlayingChangeRef.current = onPlayingChange;
  useEffect(() => {
    onPlayingChangeRef.current?.(isPlaying);
  }, [isPlaying]);
  useEffect(() => () => onPlayingChangeRef.current?.(false), []);

  // Captured video frames (empty for audio jobs and for videos processed before this feature)
  useEffect(() => {
    let cancelled = false;
    setFrames([]);
    setLightboxPos(null);
    if (detail?.status === "completed" && detail.media_type === "video") {
      void client
        .getJobFrames(jobId)
        .then((m) => {
          if (!cancelled) setFrames([...m.frames].sort((a, b) => a.time - b.time));
        })
        .catch(() => {
          // No frames: the transcript works the same without them
        });
    }
    return () => {
      cancelled = true;
    };
  }, [client, jobId, detail?.status, detail?.media_type]);

  // Playback audio + peaks
  useEffect(() => {
    let cancelled = false;
    let objUrl: string | null = null;
    setPlaybackUrl(null);
    setPeaks(null);
    if (detail?.status === "completed" && detail.has_playback) {
      void client
        .fetchPlaybackBlob(jobId)
        .then((blob) => {
          const url = URL.createObjectURL(blob);
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          objUrl = url;
          setPlaybackUrl(url);
        })
        .catch(() => {
          if (!cancelled) setPlaybackUrl(null);
        });
      void client
        .getJobPeaks(jobId)
        .then((p) => {
          if (!cancelled) setPeaks(p);
        })
        .catch(() => {
          // Missing / failing peaks: capsules fall back to a uniform waveform
        });
    }
    return () => {
      cancelled = true;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [client, jobId, detail?.status, detail?.has_playback]);

  const segments = result?.segments || [];
  const q = query.trim().toLowerCase();
  const tab: "document" | "segments" = segmentMode ? "segments" : "document";
  const hasSegmentTranslation = segments.some((sg) => Boolean(sg.translated_text));
  const hasTranslation = hasSegmentTranslation || Boolean(result?.translated_full_text);
  const langOptions: LangMode[] = hasSegmentTranslation
    ? ["original", "translation", "both"]
    : hasTranslation
    ? ["original", "translation"]
    : [];
  const effLang: LangMode = langOptions.includes(langMode) ? langMode : "original";

  const segmentMatches = useCallback(
    (s: SegmentItem): boolean => {
      if (!q || !result) return false;
      const spk = s.speaker ? resolveSpeakerDisplayName(s.speaker, result).toLowerCase() : "";
      return (
        s.text.toLowerCase().includes(q) ||
        (s.translated_text || "").toLowerCase().includes(q) ||
        spk.includes(q)
      );
    },
    [q, result]
  );

  const filteredSegments = useMemo(
    () => (q ? segments.filter(segmentMatches) : segments),
    [segments, q, segmentMatches]
  );
  const matchCount = q ? filteredSegments.length : 0;

  const karaokeEnabled =
    playbackUrl !== null && (isPlaying || currentTime > 0 || seekRequest !== null);

  const activePos = useMemo(
    () => (karaokeEnabled ? findActiveKaraokePosition(segments, currentTime) : NO_POS),
    [karaokeEnabled, segments, currentTime]
  );
  const activePosFiltered = useMemo(
    () => (karaokeEnabled ? findActiveKaraokePosition(filteredSegments, currentTime) : NO_POS),
    [karaokeEnabled, filteredSegments, currentTime]
  );

  const paragraphs = useMemo(() => {
    const groups: Array<{ speaker: string | null; items: Array<{ seg: SegmentItem; segIdx: number }> }> = [];
    segments.forEach((seg, i) => {
      const prev = groups[groups.length - 1];
      if (prev && prev.speaker === seg.speaker) prev.items.push({ seg, segIdx: i });
      else groups.push({ speaker: seg.speaker, items: [{ seg, segIdx: i }] });
    });
    return groups;
  }, [segments]);

  // Positions (into `frames`) shown beside each paragraph
  const paragraphFrames = useMemo(
    () =>
      assignFramesToGroups(
        frames.map((f) => f.time),
        paragraphs.map((p) => p.items[0].seg.start)
      ),
    [frames, paragraphs]
  );
  const frameMarkerTimes = useMemo(() => frames.map((f) => f.time), [frames]);

  const virtualizer = useVirtualizer({
    count: filteredSegments.length,
    getScrollElement: () => segScrollRef.current,
    estimateSize: () => 78,
    overscan: 8,
  });

  useEffect(() => {
    pendingScrollRef.current = null;
    if (tab === "segments" && !keyIdeasOpen && filteredSegments.length > 0) virtualizer.measure();
  }, [tab, keyIdeasOpen, filteredSegments.length, virtualizer]);

  // Safe-zone auto scroll of the active word
  useEffect(() => {
    if (!autoFollow || !karaokeEnabled) return;
    const scrollTo = (container: HTMLDivElement, el: HTMLElement) => {
      const cRect = container.getBoundingClientRect();
      const eRect = el.getBoundingClientRect();
      const target = computeContainerScrollTarget({
        scrollTop: container.scrollTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
        containerTop: cRect.top,
        elementTop: eRect.top,
        elementBottom: eRect.bottom,
      });
      if (target === null) return;
      const now = performance.now();
      const pending = pendingScrollRef.current;
      if (pending && now < pending.expiresAt && Math.abs(target - pending.target) < 140) return;
      pendingScrollRef.current = { target, expiresAt: now + 450 };
      container.scrollTo({ top: target, behavior: "smooth" });
    };

    if (tab === "document" && activePos.segmentIndex >= 0) {
      const c = docScrollRef.current;
      const el = activeWordRef.current;
      if (c && el) scrollTo(c, el);
    } else if (tab === "segments" && activePosFiltered.segmentIndex >= 0) {
      const c = segScrollRef.current;
      const el = activeWordRef.current || activeSegCardRef.current;
      if (c && el) scrollTo(c, el);
      else if (c) virtualizer.scrollToIndex(activePosFiltered.segmentIndex, { align: "center" });
    }
  }, [
    tab,
    effLang,
    autoFollow,
    karaokeEnabled,
    activePos.segmentIndex,
    activePos.wordIndex,
    activePosFiltered.segmentIndex,
    activePosFiltered.wordIndex,
    virtualizer,
  ]);

  const seekTo = (time: number, autoplay = true) => {
    if (!playbackUrl) return;
    setCurrentTime(time);
    setSeekRequest((prev) => ({ time, autoplay, nonce: (prev?.nonce || 0) + 1 }));
  };

  const requestRename = (speakerId: string) => {
    setDrawerOpen(true);
    setFocusedSpeakerId(speakerId);
    setFocusNonce((n) => n + 1);
  };

  // ---------- Rendering helpers ----------

  const renderWords = (
    seg: SegmentItem,
    segIdx: number,
    pos: ActiveKaraokePosition,
    isActiveSeg: boolean
  ) => {
    const palette = getSpeakerPalette(seg.speaker);
    if (!seg.words || seg.words.length === 0) {
      const hit = matchesQuery(seg.text, q);
      return (
        <span
          ref={isActiveSeg ? activeWordRef : undefined}
          onClick={() => seekTo(seg.start, true)}
          className={`${isActiveSeg ? palette.spokenWordClass : hit ? SEARCH_MARK : ""} ${
            playbackUrl ? "cursor-pointer" : ""
          }`}
        >
          {seg.text.trim()}
        </span>
      );
    }
    return seg.words.map((w, wIdx) => {
      let cls = "";
      if (isActiveSeg) {
        const state = getWordKaraokeState(segIdx, wIdx, pos, w, currentTime);
        if (state === "active") cls = palette.activeWordClass;
        else if (state === "spoken") cls = palette.spokenWordClass;
      }
      if (!cls && matchesQuery(w.word, q)) cls = SEARCH_MARK;
      const isActiveWord = isActiveSeg && pos.wordIndex === wIdx;
      return (
        <React.Fragment key={`${seg.id}-w-${wIdx}`}>
          {wIdx > 0 ? " " : ""}
          <span
            ref={isActiveWord ? activeWordRef : undefined}
            onClick={(e) => {
              if (!playbackUrl) return;
              e.stopPropagation();
              seekTo(w.start, true);
            }}
            className={`transition-colors ${cls} ${
              playbackUrl ? "cursor-pointer hover:text-indigo-600 dark:hover:text-indigo-300" : ""
            }`}
          >
            {w.word.trim()}
          </span>
        </React.Fragment>
      );
    });
  };

  // Untimed translated text: paint words by proportional interpolation within the active segment
  const renderTranslatedWords = (seg: SegmentItem, isActiveSeg: boolean, attachRef = false) => {
    const palette = getSpeakerPalette(seg.speaker);
    const words = splitWords(seg.translated_text || "");
    const est = isActiveSeg
      ? estimateInterpolatedWordIndex(words, seg.start, seg.end, currentTime)
      : -1;
    return words.map((w, wIdx) => {
      let cls = "";
      if (isActiveSeg) {
        if (wIdx === est) cls = palette.activeWordClass;
        else if (wIdx < est) cls = palette.spokenWordClass;
      }
      if (!cls && matchesQuery(w, q)) cls = SEARCH_MARK;
      return (
        <React.Fragment key={`${seg.id}-t-${wIdx}`}>
          {wIdx > 0 ? " " : ""}
          <span
            ref={attachRef && isActiveSeg && wIdx === Math.min(est, words.length - 1) ? activeWordRef : undefined}
            className={`transition-colors ${cls}`}
          >
            {w}
          </span>
        </React.Fragment>
      );
    });
  };

  // Segment wrapper for the document view: exact range on hover, wavy underline when suspect
  const segmentSpan = (seg: SegmentItem, content: React.ReactNode) => {
    const suspect = seg.flags.includes("possible_hallucination");
    const range = `${formatTs(seg.start)} → ${formatTs(seg.end)}`;
    return (
      <span
        title={suspect ? `${range} · posible alucinación: revisar contra el audio` : range}
        className={suspect ? SUSPECT_MARK : undefined}
      >
        {content}
      </span>
    );
  };

  // ---------- Early states ----------

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-md rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200">
          {error}
          <button type="button" onClick={onBackToJobs} className="mt-3 block text-xs font-semibold underline">
            Volver a Jobs
          </button>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-slate-500 dark:text-slate-400">
        Cargando trabajo...
      </div>
    );
  }

  const isActiveJob = ACTIVE.has(detail.status);
  const speakerCount = result?.speakers.length || 0;
  const durationLabel = detail.duration_seconds !== null ? formatTs(detail.duration_seconds) : null;

  const langBtn = (key: LangMode) => (
    <button
      key={key}
      type="button"
      onClick={() => setLangMode(key)}
      className={`rounded-md px-3 py-1 text-xs font-medium transition ${
        effLang === key
          ? "bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white"
          : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
      }`}
    >
      {LANG_LABELS[key]}
    </button>
  );

  const viewControls = result ? (
    <>
      {langOptions.length > 0 && (
        <div
          role="group"
          aria-label="Idioma del texto"
          className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
        >
          {langOptions.map(langBtn)}
        </div>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={segmentMode}
        onClick={() => setSegmentMode((v) => !v)}
        title={
          segmentMode
            ? "Apagar para volver a la lectura por párrafos"
            : "Un segmento por fila con inicio y fin exactos"
        }
        className="group flex items-center gap-2 rounded-md px-1.5 py-1 text-xs font-medium text-slate-600 transition hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
      >
        <span>Segmentos ({segments.length})</span>
        <span
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-200 ${
            segmentMode ? "bg-[#34C759]" : "bg-slate-300 dark:bg-slate-600"
          }`}
        >
          <span
            className={`absolute left-0.5 h-4 w-4 rounded-full bg-white shadow-sm ring-1 ring-black/5 transition-transform duration-200 ${
              segmentMode ? "translate-x-4" : "translate-x-0"
            }`}
          />
        </span>
      </button>
    </>
  ) : null;

  const toggleFavorite = async () => {
    if (!detail) return;
    const pending = pendingFavoritesRef.current;
    const next = !(pending.get(detail.id) ?? detail.is_favorite);
    pending.set(detail.id, next);
    setDetail((prev) => (prev ? { ...prev, is_favorite: next } : prev));
    try {
      await client.setFavorite(detail.id, next);
      settlePendingFavorite(pending, detail.id, next);
    } catch {
      settlePendingFavorite(pending, detail.id, next);
      // Revert only: `error` replaces the whole editor, too heavy for a failed star toggle
      if (!pending.has(detail.id)) setDetail((prev) => (prev ? { ...prev, is_favorite: !next } : prev));
    }
  };

  const topBtn =
    "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition";

  return (
    <div className="flex h-screen min-w-0 flex-col">
      {/* Top bar */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900">
        <button
          type="button"
          onClick={onBackToJobs}
          title="Volver a Jobs"
          aria-label="Volver a Jobs"
          className="rounded-md p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
        >
          <IconChevronLeft />
        </button>
        <FavoriteButton
          isFavorite={detail.is_favorite}
          onToggle={() => void toggleFavorite()}
          className="-mx-1.5"
        />
        <div className="min-w-0 flex-1 lg:flex-none lg:max-w-[28%]">
          <p
            title={detail.original_filename}
            className="truncate text-sm font-semibold text-slate-900 dark:text-white"
          >
            {detail.original_filename}
          </p>
          <p className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            {detail.detected_language && (
              <span className="rounded bg-indigo-50 px-1.5 font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200">
                {detail.detected_language}
                {detail.language_probability !== null
                  ? ` · ${Math.round(detail.language_probability * 100)}%`
                  : ""}
                {result?.translated_to ? ` → ${result.translated_to}` : ""}
              </span>
            )}
            {durationLabel && <span>{durationLabel}</span>}
            {detail.model_size && <span>· {detail.model_size}</span>}
          </p>
        </div>

        {result && (
          <div className="mx-auto hidden items-center gap-2 md:flex">{viewControls}</div>
        )}

        <div className="ml-auto flex items-center gap-2">
          {result && (
            <button
              type="button"
              onClick={() => setKeyIdeasOpen((v) => !v)}
              aria-pressed={keyIdeasOpen}
              title={keyIdeasOpen ? "Volver a la transcripción" : "Fragmentos más representativos"}
              className={`${topBtn} ${
                keyIdeasOpen
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/50 dark:bg-indigo-500/15 dark:text-indigo-200"
                  : "border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              }`}
            >
              <IconBulb className="h-3.5 w-3.5" />
              Ideas clave
            </button>
          )}
          {result && (
            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              title={speakerCount === 0 ? "Sin diarización en esta corrida" : "Hablantes y búsqueda"}
              className={`${topBtn} ${
                drawerOpen
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/50 dark:bg-indigo-500/15 dark:text-indigo-200"
                  : "border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              }`}
            >
              <IconUsers className="h-3.5 w-3.5" />
              Hablantes
              <span className="rounded-full bg-slate-200/80 px-1.5 text-[10px] dark:bg-slate-700">
                {speakerCount}
              </span>
            </button>
          )}
          {result && (
            <button
              type="button"
              onClick={() => {
                setDrawerOpen(true);
                setSearchFocusNonce((n) => n + 1);
              }}
              title="Buscar en la transcripción"
              className={`${topBtn} border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800`}
            >
              <IconSearch className="h-3.5 w-3.5" />
              Buscar
            </button>
          )}
          {(detail.metrics || result) && (
            <button
              type="button"
              onClick={() => onOpenMetrics(detail.id)}
              className={`${topBtn} border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800`}
            >
              <IconChart className="h-3.5 w-3.5" />
              Métricas
            </button>
          )}
          {result && (
            <ExportMenu
              client={client}
              jobId={detail.id}
              result={result}
              preferredExportFormat={preferredExportFormat}
            />
          )}
        </div>
      </header>

      {/* Body */}
      <div className="flex min-h-0 flex-1">
        {result && drawerOpen && (
          <SpeakerDrawer
            client={client}
            jobId={detail.id}
            result={result}
            onSpeakersUpdated={(upd) => setResult((prev) => (prev ? { ...prev, ...upd } : prev))}
            focusedSpeakerId={focusedSpeakerId}
            focusNonce={focusNonce}
            searchFocusNonce={searchFocusNonce}
            query={query}
            onQueryChange={setQuery}
            matchCount={matchCount}
          />
        )}

        <main className="flex min-w-0 flex-1 flex-col bg-slate-50 dark:bg-slate-950">
          {/* Banners */}
          {(detail.error || detail.warnings.length > 0 || (detail.status === "completed" && !detail.has_playback)) && (
            <div className="space-y-1.5 px-6 pt-4">
              {detail.error && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200">
                  <strong>{detail.error.code}:</strong> {detail.error.message}
                </div>
              )}
              {detail.warnings.map((w, i) => (
                <div
                  key={`${w.code}-${i}`}
                  className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200"
                >
                  <strong>{w.code}:</strong> {w.message}
                </div>
              ))}
              {detail.status === "completed" && !detail.has_playback && (
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                  Audio de reproducción no disponible para esta corrida anterior; la línea de tiempo
                  está oculta. Los próximos archivos conservarán el audio automáticamente.
                </div>
              )}
            </div>
          )}

          {/* Live progress */}
          {isActiveJob && (
            <div className="flex flex-1 items-center justify-center p-8">
              <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-start justify-between gap-4">
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    {detail.status === "queued" ? "En cola" : "Procesando transcripción"}
                  </p>
                  {(() => {
                    const el = elapsedInfo(detail, now);
                    return el ? (
                      <div className="text-right">
                        <p className="font-mono text-lg font-semibold leading-none text-slate-900 dark:text-white">
                          {formatElapsed(el.seconds)}
                        </p>
                        <p className="mt-1 text-[10px] uppercase tracking-wide text-slate-400">
                          {detail.status === "queued" ? "en espera" : "transcurrido"}
                        </p>
                      </div>
                    ) : null;
                  })()}
                </div>
                <div className="mt-3 flex justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>
                    {detail.status === "queued" ? "Esperando turno" : stageLabel(detail.stage)}
                    {detail.queue_position ? ` (posición #${detail.queue_position})` : ""}
                  </span>
                  <span className="font-mono">{detail.progress_pct}%</span>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div
                    className="h-full rounded-full bg-indigo-500 transition-all"
                    style={{ width: `${detail.progress_pct}%` }}
                  />
                </div>
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                  El texto, el audio y la línea de tiempo se cargan automáticamente al terminar.
                </p>
              </div>
            </div>
          )}

          {!isActiveJob && !result && detail.status !== "completed" && (
            <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500 dark:text-slate-400">
              Este trabajo no tiene transcripción disponible.
            </div>
          )}

          {!isActiveJob && !result && detail.status === "completed" && (
            <div className="flex flex-1 items-center justify-center text-sm text-slate-500 dark:text-slate-400">
              Cargando transcripción...
            </div>
          )}

          {/* Mobile tab selector */}
          {result && (
            <div className="flex flex-wrap items-center gap-2 px-4 pt-3 md:hidden">{viewControls}</div>
          )}

          {/* Document view: paragraphs per speaker, original / translation / both side by side */}
          {result && keyIdeasOpen && (
            <KeyIdeasPanel
              result={result}
              canPlay={playbackUrl !== null}
              activeTime={currentTime}
              onSelect={(t) => seekTo(t, true)}
            />
          )}

          {result && !keyIdeasOpen && tab === "document" && (
            <div ref={docScrollRef} className="min-h-0 flex-1 overflow-y-auto">
              <article
                className={`mx-auto space-y-5 px-6 py-6 ${effLang === "both" ? "max-w-6xl" : "max-w-4xl"}`}
              >
                {effLang === "both" && paragraphs.length > 0 && (
                  <div className="hidden grid-cols-[150px_1fr_1fr] gap-5 border-b border-slate-200 pb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:border-slate-800 lg:grid">
                    <span />
                    <span>Original{detail.detected_language ? ` · ${detail.detected_language}` : ""}</span>
                    <span className="pl-5">
                      Traducción{result.translated_to ? ` · ${result.translated_to}` : ""}
                    </span>
                  </div>
                )}
                {effLang === "translation" && !hasSegmentTranslation ? (
                  <p className="whitespace-pre-wrap text-[15px] leading-7 text-slate-800 dark:text-slate-200">
                    {result.translated_full_text}
                  </p>
                ) : paragraphs.length === 0 ? (
                  <p className="whitespace-pre-wrap text-[15px] leading-7 text-slate-800 dark:text-slate-200">
                    {effLang === "translation" ? result.translated_full_text : result.full_text}
                  </p>
                ) : null}
                {!(effLang === "translation" && !hasSegmentTranslation) &&
                  paragraphs.map((grp, gIdx) => {
                    const palette = getSpeakerPalette(grp.speaker);
                    const label = grp.speaker ? resolveSpeakerDisplayName(grp.speaker, result) : null;
                    const firstStart = grp.items[0].seg.start;
                    const originalText = (
                      <p className="text-[15px] leading-7 text-slate-800 dark:text-slate-200">
                        {grp.items.map(({ seg, segIdx }, itemIdx) => (
                          <React.Fragment key={seg.id}>
                            {itemIdx > 0 ? " " : ""}
                            {segmentSpan(
                              seg,
                              renderWords(seg, segIdx, activePos, activePos.segmentIndex === segIdx)
                            )}
                          </React.Fragment>
                        ))}
                      </p>
                    );
                    const translatedText = (
                      <p
                        className={`text-[15px] leading-7 text-slate-700 dark:text-slate-300 ${
                          effLang === "both"
                            ? "border-t border-slate-200 pt-2 dark:border-slate-800 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0"
                            : ""
                        }`}
                      >
                        {grp.items.map(({ seg, segIdx }, itemIdx) =>
                          seg.translated_text ? (
                            <React.Fragment key={seg.id}>
                              {itemIdx > 0 ? " " : ""}
                              <span
                                onClick={() => seekTo(seg.start, true)}
                                className={playbackUrl ? "cursor-pointer" : ""}
                              >
                                {segmentSpan(
                                  seg,
                                  renderTranslatedWords(
                                    seg,
                                    activePos.segmentIndex === segIdx,
                                    effLang === "translation"
                                  )
                                )}
                              </span>
                            </React.Fragment>
                          ) : null
                        )}
                      </p>
                    );
                    return (
                      <section
                        key={`p-${gIdx}`}
                        className={`grid grid-cols-1 gap-1.5 sm:gap-5 ${
                          effLang === "both"
                            ? "sm:grid-cols-[150px_1fr] lg:grid-cols-[150px_1fr_1fr]"
                            : "sm:grid-cols-[150px_1fr]"
                        }`}
                      >
                        <div className="flex items-start gap-2 pt-1 sm:flex-col sm:gap-0.5">
                          {label && grp.speaker ? (
                            <button
                              type="button"
                              onClick={() => requestRename(grp.speaker as string)}
                              title="Renombrar hablante"
                              className={`flex min-w-0 items-center gap-1.5 text-left text-xs font-semibold hover:underline ${palette.textClass}`}
                            >
                              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${palette.dotClass}`} />
                              <span className="truncate">{label}</span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => seekTo(firstStart, true)}
                            disabled={!playbackUrl}
                            className="font-mono text-[11px] text-slate-400 enabled:hover:text-indigo-600 dark:enabled:hover:text-indigo-300 sm:pl-4"
                          >
                            {formatTs(firstStart)}
                          </button>
                          {(paragraphFrames[gIdx]?.length ?? 0) > 0 && (
                            <div className="mt-2 flex w-full max-w-[134px] flex-col gap-1.5 sm:ml-4 sm:w-[118px]">
                              {paragraphFrames[gIdx].slice(0, 3).map((pos) => (
                                <FrameThumb
                                  key={frames[pos].index}
                                  cache={frameCache}
                                  frame={frames[pos]}
                                  onOpen={() => setLightboxPos(pos)}
                                />
                              ))}
                              {paragraphFrames[gIdx].length > 3 && (
                                <button
                                  type="button"
                                  onClick={() => setLightboxPos(paragraphFrames[gIdx][3])}
                                  className="rounded-md border border-dashed border-slate-300 py-1 text-[11px] font-medium text-slate-500 transition hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:text-slate-400 dark:hover:text-indigo-300"
                                >
                                  +{paragraphFrames[gIdx].length - 3} capturas
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        {effLang === "both" ? (
                          <div className="grid grid-cols-1 gap-2 sm:col-span-1 lg:col-span-2 lg:grid-cols-2 lg:gap-5">
                            {originalText}
                            {translatedText}
                          </div>
                        ) : effLang === "translation" ? (
                          translatedText
                        ) : (
                          originalText
                        )}
                      </section>
                    );
                  })}
              </article>
            </div>
          )}

          {/* Segments view */}
          {result && !keyIdeasOpen && tab === "segments" && (
            <div ref={segScrollRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
              {filteredSegments.length === 0 ? (
                <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  Ningún segmento coincide con la búsqueda.
                </p>
              ) : (
                <div
                  className="mx-auto max-w-4xl"
                  style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative" }}
                >
                  {virtualizer.getVirtualItems().map((vRow) => {
                    const seg = filteredSegments[vRow.index];
                    const isCurrent = activePosFiltered.segmentIndex === vRow.index;
                    const palette = getSpeakerPalette(seg.speaker);
                    const suspect = seg.flags.includes("possible_hallucination");
                    const label = seg.speaker ? resolveSpeakerDisplayName(seg.speaker, result) : null;
                    return (
                      <div
                        key={seg.id}
                        data-index={vRow.index}
                        ref={virtualizer.measureElement}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          transform: `translateY(${vRow.start}px)`,
                        }}
                        className="pb-2"
                      >
                        <div
                          ref={isCurrent ? activeSegCardRef : undefined}
                          onClick={() => seekTo(seg.start, true)}
                          className={`rounded-xl border bg-white px-4 py-2.5 text-sm transition dark:bg-slate-900 ${
                            isCurrent
                              ? "border-indigo-400 shadow-sm dark:border-indigo-500/60"
                              : suspect
                              ? "border-amber-300 dark:border-amber-500/40"
                              : "border-slate-200 dark:border-slate-800"
                          } ${playbackUrl ? "cursor-pointer hover:border-indigo-300 dark:hover:border-indigo-500/40" : ""}`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                            <span className="flex items-center gap-2">
                              <span className="font-mono">
                                {formatTs(seg.start)} → {formatTs(seg.end)}
                              </span>
                              {label && seg.speaker && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    requestRename(seg.speaker as string);
                                  }}
                                  className={`flex items-center gap-1 font-semibold hover:underline ${palette.textClass}`}
                                >
                                  <span className={`h-2 w-2 rounded-full ${palette.dotClass}`} />
                                  {label}
                                </button>
                              )}
                            </span>
                            {suspect && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                                posible alucinación
                              </span>
                            )}
                          </div>
                          {(() => {
                            const original = (
                              <p className="leading-relaxed text-slate-800 dark:text-slate-100">
                                {renderWords(seg, vRow.index, activePosFiltered, isCurrent)}
                              </p>
                            );
                            const translated = (
                              <p className="leading-relaxed text-slate-700 dark:text-slate-300">
                                {seg.translated_text ? (
                                  renderTranslatedWords(seg, isCurrent, effLang === "translation")
                                ) : (
                                  <span className="text-slate-400 dark:text-slate-600">—</span>
                                )}
                              </p>
                            );
                            if (effLang === "original") return <div className="mt-1">{original}</div>;
                            if (effLang === "translation") return <div className="mt-1">{translated}</div>;
                            return (
                              <div className="mt-1 grid grid-cols-1 gap-1 lg:grid-cols-2 lg:gap-5">
                                {original}
                                <div className="border-t border-slate-100 pt-1 dark:border-slate-800 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
                                  {translated}
                                </div>
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

        </main>
      </div>

      {/* Transport + multi-track timeline */}
      {result && playbackUrl && (
        <MultiTrackTimeline
          playbackUrl={playbackUrl}
          durationHint={detail.duration_seconds ?? result.duration_seconds}
          segments={segments}
          speakers={result.speakers}
          speakerNames={result.speaker_names}
          peaks={peaks}
          theme={theme}
          autoFollow={autoFollow}
          onAutoFollowChange={setAutoFollow}
          onTimeUpdate={setCurrentTime}
          onPlayingChange={setIsPlaying}
          onHeightChange={onPlayerHeightChange}
          seekRequest={seekRequest}
          onRequestRenameSpeaker={speakerCount > 0 ? requestRename : undefined}
          frameMarkerTimes={frameMarkerTimes}
          onFrameMarkerOpen={setLightboxPos}
          frameThumbnailUrl={(pos) => frameCache.get(frames[pos].index)}
        />
      )}

      {result && (
        <FrameLightbox
          cache={frameCache}
          frames={frames}
          position={lightboxPos}
          speakerLabel={(id) => resolveSpeakerDisplayName(id, result)}
          canPlay={playbackUrl !== null}
          onNavigate={setLightboxPos}
          onClose={() => setLightboxPos(null)}
          onPlayFrom={(t) => {
            setLightboxPos(null);
            seekTo(t, true);
          }}
        />
      )}
    </div>
  );
};
