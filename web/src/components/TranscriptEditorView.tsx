import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Audio2TextClient,
  AudioPeaksPayload,
  JobDetail,
  JobResult,
  SegmentItem,
  VideoFrameEntry,
} from "../api/client";
import { assignFramesToGroups, createFrameUrlCache, FrameUrlCache } from "../lib/frames";
import {
  elapsedInfo,
  estimateRemainingSeconds,
  formatElapsed,
  formatRemaining,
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
import { formatClock, languageName } from "../lib/format";
import { resolveSpeakerDisplayName } from "../lib/metrics";
import { resolveMediaKind } from "../lib/mediaKind";
import { getSpeakerPalette } from "../lib/speakerColors";
import { ThemeMode } from "../lib/theme";
import { btnGhostIcon, btnSecondarySm, focusRing, inputBase, toggleOff, toggleOn } from "../lib/ui";
import { Dialog } from "./Dialog";
import { ExportMenu } from "./ExportMenu";
import { PendingFavorites, settlePendingFavorite, withPendingFavorite } from "../lib/favorites";
import { FavoriteButton } from "./FavoriteButton";
import {
  IconArrowDown,
  IconArrowUp,
  IconBulb,
  IconChart,
  IconChevronLeft,
  IconFlag,
  IconKeyboard,
  IconSearch,
  IconUsers,
  IconX,
} from "./icons";
import { KeyIdeasPanel } from "./KeyIdeasPanel";
import { MultiTrackTimeline, SeekRequest, TimelineControls } from "./MultiTrackTimeline";
import { SpeakerDrawer } from "./SpeakerDrawer";

interface TranscriptEditorViewProps {
  client: Audio2TextClient;
  jobId: string;
  theme: ThemeMode;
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
const SEARCH_MARK = "rounded-sm bg-yellow-200 text-slate-950 dark:bg-yellow-400/35 dark:text-yellow-50";
const SEARCH_MARK_CURRENT =
  "rounded-sm bg-amber-300 text-slate-950 shadow-[0_0_0_2px] shadow-amber-500 dark:bg-amber-400 dark:text-slate-950";
const UPCOMING_WORD = "text-slate-600 dark:text-slate-400";
const POS_KEY = (jobId: string) => `a2t_pos_${jobId}`;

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

const SHORTCUTS: Array<[string, string]> = [
  ["Espacio o K", "Reproducir o pausar"],
  ["← / →", "Retroceder o adelantar 5 segundos"],
  ["J / L", "Retroceder o adelantar 5 segundos"],
  ["/ o Ctrl+F", "Buscar en el texto"],
  ["Enter / Mayús+Enter", "Siguiente o anterior coincidencia (en la búsqueda)"],
  ["N / Mayús+N", "Siguiente o anterior fragmento para revisar"],
  ["Esc", "Limpiar la búsqueda o cerrar un panel"],
  ["?", "Mostrar esta ayuda"],
];

export const TranscriptEditorView: React.FC<TranscriptEditorViewProps> = ({
  client,
  jobId,
  theme,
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
  const [segmentMode, setSegmentMode] = useState(false);
  const [langMode, setLangMode] = useState<LangMode>("both");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [keyIdeasOpen, setKeyIdeasOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [focusedSpeakerId, setFocusedSpeakerId] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const [query, setQuery] = useState("");
  const [matchCursor, setMatchCursor] = useState(0);
  const [reviewCursor, setReviewCursor] = useState(-1);
  const [resumeAt, setResumeAt] = useState<number | null>(null);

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
    setResumeAt(null);
    setReviewCursor(-1);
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
  }, [client, jobId]);

  // The speakers panel opens by itself only on wide screens and when there are voices to name
  const speakerTotal = result?.speakers.length ?? 0;
  useEffect(() => {
    if (result) setDrawerOpen(isLarge && speakerTotal > 0);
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
      if (Number.isFinite(saved) && saved > 10 && (!dur || saved < dur - 5)) setResumeAt(saved);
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

  const segments = useMemo(() => result?.segments || [], [result]);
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
    () => segments.map((s, i) => (s.flags.includes("possible_hallucination") ? i : -1)).filter((i) => i >= 0),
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
  const frameMarkerTimes = useMemo(() => frames.map((f) => f.time), [frames]);
  const matchTimes = useMemo(() => matchIndices.map((i) => segments[i].start), [matchIndices, segments]);
  const reviewTimes = useMemo(() => reviewIndices.map((i) => segments[i].start), [reviewIndices, segments]);

  const virtualizer = useVirtualizer({
    count: segments.length,
    getScrollElement: () => segScrollRef.current,
    estimateSize: () => 78,
    overscan: 8,
  });

  useEffect(() => {
    pendingScrollRef.current = null;
    if (tab === "segments" && !keyIdeasOpen && segments.length > 0) virtualizer.measure();
  }, [tab, keyIdeasOpen, segments.length, virtualizer]);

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
      setKeyIdeasOpen(false);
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

  const requestRename = (speakerId: string) => {
    setDrawerOpen(true);
    setFocusedSpeakerId(speakerId);
    setFocusNonce((n) => n + 1);
  };

  // Keyboard shortcuts (see SHORTCUTS); never while typing or inside a dialog
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f" && result) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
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

  const renderWords = (
    seg: SegmentItem,
    segIdx: number,
    pos: ActiveKaraokePosition,
    isActiveSeg: boolean,
    isCurrentMatch: boolean
  ) => {
    const palette = getSpeakerPalette(seg.speaker);
    const markFor = (text: string) => (matchesQuery(text, q) ? (isCurrentMatch ? SEARCH_MARK_CURRENT : SEARCH_MARK) : "");
    if (!seg.words || seg.words.length === 0) {
      return (
        <span
          ref={isActiveSeg ? activeWordRef : undefined}
          onClick={() => seekTo(seg.start, true)}
          className={`${isActiveSeg ? palette.activeWordClass : markFor(seg.text)} ${playbackUrl ? "cursor-pointer" : ""}`}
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
              if (!playbackUrl) return;
              e.stopPropagation();
              seekTo(w.start, true);
            }}
            className={`transition-colors ${cls} ${
              playbackUrl ? "cursor-pointer hover:text-indigo-700 dark:hover:text-indigo-300" : ""
            }`}
          >
            {w.word.trim()}
          </span>
        </React.Fragment>
      );
    });
  };

  // Untimed translated text: paint words by proportional interpolation within the active segment
  const renderTranslatedWords = (seg: SegmentItem, isActiveSeg: boolean, isCurrentMatch: boolean, attachRef = false) => {
    const palette = getSpeakerPalette(seg.speaker);
    const words = splitWords(seg.translated_text || "");
    const est = isActiveSeg ? estimateInterpolatedWordIndex(words, seg.start, seg.end, currentTime) : -1;
    return words.map((w, wIdx) => {
      let cls = "";
      if (isActiveSeg) {
        if (wIdx === est) cls = palette.activeWordClass;
        else if (wIdx < est) cls = palette.spokenWordClass;
        else cls = UPCOMING_WORD;
      }
      if (matchesQuery(w, q) && wIdx !== est) cls = isCurrentMatch ? SEARCH_MARK_CURRENT : SEARCH_MARK;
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
  const segmentSpan = (seg: SegmentItem, segIdx: number, content: React.ReactNode, withAnchor: boolean) => {
    const suspect = seg.flags.includes("possible_hallucination");
    const range = `${formatClock(seg.start)} a ${formatClock(seg.end)}`;
    const isCurrentMatch = segIdx === currentMatchSeg;
    return (
      <span
        data-seg={withAnchor ? segIdx : undefined}
        title={suspect ? `${range} · podría no coincidir con el audio: revisalo` : range}
        className={`${suspect ? SUSPECT_MARK : ""} ${isCurrentMatch ? "rounded-sm bg-amber-100 [box-decoration-break:clone] dark:bg-amber-400/15" : ""}`}
      >
        {content}
        {suspect && <span className="sr-only"> (para revisar)</span>}
      </span>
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
          <button type="button" onClick={onBackToJobs} className={`${btnSecondarySm} mt-3`}>
            Volver a Transcripciones
          </button>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div role="status" className="flex h-full items-center justify-center text-sm text-slate-600 dark:text-slate-400">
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
    detectedName && result?.translated_to ? `${detectedName} → ${translatedLangName}` : detectedName || null,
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
        <div role="radiogroup" aria-label="Idioma del texto" className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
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
                  ? "bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white"
                  : "text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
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
        className={`group flex min-h-8 items-center gap-2 rounded-md px-1.5 py-1 text-sm font-medium text-slate-700 transition-colors hover:text-slate-900 dark:text-slate-300 dark:hover:text-white ${focusRing}`}
      >
        <span>Ver por fragmentos</span>
        <span
          aria-hidden="true"
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-200 ${
            segmentMode ? "bg-indigo-600" : "bg-slate-400 dark:bg-slate-600"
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

  return (
    <div className="flex h-full min-w-0 flex-col">
      {/* Top bar */}
      <header className="shrink-0 border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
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
          <div className="min-w-[11rem] flex-1">
            <h1 title={detail.original_filename} className="truncate text-base font-semibold text-slate-900 dark:text-white">
              {detail.original_filename}
            </h1>
            <p className="truncate text-xs text-slate-600 dark:text-slate-400">{metaParts.join(" · ")}</p>
          </div>

          {result && (
            <div role="search" className="order-last flex w-full items-center gap-1 md:order-none md:w-auto">
              <div className="relative flex-1 md:w-64 md:flex-none">
                <label htmlFor="editor-search" className="sr-only">
                  Buscar en la transcripción
                </label>
                <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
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
                    className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs tabular-nums text-slate-600 dark:text-slate-400"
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
            {result && (
              <button
                type="button"
                onClick={() => setKeyIdeasOpen((v) => !v)}
                aria-pressed={keyIdeasOpen}
                aria-label="Fragmentos destacados"
                title="Los fragmentos que mejor resumen la grabación"
                className={topBtn(keyIdeasOpen)}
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
                <span aria-hidden="true" className="rounded-full bg-slate-200 px-1.5 text-xs text-slate-800 dark:bg-slate-700 dark:text-slate-100">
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
                result={result}
                defaultVariant={effLang === "translation" ? "translated" : "original"}
              />
            )}
          </div>
        </div>

        {/* View toolbar: language, layout, review navigation, resume */}
        {result && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-100 px-3 py-1.5 dark:border-slate-800 sm:px-4">
            {viewControls}
            {reviewIndices.length > 0 && (
              <div className="flex items-center gap-1" role="group" aria-label="Fragmentos para revisar">
                <span className="flex items-center gap-1.5 text-sm text-amber-900 dark:text-amber-200" title="Podrían no coincidir con el audio; aparecen con subrayado ondulado">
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
              </div>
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
          </div>
        )}
      </header>

      {/* Body */}
      <div className="relative flex min-h-0 flex-1">
        {result && drawerOpen && drawerOverlay && (
          <div aria-hidden="true" className="fixed inset-0 z-30 bg-slate-900/40" onClick={() => setDrawerOpen(false)} />
        )}
        {result && drawerOpen && (
          <SpeakerDrawer
            client={client}
            jobId={detail.id}
            result={result}
            onSpeakersUpdated={(upd) => setResult((prev) => (prev ? { ...prev, ...upd } : prev))}
            focusedSpeakerId={focusedSpeakerId}
            focusNonce={focusNonce}
            onClose={() => setDrawerOpen(false)}
            overlay={drawerOverlay}
          />
        )}

        <section aria-label="Transcripción" className="flex min-w-0 flex-1 flex-col bg-slate-50 dark:bg-slate-950">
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
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                  Esta transcripción es anterior a la reproducción integrada: el texto está completo, pero sin audio ni
                  línea de tiempo. Las nuevas guardan el audio automáticamente.
                </div>
              )}
            </div>
          )}

          {/* Live progress */}
          {isActiveJob && (
            <div className="flex flex-1 items-center justify-center p-6 sm:p-8">
              <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-start justify-between gap-4">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    {detail.status === "queued" ? "En cola" : detail.status === "cancelling" ? "Cancelando…" : "Transcribiendo"}
                  </h2>
                  {elapsed && (
                    <div className="text-right">
                      <p className="font-mono text-lg font-semibold leading-none tabular-nums text-slate-900 dark:text-white">
                        {formatElapsed(elapsed.seconds)}
                      </p>
                      <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                        {detail.status === "queued" ? "esperando" : "transcurrido"}
                      </p>
                    </div>
                  )}
                </div>
                <div className="mt-3 flex justify-between gap-3 text-sm text-slate-700 dark:text-slate-300">
                  <span>
                    {detail.status === "queued"
                      ? detail.queue_position
                        ? `Hay ${detail.queue_position} antes`
                        : "Esperando turno"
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
                  className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
                >
                  <div
                    className="h-full rounded-full bg-indigo-600 transition-[width] dark:bg-indigo-400"
                    style={{ width: `${detail.progress_pct}%` }}
                  />
                </div>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">
                  {remaining !== null ? `Quedan ${formatRemaining(remaining)} (estimado). ` : ""}
                  Podés cerrar esta pantalla: el texto, el audio y la línea de tiempo aparecen solos al terminar.
                </p>
              </div>
            </div>
          )}

          {!isActiveJob && !result && detail.status !== "completed" && (
            <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-700 dark:text-slate-300">
              {detail.status === "cancelled"
                ? "Esta transcripción se canceló antes de terminar. Podés reintentarla desde la lista."
                : "Esta transcripción no tiene texto. Podés reintentarla desde la lista."}
            </div>
          )}

          {!isActiveJob && !result && detail.status === "completed" && (
            <div role="status" className="flex flex-1 items-center justify-center text-sm text-slate-600 dark:text-slate-400">
              Cargando el texto…
            </div>
          )}

          {result && keyIdeasOpen && (
            <KeyIdeasPanel
              result={result}
              canPlay={playbackUrl !== null}
              activeTime={currentTime}
              onSelect={(t) => seekTo(t, true)}
            />
          )}

          {/* Document view: paragraphs per speaker, original / translation / both side by side */}
          {result && !keyIdeasOpen && tab === "document" && (
            <div ref={docScrollRef} className="min-h-0 flex-1 overflow-y-auto">
              <article className={`mx-auto space-y-5 px-4 py-6 sm:px-6 ${effLang === "both" ? "max-w-6xl" : "max-w-4xl"}`}>
                {effLang === "both" && paragraphs.length > 0 && (
                  <div className="hidden grid-cols-[150px_1fr_1fr] gap-5 border-b border-slate-200 pb-2 text-sm font-medium text-slate-700 dark:border-slate-800 dark:text-slate-300 lg:grid">
                    <span />
                    <span>{originalLangName}</span>
                    <span className="pl-5">{translatedLangName}</span>
                  </div>
                )}
                {effLang === "translation" && !hasSegmentTranslation ? (
                  <p className="whitespace-pre-wrap text-base leading-7 text-slate-800 dark:text-slate-200">
                    {result.translated_full_text}
                  </p>
                ) : paragraphs.length === 0 ? (
                  <p className="whitespace-pre-wrap text-base leading-7 text-slate-800 dark:text-slate-200">
                    {effLang === "translation" ? result.translated_full_text : result.full_text}
                  </p>
                ) : null}
                {!(effLang === "translation" && !hasSegmentTranslation) &&
                  paragraphs.map((grp, gIdx) => {
                    const palette = getSpeakerPalette(grp.speaker);
                    const label = grp.speaker ? resolveSpeakerDisplayName(grp.speaker, result) : null;
                    const firstStart = grp.items[0].seg.start;
                    const showsOriginal = effLang !== "translation";
                    const originalText = (
                      <p className="text-base leading-7 text-slate-800 dark:text-slate-200">
                        {grp.items.map(({ seg, segIdx }, itemIdx) => (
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
                    const translatedText = (
                      <p
                        lang={result.translated_to || undefined}
                        className={`text-base leading-7 text-slate-700 dark:text-slate-300 ${
                          effLang === "both"
                            ? "border-t border-slate-200 pt-2 dark:border-slate-800 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0"
                            : ""
                        }`}
                      >
                        {grp.items.map(({ seg, segIdx }, itemIdx) =>
                          seg.translated_text ? (
                            <React.Fragment key={seg.id}>
                              {itemIdx > 0 ? " " : ""}
                              <span onClick={() => seekTo(seg.start, true)} className={playbackUrl ? "cursor-pointer" : ""}>
                                {segmentSpan(
                                  seg,
                                  segIdx,
                                  renderTranslatedWords(
                                    seg,
                                    activePos.segmentIndex === segIdx,
                                    segIdx === currentMatchSeg,
                                    effLang === "translation"
                                  ),
                                  !showsOriginal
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
                        aria-label={label ? `${label}, ${formatClock(firstStart)}` : formatClock(firstStart)}
                        className={`grid grid-cols-1 gap-1.5 sm:gap-5 ${
                          effLang === "both" ? "sm:grid-cols-[150px_1fr] lg:grid-cols-[150px_1fr_1fr]" : "sm:grid-cols-[150px_1fr]"
                        }`}
                      >
                        <div className="flex flex-wrap items-start gap-2 pt-1 sm:flex-col sm:flex-nowrap sm:gap-0.5">
                          {label && grp.speaker ? (
                            <button
                              type="button"
                              onClick={() => requestRename(grp.speaker as string)}
                              title="Cambiar el nombre"
                              aria-label={`${label}: cambiar el nombre`}
                              className={`flex min-w-0 items-center gap-1.5 rounded-sm text-left text-sm font-semibold hover:underline ${palette.textClass} ${focusRing}`}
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
                            className={`rounded-sm font-mono text-xs text-slate-600 enabled:hover:text-indigo-700 dark:text-slate-400 dark:enabled:hover:text-indigo-300 sm:pl-4 ${focusRing}`}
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
                                  className={`rounded-md border border-dashed border-slate-400 py-1 text-xs font-medium text-slate-700 transition hover:border-indigo-500 hover:text-indigo-700 dark:border-slate-600 dark:text-slate-300 dark:hover:text-indigo-300 ${focusRing}`}
                                >
                                  {paragraphFrames[gIdx].length - 3} capturas más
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

          {/* Segments view: every fragment stays; search moves between matches instead of hiding the rest */}
          {result && !keyIdeasOpen && tab === "segments" && (
            <div ref={segScrollRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6">
              <div className="mx-auto max-w-4xl" style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative" }}>
                {virtualizer.getVirtualItems().map((vRow) => {
                  const seg = segments[vRow.index];
                  const isCurrent = activePos.segmentIndex === vRow.index;
                  const isCurrentMatch = vRow.index === currentMatchSeg;
                  const palette = getSpeakerPalette(seg.speaker);
                  const suspect = seg.flags.includes("possible_hallucination");
                  const label = seg.speaker ? resolveSpeakerDisplayName(seg.speaker, result) : null;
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
                        onClick={() => seekTo(seg.start, true)}
                        className={`rounded-xl border bg-white px-4 py-2.5 text-sm transition-colors dark:bg-slate-900 ${
                          isCurrentMatch
                            ? "border-amber-500 ring-2 ring-amber-500/40"
                            : isCurrent
                            ? "border-indigo-500 shadow-sm dark:border-indigo-400"
                            : suspect
                            ? "border-amber-400 dark:border-amber-500/50"
                            : "border-slate-200 dark:border-slate-800"
                        } ${playbackUrl ? "cursor-pointer hover:border-indigo-400 dark:hover:border-indigo-500/50" : ""}`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
                          <span className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={!playbackUrl}
                              onClick={(e) => {
                                e.stopPropagation();
                                seekTo(seg.start, true);
                              }}
                              aria-label={`Reproducir desde ${formatClock(seg.start)}`}
                              className={`rounded-sm font-mono enabled:hover:text-indigo-700 dark:enabled:hover:text-indigo-300 ${focusRing}`}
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
                          {suspect && (
                            <span className="flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">
                              <IconFlag className="h-3 w-3" />
                              Revisar
                            </span>
                          )}
                        </div>
                        {(() => {
                          const original = (
                            <p className="leading-relaxed text-slate-800 dark:text-slate-100">
                              {renderWords(seg, vRow.index, activePos, isCurrent, isCurrentMatch)}
                            </p>
                          );
                          const translated = (
                            <p lang={result.translated_to || undefined} className="leading-relaxed text-slate-700 dark:text-slate-300">
                              {seg.translated_text ? (
                                renderTranslatedWords(seg, isCurrent, isCurrentMatch, effLang === "translation")
                              ) : (
                                <span className="text-slate-500 dark:text-slate-500">Sin traducción</span>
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
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        title="Atajos y señales del editor"
        panelClassName="w-full max-w-md p-6"
      >
        <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2 text-sm">
          {SHORTCUTS.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="whitespace-nowrap">
                <kbd className="rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 font-mono text-xs text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
                  {k}
                </kbd>
              </dt>
              <dd className="text-slate-700 dark:text-slate-300">{v}</dd>
            </div>
          ))}
        </dl>
        <h3 className="mt-5 text-sm font-semibold text-slate-900 dark:text-white">Qué significa cada marca</h3>
        <ul className="mt-2 space-y-1.5 text-sm text-slate-700 dark:text-slate-300">
          <li>
            Hacé clic en cualquier palabra para escuchar desde ahí; con el teclado, usá la hora de cada párrafo.
          </li>
          <li>
            <span className={SUSPECT_MARK}>Subrayado ondulado</span>: el fragmento podría no coincidir con el audio.
            Revisalo con N.
          </li>
          <li>
            <span className={SEARCH_MARK}>Resaltado amarillo</span>: coincide con la búsqueda; la actual tiene borde.
          </li>
          <li>En la línea de tiempo, las marcas amarillas y ámbar señalan coincidencias y fragmentos para revisar.</li>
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
