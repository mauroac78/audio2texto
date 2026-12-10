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
import { IconBack5, IconForward5, IconPause, IconPlay } from "./icons";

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
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];
const RULER_H = 24;
const TRACK_H = 44;
const TRACKS_MAX_H = 190;
const BAR_STEP_PX = 3;
const MARKER_HIT_PX = 6;
const PREVIEW_W = 176;
const TRACK_HEADER_W = 144; // w-36 column with the speaker names

export function formatClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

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
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastSeekNonceRef = useRef(0);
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

  const tracks = useMemo(
    () => buildTimelineTracks(segments, speakers, speakerNames),
    [segments, speakers, speakerNames]
  );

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
      if (audioRef.current) publishTime(audioRef.current.currentTime);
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
    seekAudio(seekRequest.time, seekRequest.autoplay);
  }, [seekRequest, seekAudio]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play().catch(() => {
        // ignore
      });
    } else {
      audio.pause();
    }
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

      const pal = track.palette;
      for (const seg of track.segments) {
        if (seg.end < visStart || seg.start > visEnd) continue;
        const x = timeToPx(seg.start, pxPerSec) - left;
        const w = Math.max(3, (seg.end - seg.start) * pxPerSec);
        const cy = y0 + 4;
        const ch = TRACK_H - 8;

        roundRect(ctx, x + 0.5, cy + 0.5, w - 1, ch - 1, 6);
        ctx.fillStyle = dark ? pal.capsuleBgDarkHex : pal.capsuleBgLightHex;
        ctx.fill();
        ctx.strokeStyle = pal.borderHex;
        ctx.lineWidth = 1;
        ctx.stroke();

        const showSnippet = w > 64;
        if (showSnippet) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(x + 4, cy, w - 8, ch);
          ctx.clip();
          ctx.fillStyle = colors.snippet;
          ctx.font = "500 10px ui-sans-serif, system-ui, sans-serif";
          ctx.textBaseline = "top";
          ctx.fillText(seg.text.trim(), x + 6, cy + 3);
          ctx.restore();
        }

        const barTop = cy + (showSnippet ? 15 : 4);
        const barBottom = cy + ch - 4;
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
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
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
      ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tw = ctx.measureText(label).width + 10;
      const pillX = Math.max(0, Math.min(W - tw, px - tw / 2));
      roundRect(ctx, pillX, 3, tw, 16, 8);
      ctx.fillStyle = colors.playhead;
      ctx.fill();
      ctx.fillStyle = colors.pillText;
      ctx.textBaseline = "middle";
      ctx.fillText(label, pillX + 5, 11.5);
    }
  }, [view, pxPerSec, tracks, peaks, currentTime, theme, frameMarkerTimes]);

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

  const transportBtn =
    "flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white";

  // Publish the panel height (the sidebar footer matches it so their top borders align)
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

  return (
    <div
      ref={panelRef}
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
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 bg-indigo-50/80 px-4 py-2 dark:bg-indigo-500/10">
        <div>
          <button
            type="button"
            onClick={() => onAutoFollowChange(!autoFollow)}
            title="Desplazar automáticamente el texto y la línea de tiempo mientras se reproduce"
            className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
              autoFollow
                ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/50 dark:bg-indigo-500/15 dark:text-indigo-200"
                : "border-slate-200 text-slate-500 hover:text-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
            }`}
          >
            Seguir texto: {autoFollow ? "ON" : "OFF"}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <select
            aria-label="Velocidad de reproducción"
            value={playbackRate}
            onChange={(e) => setPlaybackRate(Number(e.target.value))}
            className="rounded-md border border-slate-200 bg-white px-1.5 py-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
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
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? "Pausar" : "Reproducir"}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-900 text-white shadow transition hover:bg-slate-700 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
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
          <span className="ml-1 font-mono text-xs text-slate-600 dark:text-slate-300">
            {formatClock(currentTime)} / {formatClock(duration)}
          </span>
        </div>

        <div className="flex items-center justify-end gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, z - 0.5))}
            aria-label="Alejar línea de tiempo"
            className="h-6 w-6 rounded-md border border-slate-200 font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            −
          </button>
          <input
            type="range"
            aria-label="Zoom de la línea de tiempo"
            min={1}
            max={8}
            step={0.5}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            className="w-24 accent-indigo-500"
          />
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(8, z + 0.5))}
            aria-label="Acercar línea de tiempo"
            className="h-6 w-6 rounded-md border border-slate-200 font-semibold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            +
          </button>
          <span className="w-8 text-right font-mono">{zoom}x</span>
        </div>
      </div>

      {/* Multi-track timeline */}
      <div className="relative flex border-t border-slate-200 dark:border-slate-800">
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
            <p className="px-2 py-1 font-mono text-[10px] text-slate-500 dark:text-slate-400">
              Captura · {formatClock(frameMarkerTimes[hoverMarker.pos])} · clic para ampliar
            </p>
          </div>
        )}
        {/* Sticky track headers */}
        <div
          className="w-36 shrink-0 overflow-hidden border-r border-slate-200 dark:border-slate-800"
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
                    title={track.speakerId ? "Renombrar hablante" : undefined}
                    className="flex min-w-0 items-center gap-1.5 text-left text-xs font-semibold text-slate-800 enabled:hover:text-indigo-600 dark:text-slate-100 dark:enabled:hover:text-indigo-300"
                  >
                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${track.palette.dotClass}`} />
                    <span className="truncate">{track.label}</span>
                  </button>
                  <span className="pl-4 font-mono text-[10px] text-slate-500 dark:text-slate-400">
                    {formatClock(track.speechSeconds)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Scrollable canvas area */}
        <div
          ref={scrollerRef}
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
          className="relative min-w-0 flex-1 cursor-pointer overflow-auto"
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
