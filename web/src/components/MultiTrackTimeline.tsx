import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AudioPeaksPayload, SegmentItem, SpeakerInfo } from "../api/client";
import { ThemeMode } from "../lib/theme";
import {
  buildTimelineTracks,
  chooseRulerStepSeconds,
  pxToTime,
  slicePeaksForInterval,
  timeToPx,
} from "../lib/timeline";
import { formatClock as formatClockShared, formatClockForSpeech } from "../lib/format";
import { focusRing } from "../lib/ui";
import { IconBack5, IconForward5, IconPause, IconPlay } from "./icons";

/** Commands the editor sends to the player (keyboard shortcuts). */
export interface TimelineControls {
  togglePlay: () => void;
  skip: (deltaSeconds: number) => void;
  pause: () => void;
  /** Plays [start, end] once and stops (used to listen to one fragment while correcting it). */
  playRange: (start: number, end: number) => void;
  /** Moves keyboard focus to the play button ("Saltar al reproductor"). */
  focusPlay: () => void;
}

export interface SeekRequest {
  time: number;
  autoplay: boolean;
  nonce: number;
}

interface MultiTrackTimelineProps {
  playbackUrl: string;
  durationHint: number | null;
  segments: SegmentItem[];
  speakers: SpeakerInfo[];
  speakerNames?: Record<string, string>;
  peaks: AudioPeaksPayload | null;
  theme: ThemeMode;
  autoFollow: boolean;
  onAutoFollowChange: (follow: boolean) => void;
  onTimeUpdate: (time: number) => void;
  onPlayingChange: (playing: boolean) => void;
  /** Reports the panel's rendered height (null on unmount) so the app shell can align with it */
  onHeightChange?: (height: number | null) => void;
  seekRequest: SeekRequest | null;
  onRequestRenameSpeaker?: (speakerId: string) => void;
  /** Times of captured video frames, drawn as marks on the ruler */
  frameMarkerTimes?: number[];
  onFrameMarkerOpen?: (position: number) => void;
  frameThumbnailUrl?: (position: number) => Promise<string>;
  /** Times of search matches and of fragments to review, drawn as ticks on the ruler */
  matchTimes?: number[];
  reviewTimes?: number[];
  /** Filled with play/skip commands for the editor's shortcuts */
  controlRef?: React.MutableRefObject<TimelineControls | null>;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];
const RULER_H = 24;
const TRACK_H_FULL = 44;
const TRACK_H_COMPACT = 26;
const COMPACT_KEY = "a2t_timeline_compact";
const TRACKS_KEY = "a2t_timeline_tracks";
const TRACKS_MAX_H = 190;
const BAR_STEP_PX = 3;
const MARKER_HIT_PX = 6;
const PREVIEW_W = 176;
const TRACK_HEADER_W = 144; // w-36 column with the speaker names

export const formatClock = formatClockShared;

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

export const MultiTrackTimeline: React.FC<MultiTrackTimelineProps> = ({
  playbackUrl,
  durationHint,
  segments,
  speakers,
  speakerNames,
  peaks,
  theme,
  autoFollow,
  onAutoFollowChange,
  onTimeUpdate,
  onPlayingChange,
  onHeightChange,
  seekRequest,
  onRequestRenameSpeaker,
  frameMarkerTimes,
  onFrameMarkerOpen,
  frameThumbnailUrl,
  matchTimes,
  reviewTimes,
  controlRef,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastSeekNonceRef = useRef(0);
  const stopAtRef = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const onTimeUpdateRef = useRef(onTimeUpdate);
  const onPlayingChangeRef = useRef(onPlayingChange);
  onTimeUpdateRef.current = onTimeUpdate;
  onPlayingChangeRef.current = onPlayingChange;

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [view, setView] = useState({ w: 0, h: 0, left: 0, top: 0 });
  const [hoverMarker, setHoverMarker] = useState<{ pos: number; x: number; url: string | null } | null>(null);
  const [compact, setCompact] = useState(() => {
    try {
      return localStorage.getItem(COMPACT_KEY) === "1";
    } catch {
      return false;
    }
  });
  // The tracks can be hidden to give the text the height; phones start without them
  const [tracksShown, setTracksShown] = useState(() => {
    try {
      const saved = localStorage.getItem(TRACKS_KEY);
      if (saved !== null) return saved === "1";
    } catch {
      // private mode: fall through to the screen size
    }
    return typeof window === "undefined" || !window.matchMedia || window.matchMedia("(min-width: 640px)").matches;
  });
  const toggleTracks = () =>
    setTracksShown((shown) => {
      try {
        localStorage.setItem(TRACKS_KEY, shown ? "0" : "1");
      } catch {
        // private mode: the choice lasts for this visit
      }
      return !shown;
    });
  const toggleCompact = () =>
    setCompact((c) => {
      try {
        localStorage.setItem(COMPACT_KEY, c ? "0" : "1");
      } catch {
        // private mode: the choice lasts for this visit
      }
      return !c;
    });

  const allTracks = useMemo(
    () => buildTimelineTracks(segments, speakers, speakerNames),
    [segments, speakers, speakerNames]
  );
  // Compact: every speaker on one lane, so the player takes a fraction of the height
  const tracks = useMemo(
    () =>
      compact && allTracks.length > 1
        ? [
            {
              ...allTracks[0],
              id: "__all__",
              speakerId: null,
              label: "Todas las voces",
              speechSeconds: allTracks.reduce((acc, t) => acc + t.speechSeconds, 0),
              segments: allTracks
                .flatMap((t) => t.segments.map((sg) => ({ ...sg, palette: t.palette })))
                .sort((a, b) => a.start - b.start),
            },
          ]
        : allTracks.map((t) => ({ ...t, segments: t.segments.map((sg) => ({ ...sg, palette: t.palette })) })),
    [allTracks, compact]
  );
  const TRACK_H = compact ? TRACK_H_COMPACT : TRACK_H_FULL;

  const lastSegEnd = segments.length > 0 ? segments[segments.length - 1].end : 0;
  const duration =
    mediaDuration > 0
      ? mediaDuration
      : durationHint && durationHint > 0
      ? durationHint
      : peaks?.duration_seconds || lastSegEnd || 1;

  const pxPerSec = view.w > 0 ? (view.w / duration) * zoom : 0;
  const contentW = Math.max(view.w, Math.ceil(duration * pxPerSec));
  const tracksContentH = tracks.length * TRACK_H;
  const scrollerH = RULER_H + Math.min(tracksContentH, TRACKS_MAX_H);

  const publishTime = useCallback((t: number) => {
    setCurrentTime(t);
    onTimeUpdateRef.current(t);
  }, []);

  // Reset when the source changes
  useEffect(() => {
    setIsPlaying(false);
    setMediaDuration(0);
    publishTime(0);
    onPlayingChangeRef.current(false);
  }, [playbackUrl, publishTime]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = playbackRate;
  }, [playbackRate, playbackUrl]);

  // ~60fps clock while playing
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio) {
        const stopAt = stopAtRef.current;
        if (stopAt !== null && audio.currentTime >= stopAt) {
          stopAtRef.current = null;
          audio.pause();
        }
        publishTime(audio.currentTime);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, publishTime]);

  const seekAudio = useCallback(
    (time: number, autoplay: boolean) => {
      const audio = audioRef.current;
      if (!audio) return;
      const maxDur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      const target = Math.max(0, Math.min(time, maxDur));
      audio.currentTime = target;
      publishTime(target);
      if (autoplay && audio.paused) {
        void audio.play().catch(() => {
          // Autoplay may be rejected without a user gesture
        });
      }
    },
    [duration, publishTime]
  );

  useEffect(() => {
    if (!seekRequest || seekRequest.nonce === lastSeekNonceRef.current) return;
    lastSeekNonceRef.current = seekRequest.nonce;
    stopAtRef.current = null;
    seekAudio(seekRequest.time, seekRequest.autoplay);
  }, [seekRequest, seekAudio]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    stopAtRef.current = null;
    if (audio.paused) {
      void audio.play().catch(() => {
        // ignore
      });
    } else {
      audio.pause();
    }
  }, []);

  useEffect(() => {
    if (!controlRef) return;
    controlRef.current = {
      togglePlay,
      focusPlay: () => playBtnRef.current?.focus(),
      skip: (delta) => seekAudio((audioRef.current?.currentTime ?? 0) + delta, false),
      pause: () => {
        stopAtRef.current = null;
        audioRef.current?.pause();
      },
      playRange: (start, end) => {
        stopAtRef.current = end;
        seekAudio(start, true);
      },
    };
    return () => {
      controlRef.current = null;
    };
  }, [controlRef, togglePlay, seekAudio]);

  // The timeline is a slider for keyboard users: arrows move 5 s (1 s with Shift), PageUp/Down 30 s
  const onTimelineKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const t = audioRef.current?.currentTime ?? currentTime;
    let target: number | null = null;
    const step = e.shiftKey ? 1 : 5;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") target = t + step;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") target = t - step;
    else if (e.key === "PageUp") target = t + 30;
    else if (e.key === "PageDown") target = t - 30;
    else if (e.key === "Home") target = 0;
    else if (e.key === "End") target = duration;
    else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      togglePlay();
      return;
    }
    if (target === null) return;
    e.preventDefault();
    e.stopPropagation();
    seekAudio(target, false);
  };

  // Track the scroller viewport size
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const measure = () =>
      setView((v) =>
        v.w === el.clientWidth && v.h === el.clientHeight
          ? v
          : { ...v, w: el.clientWidth, h: el.clientHeight }
      );
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep the playhead in view while playing (80% rule), and on zoom changes
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || pxPerSec <= 0) return;
    const x = timeToPx(currentTime, pxPerSec);
    const rel = x - el.scrollLeft;
    if (autoFollow && isPlaying && (rel > view.w * 0.8 || rel < 0)) {
      el.scrollLeft = Math.max(0, x - view.w * 0.2);
    }
  }, [currentTime, pxPerSec, autoFollow, isPlaying, view.w]);

  const prevZoomRef = useRef(zoom);
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || prevZoomRef.current === zoom || pxPerSec <= 0) return;
    prevZoomRef.current = zoom;
    el.scrollLeft = Math.max(0, timeToPx(currentTime, pxPerSec) - view.w / 2);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, pxPerSec]);

  // Canvas painting
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || view.w <= 0 || view.h <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const W = view.w;
    const H = view.h;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const dark = theme === "dark";
    const colors = {
      bg: dark ? "#0F172A" : "#FFFFFF",
      laneAlt: dark ? "rgba(30, 41, 59, 0.35)" : "rgba(248, 250, 252, 1)",
      grid: dark ? "rgba(51, 65, 85, 0.7)" : "#E2E8F0",
      rulerBg: dark ? "#0F172A" : "#FFFFFF",
      rulerText: dark ? "#94A3B8" : "#64748B",
      snippet: dark ? "#E2E8F0" : "#334155",
      playhead: dark ? "#F8FAFC" : "#0F172A",
      pillText: dark ? "#0F172A" : "#FFFFFF",
    };

    const left = view.left;
    const top = view.top;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, W, H);
    if (pxPerSec <= 0) return;

    const visStart = left / pxPerSec;
    const visEnd = (left + W) / pxPerSec;
    const peakValues = peaks?.peaks || [];
    const pps = peaks?.peaks_per_second || 0;

    // Tracks
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, RULER_H, W, H - RULER_H);
    ctx.clip();
    tracks.forEach((track, i) => {
      const y0 = RULER_H + i * TRACK_H - top;
      if (y0 + TRACK_H < RULER_H || y0 > H) return;
      if (i % 2 === 1) {
        ctx.fillStyle = colors.laneAlt;
        ctx.fillRect(0, y0, W, TRACK_H);
      }
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y0 + TRACK_H - 0.5);
      ctx.lineTo(W, y0 + TRACK_H - 0.5);
      ctx.stroke();

      for (const seg of track.segments) {
        const pal = seg.palette;
        if (seg.end < visStart || seg.start > visEnd) continue;
        const x = timeToPx(seg.start, pxPerSec) - left;
        const w = Math.max(3, (seg.end - seg.start) * pxPerSec);
        const cy = y0 + (compact ? 3 : 4);
        const ch = TRACK_H - (compact ? 6 : 8);

        roundRect(ctx, x + 0.5, cy + 0.5, w - 1, ch - 1, 6);
        ctx.fillStyle = dark ? pal.capsuleBgDarkHex : pal.capsuleBgLightHex;
        ctx.fill();
        ctx.strokeStyle = pal.borderHex;
        ctx.lineWidth = 1;
        ctx.stroke();

        const showSnippet = !compact && w > 64;
        if (showSnippet) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(x + 4, cy, w - 8, ch);
          ctx.clip();
          ctx.fillStyle = colors.snippet;
          ctx.font = "500 11px ui-sans-serif, system-ui, sans-serif";
          ctx.textBaseline = "top";
          ctx.fillText(seg.text.trim(), x + 6, cy + 3);
          ctx.restore();
        }

        const barTop = cy + (showSnippet ? 15 : compact ? 2 : 4);
        const barBottom = cy + ch - (compact ? 2 : 4);
        const barAreaH = Math.max(4, barBottom - barTop);
        const midY = barTop + barAreaH / 2;
        const barCount = Math.max(1, Math.floor((w - 6) / BAR_STEP_PX));
        const amps = slicePeaksForInterval(peakValues, pps, seg.start, seg.end, barCount);
        const segDur = Math.max(0.001, seg.end - seg.start);
        for (let b = 0; b < amps.length; b += 1) {
          const bx = x + 3 + b * BAR_STEP_PX;
          if (bx < -BAR_STEP_PX || bx > W) continue;
          const barTime = seg.start + ((b + 0.5) / amps.length) * segDur;
          const hBar = Math.max(1.5, Math.min(1, amps[b]) * barAreaH);
          ctx.fillStyle = barTime <= currentTime ? pal.barPlayedHex : pal.barUpcomingHex;
          ctx.fillRect(bx, midY - hBar / 2, 2, hBar);
        }
      }
    });
    ctx.restore();

    // Ruler
    ctx.fillStyle = colors.rulerBg;
    ctx.fillRect(0, 0, W, RULER_H);
    ctx.strokeStyle = colors.grid;
    ctx.beginPath();
    ctx.moveTo(0, RULER_H - 0.5);
    ctx.lineTo(W, RULER_H - 0.5);
    ctx.stroke();
    const step = chooseRulerStepSeconds(pxPerSec);
    const minor = step / 5;
    ctx.fillStyle = colors.rulerText;
    ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";
    const firstMinor = Math.floor(visStart / minor) * minor;
    for (let t = firstMinor; t <= visEnd + minor; t += minor) {
      const x = Math.round(timeToPx(t, pxPerSec) - left) + 0.5;
      const isMajor = Math.abs(t / step - Math.round(t / step)) < 1e-6;
      ctx.strokeStyle = colors.grid;
      ctx.beginPath();
      ctx.moveTo(x, isMajor ? RULER_H - 10 : RULER_H - 5);
      ctx.lineTo(x, RULER_H);
      ctx.stroke();
      if (isMajor && t >= 0) {
        ctx.fillText(formatClock(t), x + 3, 9);
      }
    }

    // Captured video frames: faint guide through the tracks + a mark on the ruler
    if (frameMarkerTimes && frameMarkerTimes.length > 0) {
      ctx.save();
      for (const t of frameMarkerTimes) {
        if (t < visStart - 1 || t > visEnd + 1) continue;
        const x = Math.round(timeToPx(t, pxPerSec) - left) + 0.5;
        ctx.strokeStyle = dark ? "rgba(148, 163, 184, 0.35)" : "rgba(71, 85, 105, 0.28)";
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, RULER_H);
        ctx.lineTo(x, H);
        ctx.stroke();
        ctx.setLineDash([]);
        // Down-pointing triangle in neutral slate: never confused with a speaker colour
        ctx.beginPath();
        ctx.moveTo(x - 5, RULER_H - 10);
        ctx.lineTo(x + 5, RULER_H - 10);
        ctx.lineTo(x, RULER_H - 2);
        ctx.closePath();
        ctx.fillStyle = dark ? "#CBD5E1" : "#334155";
        ctx.fill();
      }
      ctx.restore();
    }

    // On the ruler's bottom edge, told apart by shape and not only by color:
    // fragments to review are triangles (amber), search matches are bars (yellow)
    const drawTicks = (times: number[] | undefined, color: string, shape: "triangle" | "bar") => {
      if (!times || times.length === 0) return;
      ctx.fillStyle = color;
      for (const t of times) {
        if (t < visStart - 1 || t > visEnd + 1) continue;
        const x = Math.round(timeToPx(t, pxPerSec) - left);
        if (shape === "bar") {
          ctx.fillRect(x - 1, RULER_H - 7, 3, 7);
        } else {
          ctx.beginPath();
          ctx.moveTo(x - 4, RULER_H - 7);
          ctx.lineTo(x + 4, RULER_H - 7);
          ctx.lineTo(x, RULER_H);
          ctx.closePath();
          ctx.fill();
        }
      }
    };
    drawTicks(reviewTimes, dark ? "#FBBF24" : "#B45309", "triangle");
    drawTicks(matchTimes, dark ? "#FDE047" : "#A16207", "bar");

    // Playhead
    const px = timeToPx(currentTime, pxPerSec) - left;
    if (px >= -40 && px <= W + 40) {
      ctx.strokeStyle = colors.playhead;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, H);
      ctx.stroke();
      const label = formatClock(currentTime);
      ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tw = ctx.measureText(label).width + 10;
      const pillX = Math.max(0, Math.min(W - tw, px - tw / 2));
      roundRect(ctx, pillX, 3, tw, 16, 8);
      ctx.fillStyle = colors.playhead;
      ctx.fill();
      ctx.fillStyle = colors.pillText;
      ctx.textBaseline = "middle";
      ctx.fillText(label, pillX + 5, 11.5);
    }
  }, [view, pxPerSec, tracks, peaks, currentTime, theme, frameMarkerTimes, matchTimes, reviewTimes, compact, TRACK_H]);

  const timeFromPointer = (clientX: number): number => {
    const el = scrollerRef.current;
    if (!el || pxPerSec <= 0) return 0;
    const rect = el.getBoundingClientRect();
    return pxToTime(clientX - rect.left + el.scrollLeft, pxPerSec, duration);
  };

  /** Position of the frame mark under the pointer (ruler row only), or null. */
  const markerAt = (clientX: number, clientY: number): { pos: number; x: number } | null => {
    const el = scrollerRef.current;
    if (!el || !frameMarkerTimes || frameMarkerTimes.length === 0 || pxPerSec <= 0) return null;
    const rect = el.getBoundingClientRect();
    if (clientY - rect.top > RULER_H + 2) return null;
    const x = clientX - rect.left;
    let best: { pos: number; x: number } | null = null;
    let bestDist = MARKER_HIT_PX + 1;
    frameMarkerTimes.forEach((t, pos) => {
      const mx = timeToPx(t, pxPerSec) - el.scrollLeft;
      const d = Math.abs(mx - x);
      if (d <= MARKER_HIT_PX && d < bestDist) {
        bestDist = d;
        best = { pos, x: mx };
      }
    });
    return best;
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (draggingRef.current) return;
    const hit = markerAt(e.clientX, e.clientY);
    if (!hit) {
      if (hoverMarker) setHoverMarker(null);
      return;
    }
    if (hoverMarker && hoverMarker.pos === hit.pos) return;
    setHoverMarker({ ...hit, url: null });
    frameThumbnailUrl?.(hit.pos)
      .then((url) => setHoverMarker((h) => (h && h.pos === hit.pos ? { ...h, url } : h)))
      .catch(() => {
        // keep the placeholder
      });
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = scrollerRef.current;
    if (!el) return;
    const marker = markerAt(e.clientX, e.clientY);
    if (marker && onFrameMarkerOpen) {
      e.preventDefault();
      setHoverMarker(null);
      onFrameMarkerOpen(marker.pos);
      return;
    }
    // Ignore clicks on the native scrollbars
    const rect = el.getBoundingClientRect();
    if (e.clientY - rect.top > el.clientHeight || e.clientX - rect.left > el.clientWidth) return;
    e.preventDefault();
    draggingRef.current = true;
    seekAudio(timeFromPointer(e.clientX), false);
    const onMove = (ev: MouseEvent) => {
      if (draggingRef.current) seekAudio(timeFromPointer(ev.clientX), false);
    };
    const onUp = () => {
      draggingRef.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const transportBtn = `flex min-h-8 items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-white hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white ${focusRing}`;
  const zoomBtn = `flex h-8 w-8 items-center justify-center rounded-md border border-slate-300 bg-white font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 ${focusRing}`;

  // Publish the panel height (the sidebar footer matches it so their top borders align)
  const playBtnRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onHeightChangeRef = useRef(onHeightChange);
  onHeightChangeRef.current = onHeightChange;
  useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const report = () => onHeightChangeRef.current?.(Math.round(el.getBoundingClientRect().height));
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => {
      ro.disconnect();
      onHeightChangeRef.current?.(null);
    };
  }, []);

  const pill = (on: boolean) =>
    `min-h-8 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${focusRing} ${
      on
        ? "border-indigo-400 bg-white text-indigo-800 dark:border-indigo-500/50 dark:bg-indigo-500/15 dark:text-indigo-100"
        : "border-slate-300 bg-white/60 text-slate-700 hover:text-slate-900 dark:border-slate-700 dark:bg-transparent dark:text-slate-300 dark:hover:text-white"
    }`;

  return (
    <div
      ref={panelRef}
      role="region"
      aria-label="Reproductor"
      className="shrink-0 border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      <audio
        ref={audioRef}
        src={playbackUrl}
        preload="auto"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setMediaDuration(d);
          e.currentTarget.playbackRate = playbackRate;
        }}
        onDurationChange={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setMediaDuration(d);
        }}
        onPlay={() => {
          setIsPlaying(true);
          onPlayingChangeRef.current(true);
        }}
        onPause={(e) => {
          setIsPlaying(false);
          onPlayingChangeRef.current(false);
          publishTime(e.currentTarget.currentTime);
        }}
        onEnded={(e) => {
          setIsPlaying(false);
          onPlayingChangeRef.current(false);
          publishTime(e.currentTarget.currentTime);
        }}
        onSeeked={(e) => publishTime(e.currentTarget.currentTime)}
      />

      {/* Transport bar */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-indigo-50/80 px-3 py-2 dark:bg-indigo-500/10 sm:grid sm:grid-cols-[1fr_auto_1fr] sm:px-4">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onAutoFollowChange(!autoFollow)}
            aria-pressed={autoFollow}
            title="Desplazar el texto y la línea de tiempo mientras se reproduce"
            className={pill(autoFollow)}
          >
            Seguir el audio
          </button>
          <button
            type="button"
            onClick={toggleTracks}
            aria-pressed={tracksShown}
            title={tracksShown ? "Ocultar la línea de tiempo y dejarle el lugar al texto" : "Mostrar la línea de tiempo con las voces"}
            className={pill(tracksShown)}
          >
            Pistas
          </button>
          {tracksShown && (
            <button
              type="button"
              onClick={toggleCompact}
              aria-pressed={compact}
              title={compact ? "Mostrar una pista por hablante" : "Juntar las voces en una sola pista"}
              className={pill(compact)}
            >
              Compacta
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <select
            aria-label="Velocidad de reproducción"
            value={playbackRate}
            onChange={(e) => setPlaybackRate(Number(e.target.value))}
            className={`min-h-8 rounded-md border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 ${focusRing}`}
          >
            {SPEED_OPTIONS.map((r) => (
              <option key={r} value={r}>
                {r.toFixed(r === 1 || r === 2 ? 1 : 2)}x
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => seekAudio(currentTime - 5, false)}
            aria-label="Retroceder 5 segundos"
            className={transportBtn}
          >
            <IconBack5 className="h-3.5 w-3.5" />
            5s
          </button>
          <button
            ref={playBtnRef}
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? "Pausar" : "Reproducir"}
            aria-keyshortcuts="Space"
            className={`flex h-10 w-10 items-center justify-center rounded-full bg-indigo-600 text-white shadow transition-colors hover:bg-indigo-700 dark:hover:bg-indigo-500 ${focusRing}`}
          >
            {isPlaying ? <IconPause /> : <IconPlay className="ml-0.5 h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => seekAudio(currentTime + 5, false)}
            aria-label="Adelantar 5 segundos"
            className={transportBtn}
          >
            5s
            <IconForward5 className="h-3.5 w-3.5" />
          </button>
          <span className="ml-1 font-mono text-xs tabular-nums text-slate-800 dark:text-slate-200">
            {formatClock(currentTime)} / {formatClock(duration)}
          </span>
        </div>

        <div className={`hidden items-center justify-end gap-1.5 text-xs text-slate-700 dark:text-slate-300 ${tracksShown ? "sm:flex" : ""}`}>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, z - 0.5))}
            aria-label="Alejar la línea de tiempo"
            className={zoomBtn}
          >
            −
          </button>
          <input
            type="range"
            aria-label="Zoom de la línea de tiempo"
            aria-valuetext={`${zoom} aumentos`}
            min={1}
            max={8}
            step={0.5}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            className="w-24 accent-indigo-600"
          />
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(8, z + 0.5))}
            aria-label="Acercar la línea de tiempo"
            className={zoomBtn}
          >
            +
          </button>
          <span className="w-8 text-right font-mono">{zoom}x</span>
        </div>
      </div>

      {/* Multi-track timeline (hidden with CSS so the canvas keeps its size observer) */}
      <div className={`relative border-t border-slate-200 dark:border-slate-800 ${tracksShown ? "flex" : "hidden"}`}>
        {hoverMarker && frameMarkerTimes && (
          <div
            className="pointer-events-none absolute bottom-full z-20 mb-1 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-900"
            style={{
              width: PREVIEW_W,
              // Centered on the mark, but kept inside the timeline so it is never cut at the edges
              left: Math.max(
                TRACK_HEADER_W,
                Math.min(TRACK_HEADER_W + hoverMarker.x - PREVIEW_W / 2, TRACK_HEADER_W + view.w - PREVIEW_W - 4)
              ),
            }}
          >
            <div className="aspect-video bg-slate-200 dark:bg-slate-800">
              {hoverMarker.url && <img src={hoverMarker.url} alt="" className="h-full w-full object-cover" />}
            </div>
            <p className="px-2 py-1 font-mono text-xs text-slate-700 dark:text-slate-300">
              Captura · {formatClock(frameMarkerTimes[hoverMarker.pos])} · clic para ampliar
            </p>
          </div>
        )}
        {/* Sticky track headers */}
        <div
          className="hidden w-36 shrink-0 overflow-hidden border-r border-slate-200 dark:border-slate-800 sm:block"
          style={{ height: view.h || scrollerH }}
        >
          <div style={{ height: RULER_H }} className="border-b border-slate-200 dark:border-slate-800" />
          <div className="overflow-hidden" style={{ height: Math.max(0, (view.h || scrollerH) - RULER_H) }}>
            <div style={{ transform: `translateY(${-view.top}px)` }}>
              {tracks.map((track) => (
                <div
                  key={track.id}
                  style={{ height: TRACK_H }}
                  className="flex flex-col justify-center border-b border-slate-200 px-3 dark:border-slate-800"
                >
                  <button
                    type="button"
                    disabled={!track.speakerId || !onRequestRenameSpeaker}
                    onClick={() => track.speakerId && onRequestRenameSpeaker?.(track.speakerId)}
                    title={track.speakerId ? "Cambiar el nombre" : undefined}
                    aria-label={track.speakerId ? `Cambiar el nombre de ${track.label}` : undefined}
                    className={`flex min-w-0 items-center gap-1.5 rounded-sm text-left text-xs font-semibold text-slate-900 enabled:hover:text-indigo-700 dark:text-slate-100 dark:enabled:hover:text-indigo-300 ${focusRing}`}
                  >
                    <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${compact && allTracks.length > 1 ? "bg-slate-400" : track.palette.dotClass}`} />
                    <span className="truncate">{track.label}</span>
                  </button>
                  {!compact && (
                    <span className="pl-4 font-mono text-xs text-slate-600 dark:text-slate-400">
                      {formatClock(track.speechSeconds)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Scrollable canvas area */}
        <div
          ref={scrollerRef}
          role="slider"
          tabIndex={0}
          aria-label="Posición de reproducción"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          aria-valuetext={`${formatClockForSpeech(currentTime)} de ${formatClockForSpeech(duration)}`}
          onKeyDown={onTimelineKey}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverMarker(null)}
          onScroll={(e) => {
            const el = e.currentTarget;
            setView((v) =>
              v.left === el.scrollLeft && v.top === el.scrollTop
                ? v
                : { ...v, left: el.scrollLeft, top: el.scrollTop }
            );
          }}
          className="relative min-w-0 flex-1 cursor-pointer overflow-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500"
          style={{ height: scrollerH + 12 }}
        >
          <div
            style={{
              width: contentW,
              height: Math.max(RULER_H + tracksContentH, view.h),
              position: "relative",
            }}
          >
            <canvas
              ref={canvasRef}
              style={{
                position: "sticky",
                left: 0,
                top: 0,
                display: "block",
                width: view.w,
                height: view.h,
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
