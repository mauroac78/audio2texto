import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Audio2TextClient,
  AudioPeaksPayload,
  JobDetail,
  JobResult,
  SearchMatch,
  SegmentChanges,
  SegmentItem,
  SegmentUpdateResult,
  SystemStatus,
  TranscriptChangeResult,
  VideoFrameEntry,
} from "../api/client";
import { assignFramesToGroups, createFrameUrlCache, FrameUrlCache } from "../lib/frames";
import {
  elapsedInfo,
  isHeld,
  estimateRemainingSeconds,
  formatElapsed,
  formatRemaining,
  queueLabel,
  stageLabel,
  useNow,
} from "../lib/progress";
import { FrameLightbox, FrameThumb } from "./VideoFrames";
import {
  ActiveKaraokePosition,
  computeContainerScrollTarget,
  estimateInterpolatedWordIndex,
  findActiveKaraokePosition,
  getWordKaraokeState,
  splitWords,
} from "../lib/karaoke";
import { describeCodedMessage, describeError } from "../lib/errors";
import { formatClock, jobStatusLabel, languageName } from "../lib/format";
import { resolveSpeakerDisplayName } from "../lib/metrics";
import { resolveMediaKind } from "../lib/mediaKind";
import { getSpeakerPalette } from "../lib/speakerColors";
import {
  replaceTokens,
  ResolvedSelection,
  SelectionPart,
  segmentTokens,
  SEL_LAYER_ATTR,
  SEL_SEG_ATTR,
  SelectionLayer,
} from "../lib/selection";
import { ThemeMode } from "../lib/theme";
import { btnGhostIcon, btnSecondarySm, focusRing, hintText, inputBase, searchMark, toggleOff, toggleOn } from "../lib/ui";
import { Dialog } from "./Dialog";
import { ExportMenu } from "./ExportMenu";
import { PendingFavorites, settlePendingFavorite, withPendingFavorite } from "../lib/favorites";
import { FavoriteButton } from "./FavoriteButton";
import {
  IconArrowDown,
  IconArrowUp,
  IconBulb,
  IconChart,
  IconCheck,
  IconChevronLeft,
  IconFlag,
  IconPencil,
  IconTrash,
  IconKeyboard,
  IconLanguage,
  IconSearch,
  IconSparkles,
  IconUsers,
  IconX,
} from "./icons";
import { KeyIdeasPanel } from "./KeyIdeasPanel";
import { MultiTrackTimeline, SeekRequest, TimelineControls } from "./MultiTrackTimeline";
import { SegmentEditor, SpeakerChoice } from "./SegmentEditor";
import { SelectionActions } from "./SelectionActions";
import { SpeakerActions, SpeakerDrawer } from "./SpeakerDrawer";
import { SummaryPanel } from "./SummaryPanel";
import { TranslateDialog } from "./TranslateDialog";
import { Wave } from "./Wave";
import { useSummary } from "../lib/summary";
import { diffWords, DiffToken } from "../lib/wordDiff";

interface TranscriptEditorViewProps {
  client: Audio2TextClient;
  jobId: string;
  theme: ThemeMode;
  /** Who writes the summaries; without it the button does not appear. */
  summaryProvider?: string | null;
  /** Open at this moment instead of the beginning (a result of the search). */
  openAt?: SearchMatch | null;
  /** What the server can do; offers «Traducir» when it has a translator. */
  capabilities?: SystemStatus["capabilities"] | null;
  onBackToJobs: () => void;
  onOpenMetrics: (jobId: string) => void;
  onPlayingChange?: (playing: boolean) => void;
  onPlayerHeightChange?: (height: number | null) => void;
}

type LangMode = "original" | "translation" | "both";

const SUSPECT_MARK =
  "underline decoration-amber-600 decoration-wavy decoration-1 underline-offset-4 dark:decoration-amber-400";

const NO_POS: ActiveKaraokePosition = { segmentIndex: -1, wordIndex: -1 };
const ACTIVE = new Set(["queued", "running", "cancelling"]);
// What changed in a hand-corrected fragment (dialog "Corregido a mano")
const DIFF_ADDED =
  "rounded-sm bg-brand-50 font-medium text-brand-900 underline decoration-brand-500 decoration-2 underline-offset-4 dark:bg-brand-500/15 dark:text-brand-100";
const DIFF_REMOVED = "text-ink-500 line-through decoration-ink-500 dark:text-ink-400";
const renderDiff = (tokens: DiffToken[]) => {
  // Neighbouring words that changed read as one change: "de verdad." gets one mark, not two
  const runs: DiffToken[] = [];
  for (const t of tokens) {
    const last = runs[runs.length - 1];
    if (last && last.kind === t.kind) last.word += ` ${t.word}`;
    else runs.push({ ...t });
  }
  return runs.map((t, i) => (
    <React.Fragment key={i}>
      {i > 0 ? " " : ""}
      {t.kind === "added" ? (
        <ins className={DIFF_ADDED}>{t.word}</ins>
      ) : t.kind === "removed" ? (
        <del className={DIFF_REMOVED}>{t.word}</del>
      ) : (
        t.word
      )}
    </React.Fragment>
  ));
};

const searchMark_CURRENT =
  "rounded-sm bg-amber-300 text-ink-950 shadow-[0_0_0_2px] shadow-amber-500 dark:bg-amber-400 dark:text-ink-950";
const UPCOMING_WORD = "text-ink-600 dark:text-ink-400";
const POS_KEY = (jobId: string) => `a2t_pos_${jobId}`;

/** In the review list: may not match the audio, or a split part whose translation needs a person. */
function needsReview(seg: SegmentItem): boolean {
  return (
    seg.flags.includes("possible_hallucination") ||
    seg.flags.includes("translation_pending") ||
    seg.flags.includes("translation_check")
  );
}

/** Split part that kept the whole translation: it still says what the other parts say. */
const TRANSLATION_CHECK_HINT = "Esta traducción también dice lo de las partes que separaste: ajustala";

function matchesQuery(text: string, q: string): boolean {
  return q.length > 0 && text.toLowerCase().includes(q);
}

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'));
}

function useMediaQuery(query: string): boolean {
  const get = () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query).matches : true);
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    if (!window.matchMedia) return;
    const mql = window.matchMedia(query);
    const on = () => setMatches(mql.matches);
    on();
    mql.addEventListener?.("change", on);
    return () => mql.removeEventListener?.("change", on);
  }, [query]);
  return matches;
}

const SHORTCUT_GROUPS: Array<{ title: string; items: Array<[string, string]> }> = [
  {
    title: "Escuchar",
    items: [
      ["Espacio o K", "Reproducir o pausar"],
      ["← / → o J / L", "Retroceder o adelantar 5 segundos"],
      ["Clic en una palabra", "Escuchar desde ahí"],
    ],
  },
  {
    title: "Buscar y revisar",
    items: [
      ["/ o Ctrl+F", "Buscar en el texto"],
      ["Enter / Mayús+Enter", "Siguiente o anterior coincidencia"],
      ["N / Mayús+N", "Siguiente o anterior fragmento para revisar"],
    ],
  },
  {
    title: "Corregir",
    items: [
      ["Lápiz, doble clic o E", "Corregir el fragmento (con E: el del párrafo enfocado, el buscado, el que revisás o el que suena)"],
      ["Seleccionar palabras", "Corregir solo esas palabras o elegir quién las dice (parte el fragmento)"],
      ["Mayús+flechas en el formulario", "Seleccionar palabras para pasárselas a otra voz"],
      ["Ctrl+Z / Ctrl+Mayús+Z", "Deshacer o rehacer la última corrección, partición, unión de voces, «Está bien» o nombre de voz"],
    ],
  },
  {
    title: "En la línea de tiempo",
    items: [
      ["← / →", "Moverse 5 segundos"],
      ["Mayús+← / →", "Moverse 1 segundo"],
      ["Re Pág / Av Pág", "Adelantar o retroceder 30 segundos"],
      ["Inicio / Fin", "Ir al principio o al final"],
      ["Enter", "Reproducir o pausar"],
    ],
  },
  {
    title: "En todo el editor",
    items: [
      ["Tab al entrar al texto", "Aparece «Saltar al reproductor»"],
      ["Esc", "Limpiar la búsqueda o cerrar un panel"],
      ["?", "Mostrar esta ayuda"],
    ],
  },
];

export const TranscriptEditorView: React.FC<TranscriptEditorViewProps> = ({
  client,
  jobId,
  theme,
  summaryProvider = null,
  openAt = null,
  capabilities = null,
  onBackToJobs,
  onOpenMetrics,
  onPlayingChange,
  onPlayerHeightChange,
}) => {
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [result, setResult] = useState<JobResult | null>(null);
  const [peaks, setPeaks] = useState<AudioPeaksPayload | null>(null);
  const [playbackUrl, setPlaybackUrl] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; detail: string | null } | null>(null);

  const isLarge = useMediaQuery("(min-width: 1024px)");
  // The speakers panel opens by itself only when the text keeps a comfortable width beside it
  const isXLarge = useMediaQuery("(min-width: 1280px)");
  const [segmentMode, setSegmentMode] = useState(false);
  const [langMode, setLangMode] = useState<LangMode>("both");
  const [drawerOpen, setDrawerOpen] = useState(false);
  // What takes the place of the text: the highlights or the summary
  const [sidePanel, setSidePanel] = useState<"ideas" | "summary" | null>(null);
  const panelOpen = sidePanel !== null;
  const summary = useSummary(client, jobId, sidePanel === "summary", result?.revision);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [focusedSpeakerId, setFocusedSpeakerId] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const [query, setQuery] = useState("");
  const [matchCursor, setMatchCursor] = useState(0);
  const [reviewCursor, setReviewCursor] = useState(-1);
  const [resumeAt, setResumeAt] = useState<number | null>(null);
  const [editingSegId, setEditingSegId] = useState<number | null>(null);
  const [editedInfoId, setEditedInfoId] = useState<number | null>(null);
  const [discardedOpen, setDiscardedOpen] = useState(false);
  const [notice, setNotice] = useState<{ message: string; actionLabel?: string; action?: () => void; nonce: number } | null>(
    null
  );

  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [autoFollow, setAutoFollow] = useState(true);
  const [seekRequest, setSeekRequest] = useState<SeekRequest | null>(null);
  const [frames, setFrames] = useState<VideoFrameEntry[]>([]);
  const now = useNow(detail !== null && ACTIVE.has(detail.status));
  const [lightboxPos, setLightboxPos] = useState<number | null>(null);

  // Authenticated frame images, fetched lazily and released when leaving the job.
  // Created in an effect (not useMemo) so StrictMode's mount-unmount-mount never hands out a disposed cache.
  const [frameCache, setFrameCache] = useState<FrameUrlCache | null>(null);
  useEffect(() => {
    const cache = createFrameUrlCache((index) => client.fetchFrameBlob(jobId, index));
    setFrameCache(cache);
    return () => cache.dispose();
  }, [client, jobId]);

  const pendingFavoritesRef = useRef<PendingFavorites>(new Map());
  const docScrollRef = useRef<HTMLDivElement | null>(null);
  const segScrollRef = useRef<HTMLDivElement | null>(null);
  const activeWordRef = useRef<HTMLSpanElement | null>(null);
  const activeSegCardRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRef = useRef<{ target: number; expiresAt: number } | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const controlsRef = useRef<TimelineControls | null>(null);
  const lastSavedPosRef = useRef(0);
  const sectionRef = useRef<HTMLElement | null>(null);
  const shortcutsTopRef = useRef<HTMLDivElement | null>(null);
  const resultRef = useRef<JobResult | null>(null);
  resultRef.current = result;
  type EditEntry =
    | { kind?: "segment"; id: number; before: SegmentItem; after: SegmentItem }
    | { kind: "merge"; from: string; into: string }
    | { kind: "split"; before: SegmentItem; from: number; to: number; speaker: string }
    | { kind: "batch"; items: Array<{ id: number; before: SegmentItem; after: SegmentItem }> }
    | { kind: "review"; id: number; flags: string[] }
    | { kind: "rename"; speaker: string; before: string; after: string };
  const undoRef = useRef<EditEntry[]>([]);
  const redoRef = useRef<EditEntry[]>([]);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const lastEditedIdRef = useRef<number | null>(null);
  const followBeforeEditRef = useRef<boolean | null>(null);

  // Load detail / result, polling while the job is active; "Reintentar" bumps the attempt
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [translateOpen, setTranslateOpen] = useState(false);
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
    setSidePanel(null);
    setResumeAt(null);
    setReviewCursor(-1);
    setEditingSegId(null);
    setEditedInfoId(null);
    setNotice(null);
    undoRef.current = [];
    redoRef.current = [];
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
        if (!cancelled) setError(describeError(err, "No se pudo abrir la transcripción. Probá de nuevo."));
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [client, jobId, loadAttempt]);

  // The speakers panel opens by itself only on wide screens and when there are voices to name
  const speakerTotal = result?.speakers.length ?? 0;
  useEffect(() => {
    if (result) setDrawerOpen(isXLarge && speakerTotal > 0);
    // Only when a result arrives; later the user decides
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result?.job_id]);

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

  // Resume where the person left off: offered, never forced
  useEffect(() => {
    if (!playbackUrl) return;
    try {
      const saved = Number(localStorage.getItem(POS_KEY(jobId)));
      const dur = detail?.duration_seconds ?? 0;
      if (Number.isFinite(saved) && saved > 10 && (!dur || saved < dur - 5) && !openAt) setResumeAt(saved);
    } catch {
      // storage unavailable
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playbackUrl, jobId]);

  useEffect(() => {
    if (!playbackUrl || currentTime <= 0) return;
    if (Math.abs(currentTime - lastSavedPosRef.current) < 5 && isPlaying) return;
    lastSavedPosRef.current = currentTime;
    try {
      localStorage.setItem(POS_KEY(jobId), String(Math.floor(currentTime)));
    } catch {
      // storage unavailable
    }
  }, [currentTime, isPlaying, playbackUrl, jobId]);

  const allSegments = useMemo(() => result?.segments || [], [result]);
  // Fragments removed as invented stay in the file (restorable) but leave reading, search and timeline
  const segments = useMemo(() => allSegments.filter((sg) => !sg.discarded), [allSegments]);
  const discardedSegments = useMemo(() => allSegments.filter((sg) => sg.discarded), [allSegments]);
  const visibleResult = useMemo(() => (result ? { ...result, segments } : null), [result, segments]);
  // What an export carries: split parts count once, like in the jobs list
  const exportSummary = useMemo(
    () => ({
      edited: new Set(segments.filter((sg) => sg.original).map((sg) => sg.split_of ?? sg.id)).size,
      toReview: segments.filter(needsReview).length,
      untranslated: segments.filter((sg) => !sg.translated_text && sg.flags.includes("translation_pending")).length,
    }),
    [segments]
  );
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
  const originalLangName = languageName(result?.detected_language || detail?.detected_language) || "Original";
  const translatedLangName = languageName(result?.translated_to) || "Traducción";
  const langLabel: Record<LangMode, string> = {
    original: originalLangName,
    translation: translatedLangName,
    both: "Ambos",
  };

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

  // Search keeps the whole text in view and steps through the matches ("2 de 14")
  const matchIndices = useMemo(
    () => (q ? segments.map((s, i) => (segmentMatches(s) ? i : -1)).filter((i) => i >= 0) : []),
    [segments, q, segmentMatches]
  );
  const matchCount = matchIndices.length;
  const currentMatchSeg = matchCount > 0 ? matchIndices[Math.min(matchCursor, matchCount - 1)] : -1;
  useEffect(() => setMatchCursor(0), [q]);

  const reviewIndices = useMemo(
    () => segments.map((s, i) => (needsReview(s) ? i : -1)).filter((i) => i >= 0),
    [segments]
  );

  const karaokeEnabled = playbackUrl !== null && (isPlaying || currentTime > 0 || seekRequest !== null);

  const activePos = useMemo(
    () => (karaokeEnabled ? findActiveKaraokePosition(segments, currentTime) : NO_POS),
    [karaokeEnabled, segments, currentTime]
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
  // Rendered paragraphs that are not playing. The playhead moves ~60 times a second; on a long meeting
  // re-rendering every paragraph each frame is what made the karaoke stutter, so only the paragraph that
  // holds the active (or edited) fragment is rebuilt. Anything else a paragraph shows starts a new cache.
  // "Ambos" goes side by side only when the transcript pane (not the window) fits two readable columns
  const [wideText, setWideText] = useState(false);
  const hasDetail = detail !== null;
  useLayoutEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const fits = (w: number) => w >= 880;
    setWideText(fits(el.getBoundingClientRect().width));
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => setWideText(fits(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasDetail]);
  const wideBoth = effLang === "both" && wideText;

  // "Corregir" pencil beside the fragment under the pointer (document view, screens with a gutter)
  const [pen, setPen] = useState<{ segId: number; top: number; left: number } | null>(null);
  const penHideRef = useRef<number | null>(null);
  const cancelPenHide = () => {
    if (penHideRef.current !== null) window.clearTimeout(penHideRef.current);
    penHideRef.current = null;
  };
  const schedulePenHide = () => {
    cancelPenHide();
    penHideRef.current = window.setTimeout(() => setPen(null), 250);
  };
  useEffect(() => setPen(null), [segments, effLang, wideBoth, editingSegId, panelOpen]);
  useEffect(() => cancelPenHide, []);
  const placePen = (span: HTMLElement | null) => {
    const scroller = docScrollRef.current;
    if (editingSegId !== null || !span || !scroller) return;
    cancelPenHide();
    const first = span.getClientRects()[0];
    if (!first) return;
    const box = scroller.getBoundingClientRect();
    const left = first.left - box.left + scroller.scrollLeft - 32;
    if (left < 8) return; // no gutter (phones): selecting words or "Ver por fragmentos" corrects there
    const segId = Number(span.getAttribute("data-seg-id"));
    const top = first.top - box.top + scroller.scrollTop + first.height / 2;
    setPen((prev) => (prev && prev.segId === segId && prev.top === top && prev.left === left ? prev : { segId, top, left }));
  };

  const paragraphCache = useMemo(
    () => new Map<number, React.ReactNode>(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paragraphs, effLang, wideBoth, q, currentMatchSeg, editingSegId, playbackUrl, result, frameCache, paragraphFrames, frames, hasSegmentTranslation]
  );
  const frameMarkerTimes = useMemo(() => frames.map((f) => f.time), [frames]);
  const matchTimes = useMemo(() => matchIndices.map((i) => segments[i].start), [matchIndices, segments]);
  const reviewTimes = useMemo(() => reviewIndices.map((i) => segments[i].start), [reviewIndices, segments]);

  const virtualizer = useVirtualizer({
    count: segments.length,
    getScrollElement: () => segScrollRef.current,
    estimateSize: () => 78,
    overscan: 8,
  });

  // The row holding the form measures itself. The list library keeps a row's first height and only
  // learns of a change from its own resize notice, which it drops in some cases (a scroll in flight, a
  // jump): the next fragments then sat over the form. While the form is open its row reports every
  // change of height, and once more when it goes back to being a card.
  const editorRowWatch = useRef<{ node: HTMLElement; ro: ResizeObserver } | null>(null);
  const editorRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      virtualizer.measureElement(node);
      const resize = (el: HTMLElement) => {
        const index = Number(el.getAttribute("data-index"));
        if (el.isConnected && Number.isInteger(index)) virtualizer.resizeItem(index, el.offsetHeight);
      };
      const prev = editorRowWatch.current;
      if (prev) {
        prev.ro.disconnect();
        editorRowWatch.current = null;
        window.requestAnimationFrame(() => resize(prev.node));
      }
      if (!node) return;
      const ro = new ResizeObserver(() => resize(node));
      ro.observe(node);
      editorRowWatch.current = { node, ro };
      resize(node);
    },
    [virtualizer]
  );

  useEffect(() => {
    pendingScrollRef.current = null;
    if (tab === "segments" && !panelOpen && segments.length > 0) virtualizer.measure();
  }, [tab, panelOpen, segments.length, virtualizer]);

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
      const t = performance.now();
      const pending = pendingScrollRef.current;
      if (pending && t < pending.expiresAt && Math.abs(target - pending.target) < 140) return;
      pendingScrollRef.current = { target, expiresAt: t + 450 };
      container.scrollTo({ top: target, behavior: "smooth" });
    };

    if (tab === "document" && activePos.segmentIndex >= 0) {
      const c = docScrollRef.current;
      const el = activeWordRef.current;
      if (c && el) scrollTo(c, el);
    } else if (tab === "segments" && activePos.segmentIndex >= 0) {
      const c = segScrollRef.current;
      const el = activeWordRef.current || activeSegCardRef.current;
      if (c && el) scrollTo(c, el);
      else if (c) virtualizer.scrollToIndex(activePos.segmentIndex, { align: "center" });
    }
  }, [tab, effLang, autoFollow, karaokeEnabled, activePos.segmentIndex, activePos.wordIndex, virtualizer]);

  const seekTo = useCallback(
    (time: number, autoplay = true) => {
      if (!playbackUrl) return;
      setCurrentTime(time);
      setSeekRequest((prev) => ({ time, autoplay, nonce: (prev?.nonce || 0) + 1 }));
    },
    [playbackUrl]
  );

  /** Brings a segment into view in either layout (search and review navigation). */
  const revealSegment = useCallback(
    (segIdx: number) => {
      if (segIdx < 0) return;
      if (isPlaying && autoFollow) setAutoFollow(false);
      setSidePanel(null);
      window.requestAnimationFrame(() => {
        if (tab === "segments") {
          virtualizer.scrollToIndex(segIdx, { align: "center" });
        } else {
          const el = docScrollRef.current?.querySelector<HTMLElement>(`[data-seg="${segIdx}"]`);
          el?.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      });
    },
    [tab, virtualizer, isPlaying, autoFollow]
  );

  // Opened from a search: show that moment, and leave the player there, once each is ready
  const openAtReady = openAt !== null && segments.length > 0;
  useEffect(() => {
    const container = docScrollRef.current;
    if (!openAt || !openAtReady || !container) return;
    const byId = segments.findIndex((s) => s.id === openAt.segment_id);
    const segIdx = byId >= 0 ? byId : segments.findIndex((s) => s.end >= openAt.start);
    const show = () => container.querySelector(`[data-seg="${segIdx}"]`)?.scrollIntoView({ block: "center" });
    show();
    // The side menu is still folding: the text gets wider and the moment moves with each step.
    // Until the person does something, or for a few seconds: a long text takes its time to settle
    const observer = new ResizeObserver(show);
    observer.observe(container);
    // ...and then it may go from one column to two, which only changes the height of what is inside
    for (const child of container.children) observer.observe(child);
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const stop = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      inputs.forEach((type) => window.removeEventListener(type, stop));
    };
    const timer = window.setTimeout(stop, 5000);
    inputs.forEach((type) => window.addEventListener(type, stop, { passive: true }));
    return stop;
    // Only when it opens; later the person decides
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAt, openAtReady]);
  useEffect(() => {
    if (openAt && playbackUrl) seekTo(openAt.start, false);
  }, [openAt, playbackUrl, seekTo]);

  const stepMatch = useCallback(
    (dir: 1 | -1) => {
      if (matchCount === 0) return;
      const next = (Math.min(matchCursor, matchCount - 1) + dir + matchCount) % matchCount;
      setMatchCursor(next);
      revealSegment(matchIndices[next]);
    },
    [matchCount, matchCursor, matchIndices, revealSegment]
  );

  // Reveal the first match while typing
  useEffect(() => {
    if (matchCount > 0) revealSegment(matchIndices[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const stepReview = useCallback(
    (dir: 1 | -1) => {
      if (reviewIndices.length === 0) return;
      const next =
        reviewCursor < 0
          ? dir === 1
            ? 0
            : reviewIndices.length - 1
          : (reviewCursor + dir + reviewIndices.length) % reviewIndices.length;
      setReviewCursor(next);
      const segIdx = reviewIndices[next];
      seekTo(segments[segIdx].start, false);
      revealSegment(segIdx);
    },
    [reviewIndices, reviewCursor, segments, seekTo, revealSegment]
  );

  // ---------- Manual corrections ----------

  const showNotice = useCallback((message: string, actionLabel?: string, action?: () => void) => {
    setNotice({ message, actionLabel, action, nonce: Date.now() });
  }, []);
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), notice.action ? 8000 : 4000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const applyUpdate = useCallback((res: SegmentUpdateResult) => {
    const prev = resultRef.current;
    if (!prev) return;
    const next: JobResult = {
      ...prev,
      revision: res.revision,
      full_text: res.full_text,
      translated_full_text: res.translated_full_text,
      speakers: res.speakers,
      segments: prev.segments
        .filter((sg) => !res.removed_segment_ids?.includes(sg.id))
        .map((sg) => (sg.id === res.segment.id ? res.segment : sg)),
    };
    resultRef.current = next;
    setResult(next);
  }, []);

  const segById = (id: number) => resultRef.current?.segments.find((sg) => sg.id === id) ?? null;

  /** Saves a change; recorded ones can be undone with Ctrl+Z. Errors reach the caller. */
  const commitChange = useCallback(
    async (id: number, changes: SegmentChanges, record = true) => {
      const before = segById(id);
      const res = await client.updateSegment(jobId, id, changes, resultRef.current?.revision);
      applyUpdate(res);
      if (record && before) {
        undoRef.current.push({ id, before, after: res.segment });
        if (undoRef.current.length > 50) undoRef.current.shift();
        redoRef.current = [];
      }
      return res.segment;
    },
    [client, jobId, applyUpdate]
  );

  /** Brings a segment back to an earlier state (undo / redo). */
  const restoreTo = useCallback(
    async (target: SegmentItem) => {
      const rev = resultRef.current?.revision;
      const res = !target.original
        ? await client.revertSegment(jobId, target.id, rev)
        : await client.updateSegment(
            jobId,
            target.id,
            {
              text: target.text,
              ...(target.translated_text ? { translated_text: target.translated_text } : {}),
              ...(target.speaker ? { speaker: target.speaker } : {}),
              discarded: Boolean(target.discarded),
            },
            rev
          );
      applyUpdate(res);
    },
    [client, jobId, applyUpdate]
  );

  const failNotice = useCallback(
    (err: unknown) => showNotice(describeError(err, "No se pudo aplicar el cambio. Probá de nuevo.").message),
    [showNotice]
  );

  /** Changes that answer with the whole transcript (voices). */
  const applyTranscriptChange = useCallback((res: TranscriptChangeResult) => {
    resultRef.current = res.result;
    setResult(res.result);
  }, []);

  const replayEntry = useCallback(
    async (entry: EditEntry, direction: "undo" | "redo") => {
      const rev = resultRef.current?.revision;
      if (entry.kind === "merge") {
        applyTranscriptChange(
          direction === "undo"
            ? await client.undoSpeakerMerge(jobId, entry.from, rev)
            : await client.mergeSpeakers(jobId, entry.from, entry.into, rev)
        );
        return;
      }
      if (entry.kind === "rename") {
        const current = resultRef.current;
        if (!current) return;
        const name = direction === "undo" ? entry.before : entry.after;
        const names = Object.fromEntries(
          current.speakers.map((s) => [
            s.id,
            s.id === entry.speaker ? name : current.speaker_names?.[s.id] || s.name || "",
          ])
        );
        const updated = await client.updateSpeakerNames(jobId, names);
        const next = { ...current, speaker_names: updated.speaker_names, speakers: updated.speakers, revision: updated.revision };
        resultRef.current = next;
        setResult(next);
        return;
      }
      if (entry.kind === "review") {
        applyUpdate(
          await client.updateSegment(
            jobId,
            entry.id,
            direction === "undo" ? { reviewed: false, restore_flags: entry.flags } : { reviewed: true },
            rev
          )
        );
        return;
      }
      if (entry.kind === "batch") {
        // Undo goes back last to first; redo replays in order
        const items = direction === "undo" ? [...entry.items].reverse() : entry.items;
        for (const it of items) await restoreTo(direction === "undo" ? it.before : it.after);
        return;
      }
      if (entry.kind === "split") {
        const { before } = entry;
        if (direction === "redo") {
          applyTranscriptChange(await client.splitSegment(jobId, before.id, entry.from, entry.to, entry.speaker, rev));
          return;
        }
        // Rejoin the parts, then bring back corrections the fragment already had
        applyUpdate(await client.revertSegment(jobId, before.id, rev));
        if (before.original && before.split_of == null) await restoreTo(before);
        return;
      }
      await restoreTo(direction === "undo" ? entry.before : entry.after);
    },
    [client, jobId, restoreTo, applyTranscriptChange, applyUpdate]
  );

  const redo = useCallback(async () => {
    const entry = redoRef.current.pop();
    if (!entry) return;
    try {
      await replayEntry(entry, "redo");
      undoRef.current.push(entry);
      showNotice(
        entry.kind === "merge"
          ? "Voces unidas de nuevo"
          : entry.kind === "split"
            ? "Fragmento partido de nuevo"
            : entry.kind === "review"
              ? "Marcado como revisado de nuevo"
              : entry.kind === "rename"
                ? "Nombre cambiado de nuevo"
              : "Corrección rehecha"
      );
    } catch (err) {
      redoRef.current.push(entry);
      failNotice(err);
    }
  }, [replayEntry, showNotice, failNotice]);

  const undo = useCallback(async () => {
    const entry = undoRef.current.pop();
    if (!entry) {
      showNotice("No hay correcciones para deshacer");
      return;
    }
    try {
      await replayEntry(entry, "undo");
      // A part split again is rejoined with the whole fragment: there is no exact way back to redo
      if (entry.kind === "split" && entry.before.split_of != null) {
        showNotice("Se volvió a juntar el fragmento completo");
        return;
      }
      redoRef.current.push(entry);
      showNotice(
        entry.kind === "merge"
          ? "Unión deshecha"
          : entry.kind === "split"
            ? "Fragmento unido de nuevo"
            : entry.kind === "review"
              ? "Vuelve a la lista para revisar"
              : entry.kind === "rename"
                ? "Nombre anterior restaurado"
              : entry.kind === "batch" && entry.items.length > 1
              ? `${entry.items.length} correcciones deshechas`
              : "Corrección deshecha",
        "Rehacer",
        () => void redo()
      );
    } catch (err) {
      undoRef.current.push(entry);
      failNotice(err);
    }
  }, [replayEntry, showNotice, failNotice, redo]);

  const autoFollowRef = useRef(autoFollow);
  autoFollowRef.current = autoFollow;
  const openEditor = useCallback(
    (id: number) => {
      if (!resultRef.current) return;
      controlsRef.current?.pause();
      if (followBeforeEditRef.current === null) followBeforeEditRef.current = autoFollowRef.current;
      setAutoFollow(false);
      setEditedInfoId(null);
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      lastEditedIdRef.current = id;
      setEditingSegId(id);
    },
    []
  );

  const closeEditor = useCallback(() => {
    setEditingSegId(null);
    if (followBeforeEditRef.current !== null) {
      setAutoFollow(followBeforeEditRef.current);
      followBeforeEditRef.current = null;
    }
    window.requestAnimationFrame(() => {
      const el = returnFocusRef.current;
      // Back to what opened the form (the review's "Corregir", a pencil…), unless it was inside the form itself
      if (el && el.isConnected && el.offsetParent !== null && !el.closest("[data-segment-editor]")) {
        el.focus();
        return;
      }
      // The control was re-rendered while the form was open: its new copy, or the paragraph's time
      const holders = Array.from(document.querySelectorAll<HTMLElement>(`[data-seg-id="${lastEditedIdRef.current}"]`));
      const again =
        holders.map((h) => h.querySelector<HTMLElement>("button")).find(Boolean) ??
        holders[0]?.closest("article section")?.querySelector<HTMLElement>('button[aria-label^="Reproducir desde"]');
      if (again && el && el.tagName === "BUTTON" && !el.closest("[data-segment-editor]")) again.focus();
      else sectionRef.current?.focus();
    });
  }, []);

  // A fragment that leaves the review list must not shift "Revisando k de N" onto another one
  const keepReviewCursor = (id: number) => {
    const segIdx = segments.findIndex((sg) => sg.id === id);
    const pos = reviewIndices.indexOf(segIdx);
    if (pos >= 0 && pos <= reviewCursor) setReviewCursor((c) => c - 1);
  };

  const saveEdit = async (id: number, changes: SegmentChanges) => {
    await commitChange(id, changes);
    keepReviewCursor(id);
    closeEditor();
    showNotice("Corrección guardada", "Deshacer", () => void undo());
  };

  const discardSegment = async (id: number) => {
    await commitChange(id, { discarded: true });
    keepReviewCursor(id);
    closeEditor();
    showNotice("Fragmento quitado de la lectura y de las exportaciones", "Deshacer", () => void undo());
  };

  const restoreDiscarded = async (id: number) => {
    try {
      await commitChange(id, { discarded: false });
      showNotice("Fragmento restaurado", "Deshacer", () => void undo());
    } catch (err) {
      failNotice(err);
    }
  };

  const revertToOriginal = async (id: number) => {
    const before = segById(id);
    try {
      const res = await client.revertSegment(jobId, id, resultRef.current?.revision);
      applyUpdate(res);
      if (before) {
        undoRef.current.push({ id, before, after: res.segment });
        redoRef.current = [];
      }
      setEditedInfoId(null);
      showNotice("Volviste al texto original", "Deshacer", () => void undo());
    } catch (err) {
      failNotice(err);
    }
  };

  // "Está bien": the fragment was checked against the audio and stays as it is
  const markReviewed = async () => {
    const segIdx = reviewIndices[reviewCursor];
    if (segIdx === undefined) return;
    const target = segments[segIdx];
    try {
      await commitChange(target.id, { reviewed: true }, false);
      // "Está bien" goes into the undo history like any correction
      undoRef.current.push({ kind: "review", id: target.id, flags: [...target.flags] });
      if (undoRef.current.length > 50) undoRef.current.shift();
      redoRef.current = [];
      const remaining = (resultRef.current?.segments ?? [])
        .filter((sg) => !sg.discarded)
        .map((sg, i) => (needsReview(sg) ? i : -1))
        .filter((i) => i >= 0);
      if (remaining.length === 0) {
        setReviewCursor(-1);
        showNotice("No quedan fragmentos para revisar", "Deshacer", () => void actionsRef.current.undo());
        return;
      }
      const nextCursor = Math.min(reviewCursor, remaining.length - 1);
      setReviewCursor(nextCursor);
      const nextIdx = remaining[nextCursor];
      const nextSeg = (resultRef.current?.segments ?? []).filter((sg) => !sg.discarded)[nextIdx];
      if (nextSeg) seekTo(nextSeg.start, false);
      revealSegment(nextIdx);
      showNotice("Marcado como revisado", "Deshacer", () => void actionsRef.current.undo());
    } catch (err) {
      failNotice(err);
    }
  };

  /** The fragment E acts on: the current search match, the one under review, or the one playing. */
  const editFocusedSegment = () => {
    // What has keyboard focus wins: a fragment's own control, or the paragraph whose time is focused
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const inDoc = focused && docScrollRef.current?.contains(focused) ? focused : null;
    const holder =
      inDoc?.closest<HTMLElement>("[data-seg-id]") ??
      inDoc?.closest("article section")?.querySelector<HTMLElement>("[data-seg-id]") ??
      null;
    if (holder) {
      openEditor(Number(holder.getAttribute("data-seg-id")));
      return;
    }
    // Fragments view: the card whose control has focus
    const inSegs = focused && segScrollRef.current?.contains(focused) ? focused : null;
    const row = inSegs?.closest<HTMLElement>("[data-index]");
    const rowSeg = row ? segments[Number(row.getAttribute("data-index"))] : undefined;
    if (rowSeg) {
      openEditor(rowSeg.id);
      return;
    }
    let idx = -1;
    if (q && matchCount > 0) idx = currentMatchSeg;
    else if (reviewCursor >= 0 && reviewIndices[reviewCursor] !== undefined) idx = reviewIndices[reviewCursor];
    else if (activePos.segmentIndex >= 0) idx = activePos.segmentIndex;
    if (idx < 0 || !segments[idx]) {
      showNotice("Para corregir con el teclado, llegá con Tab a la hora de un párrafo, buscá un texto, recorré los fragmentos para revisar o reproducí el audio.");
      return;
    }
    revealSegment(idx);
    openEditor(segments[idx].id);
  };

  const actionsRef = useRef({ undo, redo, editFocusedSegment });
  actionsRef.current = { undo, redo, editFocusedSegment };

  const requestRename = (speakerId: string) => {
    setDrawerOpen(true);
    setFocusedSpeakerId(speakerId);
    setFocusNonce((n) => n + 1);
  };

  // Keyboard shortcuts (see SHORTCUT_GROUPS); never while typing or inside a dialog
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f" && result) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y") &&
        !isTypingTarget(e.target) &&
        !document.querySelector('[aria-modal="true"]')
      ) {
        e.preventDefault();
        if (e.key.toLowerCase() === "y" || e.shiftKey) void actionsRef.current.redo();
        else void actionsRef.current.undo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingTarget(e.target) || document.querySelector('[aria-modal="true"]')) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const onControl = Boolean(target?.closest('button, a, summary, [role="slider"], [role="radio"], [role="tab"], [role="menuitem"]'));
      const key = e.key;
      if (key === "?") {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (key === "/" && result) {
        e.preventDefault();
        searchRef.current?.focus();
      } else if ((key === " " && !onControl) || key === "k" || key === "K") {
        if (!controlsRef.current) return;
        e.preventDefault();
        controlsRef.current.togglePlay();
      } else if ((key === "ArrowLeft" && !onControl) || key === "j" || key === "J") {
        if (!controlsRef.current) return;
        e.preventDefault();
        controlsRef.current.skip(-5);
      } else if ((key === "ArrowRight" && !onControl) || key === "l" || key === "L") {
        if (!controlsRef.current) return;
        e.preventDefault();
        controlsRef.current.skip(5);
      } else if ((key === "e" || key === "E") && result) {
        e.preventDefault();
        actionsRef.current.editFocusedSegment();
      } else if (key === "n" || key === "N") {
        if (reviewIndices.length === 0) return;
        e.preventDefault();
        stepReview(e.shiftKey ? -1 : 1);
      } else if (key === "Escape" && drawerOpen && !isLarge) {
        setDrawerOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [result, reviewIndices.length, stepReview, drawerOpen, isLarge]);

  // ---------- Rendering helpers ----------

  // Marks the text of each fragment so a selection can be mapped back to its words
  const selAttrs = (seg: SegmentItem, layer: SelectionLayer) => ({
    [SEL_SEG_ATTR]: seg.id,
    [SEL_LAYER_ATTR]: layer,
  });
  // A click that ends a text selection must not jump the audio
  // A click on the text listens from there, but only once it is clear it was not the first half of
  // a double click (which opens the form): otherwise correcting would also move the audio
  const pendingSeekRef = useRef<number | null>(null);
  const currentTimeRef = useRef(0);
  currentTimeRef.current = currentTime;
  // A slow double click (the system allows up to ~500 ms) can arrive after the jump: then go back
  const clickSeekRef = useRef<{ from: number; at: number } | null>(null);
  const seekOnClick = (e: React.MouseEvent, time: number) => {
    if (pendingSeekRef.current !== null) window.clearTimeout(pendingSeekRef.current);
    pendingSeekRef.current = null;
    if (e.detail > 1) return;
    if (e.detail === 0) {
      seekTo(time, true); // keyboard activation: no double click to wait for
      return;
    }
    pendingSeekRef.current = window.setTimeout(() => {
      pendingSeekRef.current = null;
      clickSeekRef.current = { from: currentTimeRef.current, at: performance.now() };
      seekTo(time, true);
    }, 250);
  };
  /** The double click opens the form: the audio stays where it was before the first click. */
  const openFromDoubleClick = (id: number) => {
    if (pendingSeekRef.current !== null) window.clearTimeout(pendingSeekRef.current);
    pendingSeekRef.current = null;
    const jumped = clickSeekRef.current;
    clickSeekRef.current = null;
    if (jumped && performance.now() - jumped.at < 600) seekTo(jumped.from, false);
    window.getSelection()?.removeAllRanges();
    openEditor(id);
  };

  const selectingText = () => {
    const sel = window.getSelection();
    return Boolean(sel && !sel.isCollapsed && sel.toString().trim());
  };

  const renderWords = (
    seg: SegmentItem,
    segIdx: number,
    pos: ActiveKaraokePosition,
    isActiveSeg: boolean,
    isCurrentMatch: boolean
  ) => {
    const palette = getSpeakerPalette(seg.speaker);
    const markFor = (text: string) => (matchesQuery(text, q) ? (isCurrentMatch ? searchMark_CURRENT : searchMark) : "");
    if (!seg.words || seg.words.length === 0) {
      return (
        <span
          {...selAttrs(seg, "original")}
          ref={isActiveSeg ? activeWordRef : undefined}
          onClick={(e) => {
            if (selectingText()) return;
            seekOnClick(e, seg.start);
          }}
          className={`${isActiveSeg ? palette.activeWordClass : markFor(seg.text)} ${playbackUrl ? "cursor-pointer" : ""}`}
        >
          {seg.text.trim()}
        </span>
      );
    }
    return <span {...selAttrs(seg, "original")}>{seg.words.map((w, wIdx) => {
      let cls = "";
      if (isActiveSeg) {
        const state = getWordKaraokeState(segIdx, wIdx, pos, w, currentTime);
        if (state === "active") cls = palette.activeWordClass;
        else if (state === "spoken") cls = palette.spokenWordClass;
        else cls = UPCOMING_WORD;
      }
      const mark = markFor(w.word);
      if (mark && (!cls || cls === UPCOMING_WORD || cls === palette.spokenWordClass)) cls = mark;
      const isActiveWord = isActiveSeg && pos.wordIndex === wIdx;
      return (
        <React.Fragment key={`${seg.id}-w-${wIdx}`}>
          {wIdx > 0 ? " " : ""}
          <span
            ref={isActiveWord ? activeWordRef : undefined}
            onClick={(e) => {
              if (!playbackUrl || selectingText()) return;
              e.stopPropagation();
              seekOnClick(e, w.start);
            }}
            className={`transition-colors ${cls} ${
              !playbackUrl
                ? ""
                : isActiveWord
                  ? "cursor-pointer" // the playing word keeps its own colors: a hover tint over them is unreadable
                  : "cursor-pointer hover:text-brand-700 dark:hover:text-brand-300"
            }`}
          >
            {w.word.trim()}
          </span>
        </React.Fragment>
      );
    })}</span>;
  };

  // Untimed translated text: paint words by proportional interpolation within the active segment
  const renderTranslatedWords = (seg: SegmentItem, isActiveSeg: boolean, isCurrentMatch: boolean, attachRef = false) => {
    const palette = getSpeakerPalette(seg.speaker);
    const words = splitWords(seg.translated_text || "");
    const est = isActiveSeg ? estimateInterpolatedWordIndex(words, seg.start, seg.end, currentTime) : -1;
    return <span {...selAttrs(seg, "translation")}>{words.map((w, wIdx) => {
      let cls = "";
      if (isActiveSeg) {
        if (wIdx === est) cls = palette.activeWordClass;
        else if (wIdx < est) cls = palette.spokenWordClass;
        else cls = UPCOMING_WORD;
      }
      if (matchesQuery(w, q) && wIdx !== est) cls = isCurrentMatch ? searchMark_CURRENT : searchMark;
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
    })}</span>;
  };

  // Segment wrapper for the document view: exact range on hover, wavy underline when suspect
  const segmentSpan = (
    seg: SegmentItem,
    segIdx: number,
    content: React.ReactNode,
    withAnchor: boolean,
    layer: "original" | "translation" = "original"
  ) => {
    const checkTranslation = layer === "translation" && seg.flags.includes("translation_check");
    const suspect = seg.flags.includes("possible_hallucination") || checkTranslation;
    const range = `${formatClock(seg.start)} a ${formatClock(seg.end)}`;
    const why = checkTranslation ? TRANSLATION_CHECK_HINT.toLowerCase() : "podría no coincidir con el audio: revisalo";
    const isCurrentMatch = segIdx === currentMatchSeg;
    return (
      <span
        data-seg={withAnchor ? segIdx : undefined}
        data-seg-id={seg.id}
        onDoubleClick={(e) => {
          e.preventDefault();
          openFromDoubleClick(seg.id);
        }}
        title={`${suspect ? `${range} · ${why}` : range} · doble clic para corregir`}
        className={`rounded-sm [box-decoration-break:clone] ${suspect ? SUSPECT_MARK : ""} ${
          isCurrentMatch
            ? "bg-amber-100 dark:bg-amber-400/15"
            : "sm:hover:bg-ink-200/60 dark:sm:hover:bg-ink-800/70"
        }`}
      >
        {content}
        {suspect && <span className="sr-only">{checkTranslation ? ` (${TRANSLATION_CHECK_HINT})` : " (para revisar)"}</span>}
        {withAnchor && seg.original && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setEditedInfoId(seg.id);
            }}
            aria-label={`Corregido a mano, ${formatClock(seg.start)}: ver el original`}
            title="Corregido a mano · ver el original"
            className={`mx-0.5 -my-1 inline-flex h-6 w-6 items-center justify-center rounded align-middle text-brand-700 hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-brand-500/15 ${focusRing}`}
          >
            <IconPencil className="h-3.5 w-3.5" />
          </button>
        )}
      </span>
    );
  };

  // One paragraph of the document view (a run of fragments by the same voice)
  const buildParagraph = (grp: (typeof paragraphs)[number], gIdx: number) => {
    if (!result) return null;
    const palette = getSpeakerPalette(grp.speaker);
    const label = grp.speaker ? resolveSpeakerDisplayName(grp.speaker, result) : null;
    const firstStart = grp.items[0].seg.start;
    const showsOriginal = effLang !== "translation";
    type Item = (typeof grp.items)[number];
    const originalTextFor = (items: Item[]) => (
      <p className="text-base leading-7 text-ink-800 dark:text-ink-200">
        {items.map(({ seg, segIdx }, itemIdx) => (
          <React.Fragment key={seg.id}>
            {itemIdx > 0 ? " " : ""}
            {segmentSpan(
              seg,
              segIdx,
              renderWords(seg, segIdx, activePos, activePos.segmentIndex === segIdx, segIdx === currentMatchSeg),
              true
            )}
          </React.Fragment>
        ))}
      </p>
    );
    const translatedTextFor = (items: Item[]) => (
      <p
        lang={result.translated_to || undefined}
        className={`text-base leading-7 text-ink-700 dark:text-ink-300 ${
          effLang === "both"
            ? wideBoth
              ? "border-l border-ink-200 pl-5 dark:border-ink-800"
              : "border-t border-ink-200 pt-2 dark:border-ink-800"
            : ""
        }`}
      >
        {items.map(({ seg, segIdx }, itemIdx) =>
          seg.translated_text ? (
            <React.Fragment key={seg.id}>
              {itemIdx > 0 ? " " : ""}
              <span
                onClick={(e) => {
                  if (!selectingText()) seekOnClick(e, seg.start);
                }}
                className={playbackUrl ? "cursor-pointer" : ""}
              >
                {segmentSpan(
                  seg,
                  segIdx,
                  renderTranslatedWords(
                    seg,
                    activePos.segmentIndex === segIdx,
                    segIdx === currentMatchSeg,
                    effLang === "translation"
                  ),
                  !showsOriginal,
                  "translation"
                )}
              </span>
            </React.Fragment>
          ) : seg.flags.includes("translation_pending") ? (
            <React.Fragment key={seg.id}>
              {itemIdx > 0 ? " " : ""}
              <button
                type="button"
                onClick={() => openEditor(seg.id)}
                className={`rounded-sm text-sm italic text-amber-800 underline decoration-amber-400 decoration-dotted underline-offset-4 hover:decoration-amber-700 dark:text-amber-300 ${focusRing}`}
              >
                [falta traducir esta parte]
              </button>
            </React.Fragment>
          ) : null
        )}
      </p>
    );
    const textBlock = (items: Item[]) =>
      effLang === "both" ? (
        <div className={wideBoth ? "grid grid-cols-2 gap-5" : "grid grid-cols-1 gap-2"}>
          {originalTextFor(items)}
          {translatedTextFor(items)}
        </div>
      ) : effLang === "translation" ? (
        translatedTextFor(items)
      ) : (
        originalTextFor(items)
      );
    const editAt = editingSegId === null ? -1 : grp.items.findIndex((it) => it.seg.id === editingSegId);
    return (
      <section
        key={`p-${gIdx}`}
        aria-label={label ? `${label}, ${formatClock(firstStart)}` : formatClock(firstStart)}
        className={`grid grid-cols-1 gap-1.5 sm:gap-5 ${
          wideBoth ? "sm:grid-cols-[150px_1fr_1fr]" : "sm:grid-cols-[150px_1fr]"
        }`}
      >
        <div className="flex flex-wrap items-start gap-2 pt-1 sm:flex-col sm:flex-nowrap sm:gap-0.5">
          {label && grp.speaker ? (
            <button
              type="button"
              onClick={() => requestRename(grp.speaker as string)}
              tabIndex={-1}
              title="Cambiar el nombre"
              aria-label={`${label}: cambiar el nombre`}
              className={`flex min-h-6 min-w-0 items-center gap-1.5 rounded-sm text-left text-sm font-semibold hover:underline ${palette.textClass} ${focusRing}`}
            >
              <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${palette.dotClass}`} />
              <span className="truncate">{label}</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => seekTo(firstStart, true)}
            disabled={!playbackUrl}
            aria-label={`Reproducir desde ${formatClock(firstStart)}`}
            className={`inline-flex min-h-6 items-center rounded-sm font-mono text-xs text-ink-600 enabled:hover:text-brand-700 dark:text-ink-400 dark:enabled:hover:text-brand-300 sm:pl-4 ${focusRing}`}
          >
            {formatClock(firstStart)}
          </button>
          {frameCache && (paragraphFrames[gIdx]?.length ?? 0) > 0 && (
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
                  className={`rounded-md border border-dashed border-ink-400 py-1 text-xs font-medium text-ink-700 transition hover:border-brand-500 hover:text-brand-700 dark:border-ink-600 dark:text-ink-300 dark:hover:text-brand-300 ${focusRing}`}
                >
                  {paragraphFrames[gIdx].length - 3} capturas más
                </button>
              )}
            </div>
          )}
        </div>
        <div className={wideBoth ? "col-span-2 min-w-0" : "min-w-0"}>
          {editAt < 0 ? (
            textBlock(grp.items)
          ) : (
            <>
              {editAt > 0 && textBlock(grp.items.slice(0, editAt))}
              {renderEditor(grp.items[editAt].seg, true)}
              {editAt < grp.items.length - 1 && textBlock(grp.items.slice(editAt + 1))}
            </>
          )}
        </div>
      </section>
    );
  };

  // ---------- Early states ----------

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div role="alert" className="max-w-md rounded-xl border border-rose-300 bg-rose-50 p-5 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200">
          <p>{error.message}</p>
          {error.detail && (
            <details className="mt-2 text-xs">
              <summary className={`cursor-pointer rounded-sm ${focusRing}`}>Detalle técnico</summary>
              <p className="mt-1 break-all font-mono">{error.detail}</p>
            </details>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => setLoadAttempt((n) => n + 1)} className={btnSecondarySm}>
              Reintentar
            </button>
            <button type="button" onClick={onBackToJobs} className={btnSecondarySm}>
              Volver a Transcripciones
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div role="status" className="flex h-full items-center justify-center text-sm text-ink-600 dark:text-ink-400">
        Abriendo la transcripción…
      </div>
    );
  }

  const isActiveJob = ACTIVE.has(detail.status);
  const speakerCount = result?.speakers.length || 0;
  const kind = resolveMediaKind(detail.media_type, detail.original_filename);
  const durationLabel = detail.duration_seconds !== null ? formatClock(detail.duration_seconds) : null;
  const detectedName = languageName(detail.detected_language);
  const metaParts = [
    kind === "video" ? "Video" : "Audio",
    durationLabel,
    detectedName && result?.translated_to
      ? `${detectedName} → ${translatedLangName}`
      : detectedName || null,
    speakerCount > 0 ? `${speakerCount} ${speakerCount === 1 ? "voz" : "voces"}` : null,
  ].filter(Boolean);

  const onLangKey = (e: React.KeyboardEvent, i: number) => {
    let next = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (i + 1) % langOptions.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (i - 1 + langOptions.length) % langOptions.length;
    if (next < 0) return;
    e.preventDefault();
    setLangMode(langOptions[next]);
    (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };

  const viewControls = result ? (
    <>
      {langOptions.length > 0 && (
        <div role="radiogroup" aria-label="Idioma del texto" className="flex items-center gap-1 rounded-lg bg-ink-100 p-1 dark:bg-ink-800">
          {langOptions.map((key, i) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={effLang === key}
              tabIndex={effLang === key ? 0 : -1}
              onClick={() => setLangMode(key)}
              onKeyDown={(e) => onLangKey(e, i)}
              className={`min-h-8 rounded-md px-3 py-1 text-sm font-medium transition-colors ${focusRing} ${
                effLang === key
                  ? "bg-white text-ink-900 shadow-sm dark:bg-ink-950 dark:text-white"
                  : "text-ink-700 hover:text-ink-900 dark:text-ink-300 dark:hover:text-white"
              }`}
            >
              {langLabel[key]}
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={segmentMode}
        onClick={() => setSegmentMode((v) => !v)}
        title={segmentMode ? "Volver a la lectura por párrafos" : "Un fragmento por fila, con inicio y fin exactos"}
        className={`group flex min-h-8 items-center gap-2 rounded-md px-1.5 py-1 text-sm font-medium text-ink-700 transition-colors hover:text-ink-900 dark:text-ink-300 dark:hover:text-white ${focusRing}`}
      >
        <span>Ver por fragmentos</span>
        <span
          aria-hidden="true"
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-200 ${
            segmentMode ? "bg-brand-600" : "bg-ink-500"
          }`}
        >
          <span
            className={`absolute left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 ${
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

  const speakerActions: SpeakerActions = {
    merge: async (from, into) => {
      const fromName = resolveSpeakerDisplayName(from, resultRef.current);
      const intoName = resolveSpeakerDisplayName(into, resultRef.current);
      const res = await client.mergeSpeakers(jobId, from, into, resultRef.current?.revision);
      applyTranscriptChange(res);
      undoRef.current.push({ kind: "merge", from, into });
      redoRef.current = [];
      showNotice(`${fromName} ahora es ${intoName}`, "Deshacer", () => void undo());
    },
    undoMerge: async (from) => {
      const res = await client.undoSpeakerMerge(jobId, from, resultRef.current?.revision);
      applyTranscriptChange(res);
      // A later Ctrl+Z must not try to undo a join that is already gone
      undoRef.current = undoRef.current.filter((e) => !(e.kind === "merge" && e.from === from));
      showNotice(`${resolveSpeakerDisplayName(from, res.result)} volvió a separarse`);
    },
    create: async () => {
      const res = await client.createSpeaker(jobId, null, resultRef.current?.revision);
      applyTranscriptChange(res);
      return res.speaker_id ?? "";
    },
    remove: async (id) => {
      const res = await client.deleteSpeaker(jobId, id, resultRef.current?.revision);
      applyTranscriptChange(res);
    },
  };

  /** "Corregir" on selected words: only those words change, the rest keep their timings. */
  const correctSelection = async (sel: ResolvedSelection, typed: string) => {
    const seg = segById(sel.segId);
    if (!seg) return;
    const next = replaceTokens(segmentTokens(seg, sel.layer), sel.range, typed);
    if (!next.trim()) throw new Error("El fragmento no puede quedar vacío.");
    await commitChange(seg.id, sel.layer === "original" ? { text: next } : { translated_text: next });
    keepReviewCursor(seg.id);
    showNotice(
      sel.layer === "original" && seg.translated_text
        ? "Corrección guardada. La traducción no cambia sola: revisala en Ambos"
        : "Corrección guardada",
      "Deshacer",
      () => void undo()
    );
  };

  /** "Corregir" across fragments: each one keeps its voice and timings; one Ctrl+Z undoes them all. */
  const correctMany = async (edits: Array<{ part: SelectionPart; text: string }>) => {
    const planned = edits.map(({ part, text }) => {
      const seg = segById(part.segId);
      if (!seg) throw new Error("Uno de los fragmentos ya no existe. Recargá la transcripción.");
      const next = replaceTokens(segmentTokens(seg, part.layer), part.range, text);
      if (!next.trim()) throw new Error("Un fragmento no puede quedar vacío.");
      return { seg, changes: part.layer === "original" ? { text: next } : { translated_text: next } };
    });
    const done: Array<{ id: number; before: SegmentItem; after: SegmentItem }> = [];
    let failure: unknown = null;
    for (const { seg, changes } of planned) {
      try {
        const after = await commitChange(seg.id, changes, false);
        done.push({ id: seg.id, before: seg, after });
        keepReviewCursor(seg.id);
      } catch (err) {
        failure = err;
        break;
      }
    }
    if (done.length > 0) {
      undoRef.current.push({ kind: "batch", items: done });
      if (undoRef.current.length > 50) undoRef.current.shift();
      redoRef.current = [];
    }
    if (failure) {
      // Nothing saved: the panel keeps the drafts. Partly saved: the drafts no longer match, so report and close
      if (done.length === 0) throw failure;
      showNotice(
        `Se guardaron ${done.length} de ${planned.length} fragmentos. ${describeError(failure, "El resto no se pudo guardar.").message}`,
        "Deshacer",
        () => void undo()
      );
      return;
    }
    const staleTranslation = planned.some(({ seg, changes }) => "text" in changes && seg.translated_text);
    showNotice(
      `${done.length === 1 ? "Corrección guardada" : `${done.length} fragmentos corregidos`}${
        staleTranslation ? ". La traducción no cambia sola: revisala en Ambos" : ""
      }`,
      "Deshacer",
      () => void undo()
    );
  };

  /** "Lo dice…": the selected words go to another voice; the fragment is cut around them. */
  const assignSelection = async (sel: ResolvedSelection, speaker: string) => {
    const seg = segById(sel.segId);
    if (!seg) return;
    const name = resolveSpeakerDisplayName(speaker, resultRef.current);
    const total = segmentTokens(seg, "original").length;
    if (sel.range.from === 0 && sel.range.to === total - 1) {
      await commitChange(seg.id, { speaker });
      showNotice(`Ahora lo dice ${name}`, "Deshacer", () => void undo());
      return;
    }
    const res = await client.splitSegment(jobId, seg.id, sel.range.from, sel.range.to, speaker, resultRef.current?.revision);
    applyTranscriptChange(res);
    undoRef.current.push({ kind: "split", before: seg, from: sel.range.from, to: sel.range.to, speaker });
    if (undoRef.current.length > 50) undoRef.current.shift();
    redoRef.current = [];
    showNotice(`Fragmento partido: esa parte ahora la dice ${name}`, "Deshacer", () => void undo());
  };

  /** "Nueva voz…" from a speaker picker: create it with its name in one step. */
  const createNamedSpeaker = async (name: string): Promise<string> => {
    const res = await client.createSpeaker(jobId, name.trim() || null, resultRef.current?.revision);
    applyTranscriptChange(res);
    return res.speaker_id ?? "";
  };

  const speakerChoices: SpeakerChoice[] = result
    ? result.speakers.map((sp) => ({
        id: sp.id,
        label: resolveSpeakerDisplayName(sp.id, result),
        dotClass: getSpeakerPalette(sp.id).dotClass,
      }))
    : [];

  function renderEditor(seg: SegmentItem, sideBySide: boolean) {
    return (
      <SegmentEditor
        key={`edit-${seg.id}`}
        segment={seg}
        showOriginal={effLang !== "translation"}
        showTranslation={effLang !== "original"}
        originalLabel={`Texto en ${originalLangName.toLowerCase()}`}
        translationLabel={`Traducción al ${translatedLangName.toLowerCase()}`}
        translationLang={result?.translated_to || undefined}
        speakers={speakerChoices}
        onCreateSpeaker={result && result.speakers.length > 0 ? createNamedSpeaker : undefined}
        onSplitSelection={async (range, speaker) => {
          await assignSelection({ segId: seg.id, layer: "original", range, rect: new DOMRect() }, speaker);
          closeEditor();
        }}
        canListen={playbackUrl !== null}
        onListen={() => controlsRef.current?.playRange(seg.start, seg.end)}
        onSave={(changes) => saveEdit(seg.id, changes)}
        onDiscard={() => discardSegment(seg.id)}
        onCancel={closeEditor}
        sideBySide={sideBySide}
      />
    );
  }

  const editedInfo = editedInfoId !== null ? allSegments.find((sg) => sg.id === editedInfoId) ?? null : null;

  const topBtn = (on: boolean) =>
    `inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm font-medium transition-colors ${focusRing} ${
      on ? toggleOn : toggleOff
    }`;

  const elapsed = elapsedInfo(detail, now);
  const remaining =
    elapsed && detail.status === "running"
      ? detail.eta_seconds ?? estimateRemainingSeconds(detail.progress_pct, elapsed.seconds)
      : null;
  const failure = detail.error ? describeCodedMessage(detail.error.code, detail.error.message, "La transcripción falló.") : null;
  const drawerOverlay = !isLarge;
  // The view toolbar uses the same column as the text below it, so its controls sit over what they change
  const column = panelOpen
    ? { outer: "", inner: "max-w-4xl px-6" }
    : tab === "segments"
    ? { outer: "px-3 sm:px-6", inner: "max-w-4xl" }
    : { outer: "", inner: `px-4 sm:px-6 ${wideBoth ? "max-w-6xl" : "max-w-4xl"}` };

  return (
    <div className="flex h-full min-w-0 flex-col">
      {/* Top bar */}
      <header className="shrink-0 border-b border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 px-2 py-2 sm:px-4">
          <button
            type="button"
            onClick={onBackToJobs}
            title="Volver a Transcripciones"
            aria-label="Volver a Transcripciones"
            className={btnGhostIcon}
          >
            <IconChevronLeft />
          </button>
          <FavoriteButton isFavorite={detail.is_favorite} onToggle={() => void toggleFavorite()} />
          <div className="min-w-[11rem] flex-1 basis-0">
            <h1 title={detail.original_filename} className="truncate text-base font-semibold text-ink-900 dark:text-white">
              {detail.original_filename}
            </h1>
            <p className="truncate text-xs text-ink-600 dark:text-ink-400">{metaParts.join(" · ")}</p>
          </div>

          {result && (
            <div role="search" className="order-last flex w-full items-center gap-1 md:order-none md:w-auto">
              <div className="relative flex-1 md:w-52 md:flex-none xl:w-64">
                <label htmlFor="editor-search" className="sr-only">
                  Buscar en la transcripción
                </label>
                <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500 dark:text-ink-400" />
                <input
                  id="editor-search"
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      stepMatch(e.shiftKey ? -1 : 1);
                    } else if (e.key === "Escape") {
                      if (query) {
                        e.preventDefault();
                        setQuery("");
                      } else {
                        searchRef.current?.blur();
                      }
                    }
                  }}
                  placeholder="Buscar en el texto"
                  aria-describedby="editor-search-count"
                  aria-keyshortcuts="/ Control+F"
                  className={`${inputBase} py-1.5 pl-8 ${q ? "pr-20" : "pr-3"}`}
                />
                {q && (
                  <span
                    id="editor-search-count"
                    aria-live="polite"
                    className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs tabular-nums text-ink-600 dark:text-ink-400"
                  >
                    {matchCount === 0 ? "Sin resultados" : `${Math.min(matchCursor, matchCount - 1) + 1} de ${matchCount}`}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => stepMatch(-1)}
                disabled={matchCount === 0}
                aria-label="Coincidencia anterior"
                title="Anterior (Mayús+Enter)"
                className={`${btnGhostIcon} disabled:opacity-40`}
              >
                <IconArrowUp />
              </button>
              <button
                type="button"
                onClick={() => stepMatch(1)}
                disabled={matchCount === 0}
                aria-label="Coincidencia siguiente"
                title="Siguiente (Enter)"
                className={`${btnGhostIcon} disabled:opacity-40`}
              >
                <IconArrowDown />
              </button>
            </div>
          )}

          <div className="ml-auto flex items-center gap-1.5">
            {result && summaryProvider && (
              <button
                type="button"
                onClick={() => setSidePanel((v) => (v === "summary" ? null : "summary"))}
                aria-pressed={sidePanel === "summary"}
                aria-label="Resumen"
                title="Resumen, puntos principales y tareas"
                className={topBtn(sidePanel === "summary")}
              >
                <IconSparkles className="h-4 w-4" />
                <span className="hidden xl:inline">Resumen</span>
              </button>
            )}
            {result && detail.status === "completed" && (capabilities?.translation_pairs?.length ?? 0) > 0 && (
              <button
                type="button"
                onClick={() => setTranslateOpen(true)}
                aria-haspopup="dialog"
                aria-label={hasTranslation ? "Traducir a otro idioma" : "Traducir"}
                title={
                  hasTranslation
                    ? "Traducir a otro idioma; reemplaza la traducción actual"
                    : "Traducir el texto, sin volver a subir el audio"
                }
                className={topBtn(false)}
              >
                <IconLanguage className="h-4 w-4" />
                <span className="hidden xl:inline">Traducir</span>
              </button>
            )}
            {/* The free alternative, chosen by repeated words, for when nobody can write summaries */}
            {result && !summaryProvider && (
              <button
                type="button"
                onClick={() => setSidePanel((v) => (v === "ideas" ? null : "ideas"))}
                aria-pressed={sidePanel === "ideas"}
                aria-label="Fragmentos destacados"
                title="Los fragmentos que mejor resumen la grabación"
                className={topBtn(sidePanel === "ideas")}
              >
                <IconBulb className="h-4 w-4" />
                <span className="hidden xl:inline">Destacados</span>
              </button>
            )}
            {result && (
              <button
                type="button"
                onClick={() => setDrawerOpen((v) => !v)}
                aria-pressed={drawerOpen}
                aria-label={`Hablantes (${speakerCount})`}
                className={topBtn(drawerOpen)}
              >
                <IconUsers className="h-4 w-4" />
                <span className="hidden xl:inline">Hablantes</span>
                <span aria-hidden="true" className="rounded-full bg-ink-200 px-1.5 text-xs text-ink-800 dark:bg-ink-700 dark:text-ink-100">
                  {speakerCount}
                </span>
              </button>
            )}
            {(detail.metrics || result) && (
              <button
                type="button"
                onClick={() => onOpenMetrics(detail.id)}
                aria-label="Métricas"
                title="Tiempos y detalles del procesamiento"
                className={topBtn(false)}
              >
                <IconChart className="h-4 w-4" />
                <span className="hidden xl:inline">Métricas</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Atajos de teclado"
              aria-keyshortcuts="?"
              title="Atajos de teclado (?)"
              className={`${topBtn(false)} hidden sm:inline-flex`}
            >
              <IconKeyboard className="h-4 w-4" />
            </button>
            {result && (
              <ExportMenu
                client={client}
                jobId={detail.id}
                result={visibleResult ?? result}
                defaultVariant={effLang === "translation" ? "translated" : "original"}
                viewingBoth={effLang === "both"}
                summary={exportSummary}
                hasSummary={Boolean(summary.state.summary ?? detail.summary_brief)}
                onReview={() => stepReview(1)}
              />
            )}
          </div>
        </div>

      </header>

      {/* Body */}
      <div className="relative flex min-h-0 flex-1">
        {result && drawerOpen && drawerOverlay && (
          <div aria-hidden="true" className="fixed inset-0 z-30 bg-ink-900/40" onClick={() => setDrawerOpen(false)} />
        )}
        {result && drawerOpen && (
          <SpeakerDrawer
            client={client}
            jobId={detail.id}
            result={result}
            onSpeakersUpdated={(upd) => setResult((prev) => (prev ? { ...prev, ...upd } : prev))}
            onRenamed={(speaker, before, after) => {
              undoRef.current.push({ kind: "rename", speaker, before, after });
              if (undoRef.current.length > 50) undoRef.current.shift();
              redoRef.current = [];
              showNotice(
                after ? `Ahora se llama «${after}»` : "Nombre borrado",
                "Deshacer",
                () => void actionsRef.current.undo()
              );
            }}
            actions={speakerActions}
            focusedSpeakerId={focusedSpeakerId}
            focusNonce={focusNonce}
            onClose={() => setDrawerOpen(false)}
            overlay={drawerOverlay}
          />
        )}

        <section
          ref={sectionRef}
          tabIndex={-1}
          aria-label="Transcripción"
          className="relative flex min-w-0 flex-1 flex-col bg-ink-50 outline-none dark:bg-ink-950"
        >
          {result && (
            <SelectionActions
              scopeRef={sectionRef}
              enabled={editingSegId === null}
              segById={segById}
              speakers={speakerChoices}
              originalLangName={originalLangName}
              onCorrect={correctSelection}
              onCorrectMany={correctMany}
              onAssign={assignSelection}
              onCreateSpeaker={createNamedSpeaker}
            />
          )}
          <div aria-live="polite" className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-4">
            {notice && (
              <div
                key={notice.nonce}
                className="pointer-events-auto flex items-center gap-3 rounded-full bg-ink-900 px-4 py-2 text-sm text-white shadow-lg dark:bg-ink-100 dark:text-ink-900"
              >
                <span>{notice.message}</span>
                {notice.action && notice.actionLabel && (
                  <button
                    type="button"
                    onClick={() => {
                      const act = notice.action;
                      setNotice(null);
                      act?.();
                    }}
                    className={`rounded-sm font-semibold text-brand-300 underline-offset-2 hover:underline dark:text-brand-700 ${focusRing}`}
                  >
                    {notice.actionLabel}
                  </button>
                )}
              </div>
            )}
          </div>
          {/* View toolbar: in the transcript pane, lined up with the text column it controls */}
          {result && (
            <div
              className={`shrink-0 overflow-hidden border-b border-ink-200 bg-white [scrollbar-gutter:stable] dark:border-ink-800 dark:bg-ink-900 ${column.outer}`}
            >
              <div className={`mx-auto flex min-h-11 items-center gap-x-4 gap-y-2 overflow-x-auto py-1.5 [&>*]:shrink-0 sm:flex-wrap sm:overflow-visible ${column.inner}`}>
                {panelOpen ? (
                  <button type="button" onClick={() => setSidePanel(null)} className={btnSecondarySm}>
                    <IconChevronLeft className="h-3.5 w-3.5" />
                    Volver al texto
                  </button>
                ) : (
                  <>
                {viewControls}
                {reviewIndices.length > 0 && (
                  <div className="flex items-center gap-1" role="group" aria-label="Fragmentos para revisar">
                    <span className="flex items-center gap-1.5 text-sm text-amber-900 dark:text-amber-200" title="Podrían no coincidir con el audio o tener la traducción incompleta; aparecen con subrayado ondulado">
                      <IconFlag className="h-4 w-4 text-amber-700 dark:text-amber-400" />
                      {reviewCursor >= 0
                        ? `Revisando ${reviewCursor + 1} de ${reviewIndices.length}`
                        : `${reviewIndices.length} para revisar`}
                    </span>
                    <button
                      type="button"
                      onClick={() => stepReview(-1)}
                      aria-label="Fragmento para revisar anterior"
                      aria-keyshortcuts="Shift+N"
                      title="Anterior (Mayús+N)"
                      className={btnGhostIcon}
                    >
                      <IconArrowUp />
                    </button>
                    <button
                      type="button"
                      onClick={() => stepReview(1)}
                      aria-label="Fragmento para revisar siguiente"
                      aria-keyshortcuts="N"
                      title="Siguiente (N)"
                      className={btnGhostIcon}
                    >
                      <IconArrowDown />
                    </button>
                    {reviewCursor >= 0 && reviewIndices[reviewCursor] !== undefined && (
                      <>
                        <button
                          type="button"
                          onClick={() => void markReviewed()}
                          title="El texto coincide con el audio: sacarlo de la lista"
                          className={btnSecondarySm}
                        >
                          <IconCheck className="h-3.5 w-3.5" />
                          Está bien
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditor(segments[reviewIndices[reviewCursor]].id)}
                          aria-keyshortcuts="E"
                          className={btnSecondarySm}
                        >
                          <IconPencil className="h-3.5 w-3.5" />
                          Corregir
                        </button>
                      </>
                    )}
                  </div>
                )}
                {discardedSegments.length > 0 && (
                  <button type="button" onClick={() => setDiscardedOpen(true)} className={btnSecondarySm}>
                    <IconTrash className="h-3.5 w-3.5" />
                    {discardedSegments.length === 1 ? "1 fragmento quitado" : `${discardedSegments.length} fragmentos quitados`}
                  </button>
                )}
                {resumeAt !== null && playbackUrl && (
                  <div className="ml-auto flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        seekTo(resumeAt, true);
                        setResumeAt(null);
                      }}
                      className={btnSecondarySm}
                    >
                      Seguir desde {formatClock(resumeAt)}
                    </button>
                    <button
                      type="button"
                      onClick={() => setResumeAt(null)}
                      aria-label="Descartar y empezar desde el principio"
                      title="Empezar desde el principio"
                      className={btnGhostIcon}
                    >
                      <IconX className="h-4 w-4" />
                    </button>
                  </div>
                )}
                  </>
                )}
              </div>
            </div>
          )}

          {/* Banners */}
          {(failure || detail.warnings.length > 0 || (detail.status === "completed" && !detail.has_playback)) && (
            <div className="space-y-1.5 px-4 pt-4 sm:px-6">
              {failure && (
                <div role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200">
                  <p>{failure.message}</p>
                  {failure.detail && (
                    <details className="mt-1 text-xs">
                      <summary className={`cursor-pointer rounded-sm ${focusRing}`}>Detalle técnico</summary>
                      <p className="mt-1 break-all font-mono">{failure.detail}</p>
                    </details>
                  )}
                </div>
              )}
              {detail.warnings.map((w, i) => {
                const friendly = describeCodedMessage(w.code, w.message, w.message);
                return (
                  <div
                    key={`${w.code}-${i}`}
                    title={friendly.detail ?? undefined}
                    className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm text-amber-950 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-100"
                  >
                    {friendly.message}
                  </div>
                );
              })}
              {detail.status === "completed" && !detail.has_playback && (
                <div className="rounded-lg border border-ink-200 bg-white px-3 py-1.5 text-sm text-ink-700 dark:border-ink-800 dark:bg-ink-900 dark:text-ink-300">
                  Esta transcripción es anterior a la reproducción integrada: el texto está completo, pero sin audio ni
                  línea de tiempo. Las nuevas guardan el audio automáticamente.
                </div>
              )}
            </div>
          )}

          {/* Live progress */}
          {isActiveJob && (
            <div className="flex flex-1 items-center justify-center p-6 sm:p-8">
              <div className="w-full max-w-md rounded-2xl border border-ink-200 bg-white p-6 shadow-sm dark:border-ink-800 dark:bg-ink-900">
                <div className="flex items-start justify-between gap-4">
                  <h2 className="text-base font-semibold text-ink-900 dark:text-white">
                    {detail.translating_to && !detail.is_paused && detail.status !== "cancelling"
                      ? `Traduciendo al ${languageName(detail.translating_to).toLowerCase()}`
                      : detail.status === "running" && !detail.is_paused
                      ? "Transcribiendo"
                      : jobStatusLabel(detail)}
                  </h2>
                  {elapsed && (
                    <div className="text-right">
                      <p className="font-mono text-lg font-semibold leading-none tabular-nums text-ink-900 dark:text-white">
                        {formatElapsed(elapsed.seconds)}
                      </p>
                      <p className="mt-1 text-xs text-ink-600 dark:text-ink-400">
                        {detail.status === "queued" ? "esperando" : "transcurrido"}
                      </p>
                    </div>
                  )}
                </div>
                <div className="mt-3 flex justify-between gap-3 text-sm text-ink-700 dark:text-ink-300">
                  <span className="flex items-center gap-2">
                    {detail.status === "running" && <Wave animated className="h-4 w-12" />}
                    {isHeld(detail)
                      ? "Reanudala desde la lista para que se procese."
                      : detail.status === "queued"
                      ? queueLabel(detail.queue_position)
                      : stageLabel(detail.stage)}
                  </span>
                  <span className="tabular-nums">{detail.progress_pct} %</span>
                </div>
                <div
                  role="progressbar"
                  aria-label="Progreso de la transcripción"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={detail.progress_pct}
                  aria-valuetext={`${detail.progress_pct} %, ${stageLabel(detail.stage).toLowerCase()}`}
                  className="mt-2 h-2 w-full overflow-hidden rounded-full bg-ink-200 dark:bg-ink-800"
                >
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-brand-500 to-brand-700 dark:from-brand-500 dark:to-brand-300 transition-[width]"
                    style={{ width: `${detail.progress_pct}%` }}
                  />
                </div>
                <p className="mt-3 text-sm text-ink-600 dark:text-ink-400">
                  {remaining !== null ? `Quedan ${formatRemaining(remaining)} (estimado). ` : ""}
                  {detail.translating_to
                    ? "Podés cerrar esta pantalla: la traducción aparece sola al terminar. Si la cancelás desde la lista, la transcripción queda como estaba."
                    : "Podés cerrar esta pantalla: el texto, el audio y la línea de tiempo aparecen solos al terminar."}
                </p>
              </div>
            </div>
          )}

          {!isActiveJob && !result && detail.status !== "completed" && (
            <div className="flex flex-1 items-center justify-center p-8 text-sm text-ink-700 dark:text-ink-300">
              {detail.status === "cancelled"
                ? "Esta transcripción se canceló antes de terminar. Podés reintentarla desde la lista."
                : "Esta transcripción no tiene texto. Podés reintentarla desde la lista."}
            </div>
          )}

          {!isActiveJob && !result && detail.status === "completed" && (
            <div role="status" className="flex flex-1 items-center justify-center text-sm text-ink-600 dark:text-ink-400">
              Cargando el texto…
            </div>
          )}

          {result && sidePanel === "summary" && summaryProvider && (
            <SummaryPanel
              state={summary.state}
              provider={summaryProvider}
              title={detail.original_filename}
              request={summary.request}
              onRequestChange={summary.setRequest}
              onGenerate={(force) => void summary.generate(force)}
              onReload={() => void summary.load()}
              onSeek={playbackUrl !== null ? (t) => seekTo(t, true) : undefined}
            />
          )}

          {result && sidePanel === "ideas" && (
            <KeyIdeasPanel
              result={visibleResult ?? result}
              canPlay={playbackUrl !== null}
              activeTime={currentTime}
              onSelect={(t) => seekTo(t, true)}
            />
          )}

          {/* Document view: paragraphs per speaker, original / translation / both side by side */}
          {result && !panelOpen && tab === "document" && (
            <div
              ref={docScrollRef}
              onPointerOver={(e) => {
                // Between fragments the pencil stays on the last one
                placePen((e.target as HTMLElement).closest<HTMLElement>("[data-seg-id]"));
              }}
              onPointerLeave={schedulePenHide}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) schedulePenHide();
              }}
              onFocus={(e) => {
                // Keyboard focus on a paragraph's time shows the pencil on its first fragment (E opens it)
                const t = e.target as HTMLElement;
                if (!t.matches(":focus-visible")) return;
                placePen(
                  t.closest<HTMLElement>("[data-seg-id]") ??
                    t.closest("article section")?.querySelector<HTMLElement>("[data-seg-id]") ??
                    null
                );
              }}
              className="relative min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
            >
              {playbackUrl && (
                <button
                  type="button"
                  onClick={() => controlsRef.current?.focusPlay()}
                  className={`sr-only left-4 top-2 z-20 focus:not-sr-only focus:absolute ${btnSecondarySm}`}
                >
                  Saltar al reproductor
                </button>
              )}
              <article className={`mx-auto space-y-5 px-4 pb-20 pt-6 sm:px-6 ${wideBoth ? "max-w-6xl" : "max-w-4xl"}`}>
                {wideBoth && paragraphs.length > 0 && (
                  <div className="grid grid-cols-[150px_1fr_1fr] gap-5 border-b border-ink-200 pb-2 text-sm font-medium text-ink-700 dark:border-ink-800 dark:text-ink-300">
                    <span />
                    <span>{originalLangName}</span>
                    <span className="pl-5">{translatedLangName}</span>
                  </div>
                )}
                {effLang === "translation" && !hasSegmentTranslation ? (
                  <p className="whitespace-pre-wrap text-base leading-7 text-ink-800 dark:text-ink-200">
                    {result.translated_full_text}
                  </p>
                ) : paragraphs.length === 0 ? (
                  <p className="whitespace-pre-wrap text-base leading-7 text-ink-800 dark:text-ink-200">
                    {effLang === "translation" ? result.translated_full_text : result.full_text}
                  </p>
                ) : null}
                {!(effLang === "translation" && !hasSegmentTranslation) &&
                  paragraphs.map((grp, gIdx) => {
                    const live = grp.items.some(
                      (it) => it.segIdx === activePos.segmentIndex || it.seg.id === editingSegId
                    );
                    if (!live) {
                      const cached = paragraphCache.get(gIdx);
                      if (cached !== undefined) return cached;
                    }
                    const node = buildParagraph(grp, gIdx);
                    if (!live) paragraphCache.set(gIdx, node);
                    return node;
                  })}
              </article>
              {pen && editingSegId === null && (
                <button
                  type="button"
                  onPointerEnter={cancelPenHide}
                  onClick={() => {
                    const id = pen.segId;
                    setPen(null);
                    openEditor(id);
                  }}
                  aria-label={`Corregir el fragmento de ${formatClock(segById(pen.segId)?.start ?? 0)}`}
                  title="Corregir este fragmento (también con doble clic)"
                  style={{ top: pen.top, left: pen.left }}
                  className={`absolute z-10 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md border border-ink-200 bg-white text-brand-700 shadow-sm hover:border-brand-300 hover:bg-brand-50 dark:border-ink-700 dark:bg-ink-800 dark:text-brand-300 dark:hover:bg-ink-700 ${focusRing}`}
                >
                  <IconPencil className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {/* Segments view: every fragment stays; search moves between matches instead of hiding the rest */}
          {result && !panelOpen && tab === "segments" && (
            <div ref={segScrollRef} className="relative min-h-0 flex-1 overflow-y-auto px-3 pb-20 pt-4 [scrollbar-gutter:stable] sm:px-6">
              <div className="mx-auto max-w-4xl" style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative" }}>
                {virtualizer.getVirtualItems().map((vRow) => {
                  const seg = segments[vRow.index];
                  const isCurrent = activePos.segmentIndex === vRow.index;
                  const isCurrentMatch = vRow.index === currentMatchSeg;
                  const palette = getSpeakerPalette(seg.speaker);
                  const checkTranslation = effLang !== "original" && seg.flags.includes("translation_check");
                  const suspect = seg.flags.includes("possible_hallucination") || checkTranslation;
                  const label = seg.speaker ? resolveSpeakerDisplayName(seg.speaker, result) : null;
                  if (editingSegId === seg.id) {
                    return (
                      <div
                        key={seg.id}
                        data-index={vRow.index}
                        ref={editorRowRef}
                        style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vRow.start}px)` }}
                        className="pb-2"
                      >
                        {renderEditor(seg, true)}
                      </div>
                    );
                  }
                  return (
                    <div
                      key={seg.id}
                      data-index={vRow.index}
                      ref={virtualizer.measureElement}
                      style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vRow.start}px)` }}
                      className="pb-2"
                    >
                      <div
                        ref={isCurrent ? activeSegCardRef : undefined}
                        onClick={(e) => seekOnClick(e, seg.start)}
                        onDoubleClick={() => openFromDoubleClick(seg.id)}
                        className={`group rounded-xl border bg-white px-4 py-2.5 text-sm transition-colors dark:bg-ink-900 ${
                          isCurrentMatch
                            ? "border-amber-500 ring-2 ring-amber-500/40"
                            : isCurrent
                            ? "border-brand-500 shadow-sm dark:border-brand-400"
                            : suspect
                            ? "border-amber-400 dark:border-amber-500/50"
                            : "border-ink-200 dark:border-ink-800"
                        } ${playbackUrl ? "cursor-pointer hover:border-brand-400 dark:hover:border-brand-500/50" : ""}`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs text-ink-600 dark:text-ink-400">
                          <span className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={!playbackUrl}
                              onClick={(e) => {
                                e.stopPropagation();
                                seekTo(seg.start, true);
                              }}
                              aria-label={`Reproducir desde ${formatClock(seg.start)}`}
                              className={`rounded-sm font-mono enabled:hover:text-brand-700 dark:enabled:hover:text-brand-300 ${focusRing}`}
                            >
                              {formatClock(seg.start)} – {formatClock(seg.end)}
                            </button>
                            {label && seg.speaker && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  requestRename(seg.speaker as string);
                                }}
                                aria-label={`${label}: cambiar el nombre`}
                                className={`flex items-center gap-1 rounded-sm font-semibold hover:underline ${palette.textClass} ${focusRing}`}
                              >
                                <span aria-hidden="true" className={`h-2 w-2 rounded-full ${palette.dotClass}`} />
                                {label}
                              </button>
                            )}
                          </span>
                          <span className="flex items-center gap-1.5">
                            {suspect && (
                              <span
                                title={checkTranslation ? TRANSLATION_CHECK_HINT : "Podría no coincidir con el audio"}
                                className="flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-500/20 dark:text-amber-200"
                              >
                                <IconFlag className="h-3 w-3" />
                                {seg.flags.includes("possible_hallucination") ? "Revisar" : "Revisar la traducción"}
                              </span>
                            )}
                            {seg.original && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditedInfoId(seg.id);
                                }}
                                aria-label={`Corregido a mano, ${formatClock(seg.start)}: ver el original`}
                                className={`flex items-center gap-1 rounded bg-brand-50 px-1.5 py-0.5 text-xs font-medium text-brand-800 hover:bg-brand-100 dark:bg-brand-500/15 dark:text-brand-200 dark:hover:bg-brand-500/25 ${focusRing}`}
                              >
                                <IconPencil className="h-3 w-3" />
                                Editado
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditor(seg.id);
                              }}
                              aria-label={`Corregir el fragmento de ${formatClock(seg.start)}`}
                              title="Corregir (doble clic o E)"
                              className={`flex h-7 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-ink-700 opacity-100 hover:bg-ink-100 hover:text-ink-900 focus-visible:opacity-100 group-hover:opacity-100 dark:text-ink-300 dark:hover:bg-ink-800 dark:hover:text-white sm:opacity-0 ${focusRing}`}
                            >
                              <IconPencil className="h-3.5 w-3.5" />
                              Corregir
                            </button>
                          </span>
                        </div>
                        {(() => {
                          const original = (
                            <p className="leading-relaxed text-ink-800 dark:text-ink-100">
                              {renderWords(seg, vRow.index, activePos, isCurrent, isCurrentMatch)}
                            </p>
                          );
                          const translated = (
                            <p lang={result.translated_to || undefined} className="leading-relaxed text-ink-700 dark:text-ink-300">
                              {seg.translated_text ? (
                                renderTranslatedWords(seg, isCurrent, isCurrentMatch, effLang === "translation")
                              ) : (
                                <span className="text-ink-500 dark:text-ink-500">
                                  {seg.flags.includes("translation_pending") ? "Falta traducir esta parte" : "Sin traducción"}
                                </span>
                              )}
                            </p>
                          );
                          if (effLang === "original") return <div className="mt-1">{original}</div>;
                          if (effLang === "translation") return <div className="mt-1">{translated}</div>;
                          return (
                            <div className={`mt-1 grid gap-1 ${wideText ? "grid-cols-2 gap-5" : "grid-cols-1"}`}>
                              {original}
                              <div className={wideText ? "border-l border-ink-100 pl-5 dark:border-ink-800" : "border-t border-ink-100 pt-1 dark:border-ink-800"}>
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
            </div>
          )}
        </section>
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
          frameThumbnailUrl={(pos) => (frameCache ? frameCache.get(frames[pos].index) : Promise.reject(new Error("no cache")))}
          matchTimes={matchTimes}
          reviewTimes={reviewTimes}
          controlRef={controlsRef}
        />
      )}

      {result && frameCache && (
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

      <Dialog
        open={editedInfo !== null && Boolean(editedInfo.original)}
        onClose={() => setEditedInfoId(null)}
        title="Fragmento corregido a mano"
        description={editedInfo ? `De ${formatClock(editedInfo.start)} a ${formatClock(editedInfo.end)}` : undefined}
        panelClassName="w-full max-w-lg p-6"
      >
        {editedInfo?.original && result && (
          <>
            <p className={`mb-3 ${hintText}`}>
              Las palabras <ins className={DIFF_ADDED}>agregadas</ins> están subrayadas y las{" "}
              <del className={DIFF_REMOVED}>quitadas</del>, tachadas.
            </p>
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="font-medium text-ink-900 dark:text-white">Ahora</dt>
                <dd className="mt-1 text-ink-800 dark:text-ink-200">
                  {editedInfo.speaker ? (
                    <strong>
                      {editedInfo.original.speaker && editedInfo.original.speaker !== editedInfo.speaker ? (
                        <ins className={DIFF_ADDED}>{resolveSpeakerDisplayName(editedInfo.speaker, result)}</ins>
                      ) : (
                        resolveSpeakerDisplayName(editedInfo.speaker, result)
                      )}
                      :{" "}
                    </strong>
                  ) : null}
                  {renderDiff(diffWords(editedInfo.original.text, editedInfo.text).after)}
                  {editedInfo.translated_text ? (
                    <span className="mt-1 block text-ink-600 dark:text-ink-400">{editedInfo.translated_text}</span>
                  ) : null}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-ink-900 dark:text-white">Generado por el sistema</dt>
                <dd className="mt-1 text-ink-700 dark:text-ink-300">
                  {editedInfo.original.speaker ? (
                    <strong>
                      {editedInfo.speaker && editedInfo.original.speaker !== editedInfo.speaker ? (
                        <del className={DIFF_REMOVED}>{resolveSpeakerDisplayName(editedInfo.original.speaker, result)}</del>
                      ) : (
                        resolveSpeakerDisplayName(editedInfo.original.speaker, result)
                      )}
                      :{" "}
                    </strong>
                  ) : null}
                  {renderDiff(diffWords(editedInfo.original.text, editedInfo.text).before)}
                  {editedInfo.original.translated_text ? (
                    <span className="mt-1 block text-ink-600 dark:text-ink-400">{editedInfo.original.translated_text}</span>
                  ) : null}
                </dd>
              </div>
            </dl>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setEditedInfoId(null)} className={btnSecondarySm}>
                Cerrar
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = editedInfo.id;
                  setEditedInfoId(null);
                  openEditor(id);
                }}
                className={btnSecondarySm}
              >
                <IconPencil className="h-3.5 w-3.5" />
                Seguir corrigiendo
              </button>
              <button type="button" onClick={() => void revertToOriginal(editedInfo.id)} className={btnSecondarySm}>
                Volver al original
              </button>
            </div>
          </>
        )}
      </Dialog>

      <Dialog
        open={discardedOpen && discardedSegments.length > 0}
        onClose={() => setDiscardedOpen(false)}
        title="Fragmentos quitados"
        description="No aparecen en la lectura ni en las exportaciones. Podés restaurar cualquiera."
        panelClassName="w-full max-w-lg p-6"
      >
        <ul className="max-h-[50vh] space-y-2 overflow-y-auto">
          {discardedSegments.map((sg) => (
            <li key={sg.id} className="flex items-start gap-3 rounded-lg border border-ink-200 p-3 text-sm dark:border-ink-700">
              <span className="shrink-0 font-mono text-xs text-ink-600 dark:text-ink-400">{formatClock(sg.start)}</span>
              <span className="min-w-0 flex-1 text-ink-800 dark:text-ink-200">{sg.text.trim()}</span>
              <button type="button" onClick={() => void restoreDiscarded(sg.id)} className={btnSecondarySm}>
                Restaurar
              </button>
            </li>
          ))}
        </ul>
        <div className="mt-5 flex justify-end">
          <button type="button" onClick={() => setDiscardedOpen(false)} className={btnSecondarySm}>
            Cerrar
          </button>
        </div>
      </Dialog>

      <TranslateDialog
        open={translateOpen}
        sourceLanguage={result?.detected_language ?? detail.detected_language}
        currentTranslation={result?.translated_to}
        capabilities={capabilities}
        onClose={() => setTranslateOpen(false)}
        onTranslate={async (target, translator) => {
          try {
            await client.translateJob(detail.id, target, translator);
          } catch (err) {
            throw new Error(describeError(err, "No se pudo empezar a traducir. Probá de nuevo.").message);
          }
          setTranslateOpen(false);
          // Back to following the job: the progress shows, and the new text arrives when it ends
          setLoadAttempt((n) => n + 1);
        }}
      />

      <Dialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        title="Atajos y señales del editor"
        panelClassName="w-full max-w-lg p-6"
        initialFocusRef={shortcutsTopRef}
      >
        {/* Focus starts here, so the dialog opens at the top and not scrolled down to "Cerrar" */}
        {/* One grid for all groups (subgrid), so the keys line up from the first group to the last */}
        <div ref={shortcutsTopRef} tabIndex={-1} className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-4 focus:outline-none">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} className="col-span-2 grid grid-cols-subgrid">
              <h3 className="col-span-2 mb-1.5 text-sm font-semibold text-ink-900 dark:text-white">{group.title}</h3>
              <dl className="col-span-2 grid grid-cols-subgrid items-baseline gap-y-1.5 text-sm">
                {group.items.map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="whitespace-nowrap">
                      <kbd className="rounded border border-ink-300 bg-ink-50 px-1.5 py-0.5 font-mono text-xs text-ink-800 dark:border-ink-600 dark:bg-ink-800 dark:text-ink-100">
                        {k}
                      </kbd>
                    </dt>
                    <dd className="text-ink-700 dark:text-ink-300">{v}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <h3 className="mt-5 text-sm font-semibold text-ink-900 dark:text-white">Qué significa cada marca</h3>
        <ul className="mt-2 space-y-1.5 text-sm text-ink-700 dark:text-ink-300">
          <li>
            Hacé clic en cualquier palabra para escuchar desde ahí; con el teclado, usá la hora de cada párrafo.
          </li>
          <li>
            <span className={SUSPECT_MARK}>Subrayado ondulado</span>: el fragmento podría no coincidir con el audio.
            Revisalo con N.
          </li>
          <li>
            <span className={searchMark}>Resaltado amarillo</span>: coincide con la búsqueda; la actual tiene borde.
          </li>
          <li>
            <IconPencil className="inline h-3.5 w-3.5 text-brand-700 dark:text-brand-300" /> Corregido a mano: tocalo
            para ver lo que había generado el sistema o volver a eso.
          </li>
          <li>
            En la regla de la línea de tiempo, los triángulos ámbar señalan fragmentos para revisar y las barritas
            amarillas, coincidencias de la búsqueda.
          </li>
        </ul>
        <div className="mt-5 flex justify-end">
          <button type="button" onClick={() => setShortcutsOpen(false)} className={btnSecondarySm}>
            Cerrar
          </button>
        </div>
      </Dialog>
    </div>
  );
};
