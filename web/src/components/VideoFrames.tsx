import React, { useEffect, useState } from "react";
import { VideoFrameEntry } from "../api/client";
import { FrameUrlCache } from "../lib/frames";
import { IconChevronLeft, IconChevronRight, IconPlay, IconX } from "./icons";
import { formatClock as formatTs } from "../lib/format";
import { focusRing } from "../lib/ui";
import { Dialog } from "./Dialog";

function useFrameUrl(cache: FrameUrlCache | null, index: number | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setUrl(null);
    if (!cache || index === null) return;
    cache
      .get(index)
      .then((u) => {
        if (alive) setUrl(u);
      })
      .catch(() => {
        // A missing frame just keeps the placeholder
      });
    return () => {
      alive = false;
    };
  }, [cache, index]);
  return url;
}

interface FrameThumbProps {
  cache: FrameUrlCache;
  frame: VideoFrameEntry;
  onOpen: () => void;
  className?: string;
}

export const FrameThumb: React.FC<FrameThumbProps> = ({ cache, frame, onOpen, className }) => {
  const url = useFrameUrl(cache, frame.index);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      title={`Captura en ${formatTs(frame.time)}: ampliar`}
      aria-label={`Ampliar la captura en ${formatTs(frame.time)}`}
      className={`group relative block aspect-video overflow-hidden rounded-md bg-slate-200 ring-1 ring-slate-300 transition hover:ring-2 hover:ring-indigo-500 dark:bg-slate-800 dark:ring-slate-700 ${focusRing} ${
        className || ""
      }`}
    >
      {url ? (
        <img src={url} alt="" className="h-full w-full object-cover" />
      ) : (
        <span className="absolute inset-0 animate-pulse bg-slate-200 dark:bg-slate-800" />
      )}
      <span aria-hidden="true" className="absolute bottom-1 left-1 rounded bg-slate-900/80 px-1 font-mono text-xs text-white">
        {formatTs(frame.time)}
      </span>
    </button>
  );
};

interface FrameLightboxProps {
  cache: FrameUrlCache;
  frames: VideoFrameEntry[];
  position: number | null;
  speakerLabel: (speakerId: string) => string;
  canPlay: boolean;
  onNavigate: (position: number) => void;
  onClose: () => void;
  onPlayFrom: (time: number) => void;
}

export const FrameLightbox: React.FC<FrameLightboxProps> = ({
  cache,
  frames,
  position,
  speakerLabel,
  canPlay,
  onNavigate,
  onClose,
  onPlayFrom,
}) => {
  const frame = position !== null ? frames[position] : undefined;
  const url = useFrameUrl(cache, frame ? frame.index : null);

  useEffect(() => {
    if (position === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" && position > 0) onNavigate(position - 1);
      else if (e.key === "ArrowRight" && position < frames.length - 1) onNavigate(position + 1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [position, frames.length, onClose, onNavigate]);

  if (!frame || position === null) return null;

  const navBtn = `flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20 disabled:opacity-30 disabled:hover:bg-white/10 ${focusRing} focus-visible:ring-offset-slate-950`;

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Captura ${position + 1} de ${frames.length}, en ${formatTs(frame.time)}`}
      hideHeader
      overlayClassName="bg-slate-950/90 backdrop-blur-sm"
      surface={false}
      panelClassName="flex w-full max-w-4xl flex-col gap-3"
    >
        <div className="flex items-center justify-between text-sm text-slate-200">
          <span aria-live="polite" className="font-mono">
            {formatTs(frame.time)} · {position + 1} de {frames.length}
          </span>
          <button type="button" onClick={onClose} aria-label="Cerrar la captura" className={navBtn}>
            <IconX className="h-4 w-4" />
          </button>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label="Captura anterior"
            disabled={position === 0}
            onClick={() => onNavigate(position - 1)}
            className={navBtn}
          >
            <IconChevronLeft className="h-5 w-5" />
          </button>
          <div className="relative aspect-video flex-1 overflow-hidden rounded-xl bg-slate-900">
            {url ? (
              <img src={url} alt={`Captura del video en ${formatTs(frame.time)}`} className="h-full w-full object-contain" />
            ) : (
              <span className="absolute inset-0 animate-pulse bg-slate-800" />
            )}
          </div>
          <button
            type="button"
            aria-label="Captura siguiente"
            disabled={position === frames.length - 1}
            onClick={() => onNavigate(position + 1)}
            className={navBtn}
          >
            <IconChevronRight className="h-5 w-5" />
          </button>
        </div>
        <div className="flex flex-wrap items-start justify-between gap-3 sm:px-12">
          <p className="min-w-0 flex-1 text-sm leading-relaxed text-slate-300">
            {frame.speaker && (
              <span className="mr-1.5 font-semibold text-white">{speakerLabel(frame.speaker)}:</span>
            )}
            {frame.text ? `“${frame.text}”` : <span className="italic text-slate-400">Nadie habla en este momento</span>}
          </p>
          {canPlay && (
            <button
              type="button"
              onClick={() => onPlayFrom(frame.time)}
              className={`flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-sm font-semibold text-slate-900 transition hover:bg-slate-200 ${focusRing} focus-visible:ring-offset-slate-950`}
            >
              <IconPlay className="h-3 w-3" />
              Reproducir desde acá
            </button>
          )}
        </div>
    </Dialog>
  );
};
