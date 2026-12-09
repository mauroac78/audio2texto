import React, { useEffect, useRef, useState } from "react";

export interface SeekRequest {
  time: number;
  autoplay: boolean;
  nonce: number;
}

interface AudioPlayerProps {
  src: string;
  durationHint?: number | null;
  autoFollow: boolean;
  onAutoFollowChange: (follow: boolean) => void;
  onTimeUpdate: (time: number) => void;
  onPlayingChange: (playing: boolean) => void;
  seekRequest: SeekRequest | null;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

function formatClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

export const AudioPlayer: React.FC<AudioPlayerProps> = ({
  src,
  durationHint,
  autoFollow,
  onAutoFollowChange,
  onTimeUpdate,
  onPlayingChange,
  seekRequest,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastHandledNonceRef = useRef<number>(0);
  const onTimeUpdateRef = useRef(onTimeUpdate);
  const onPlayingChangeRef = useRef(onPlayingChange);
  onTimeUpdateRef.current = onTimeUpdate;
  onPlayingChangeRef.current = onPlayingChange;

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number>(durationHint || 0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(durationHint || 0);
    onTimeUpdateRef.current(0);
    onPlayingChangeRef.current(false);
    // Reset only when the audio source changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  useEffect(() => {
    if (durationHint && durationHint > 0 && duration === 0) {
      setDuration(durationHint);
    }
  }, [durationHint, duration]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, src]);

  // Smooth ~60fps clock sync while playing so karaoke word highlights don't stutter
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const tick = () => {
      if (audioRef.current) {
        const t = audioRef.current.currentTime;
        setCurrentTime(t);
        onTimeUpdateRef.current(t);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying]);

  useEffect(() => {
    if (!seekRequest || seekRequest.nonce === lastHandledNonceRef.current) return;
    const audio = audioRef.current;
    if (!audio) return;
    lastHandledNonceRef.current = seekRequest.nonce;

    const maxDur =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : duration || seekRequest.time;
    const target = Math.max(0, Math.min(seekRequest.time, maxDur));
    audio.currentTime = target;
    setCurrentTime(target);
    onTimeUpdateRef.current(target);
    if (seekRequest.autoplay) {
      void audio.play().catch(() => {
        // Ignore browser autoplay rejection if triggered without user gesture
      });
    }
  }, [seekRequest, duration]);

  const effectiveDuration =
    duration > 0 ? duration : durationHint && durationHint > 0 ? durationHint : 0;

  const seekBy = (deltaSeconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const maxDur =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : effectiveDuration || Number.MAX_SAFE_INTEGER;
    const target = Math.max(0, Math.min(audio.currentTime + deltaSeconds, maxDur));
    audio.currentTime = target;
    setCurrentTime(target);
    onTimeUpdate(target);
  };

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play().catch(() => {
        // Play rejection ignored
      });
    } else {
      audio.pause();
    }
  };

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(val)) return;
    audio.currentTime = val;
    setCurrentTime(val);
    onTimeUpdate(val);
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 shadow-inner">
      <audio
        ref={audioRef}
        src={src}
        preload="auto"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
          e.currentTarget.playbackRate = playbackRate;
        }}
        onDurationChange={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onPlay={() => {
          setIsPlaying(true);
          onPlayingChange(true);
        }}
        onPause={(e) => {
          setIsPlaying(false);
          onPlayingChange(false);
          const t = e.currentTarget.currentTime;
          setCurrentTime(t);
          onTimeUpdate(t);
        }}
        onEnded={(e) => {
          setIsPlaying(false);
          onPlayingChange(false);
          const t = e.currentTarget.currentTime;
          setCurrentTime(t);
          onTimeUpdate(t);
        }}
        onSeeked={(e) => {
          const t = e.currentTarget.currentTime;
          setCurrentTime(t);
          onTimeUpdate(t);
        }}
        onTimeUpdate={(e) => {
          if (!isPlaying) {
            const t = e.currentTarget.currentTime;
            setCurrentTime(t);
            onTimeUpdate(t);
          }
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => seekBy(-5)}
            title="Retroceder 5 segundos"
            aria-label="Retroceder 5 segundos"
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
          >
            « 5s
          </button>

          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? "Pausar audio" : "Reproducir audio"}
            className="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500"
          >
            {isPlaying ? "⏸ Pausar" : "▶ Reproducir"}
          </button>

          <button
            type="button"
            onClick={() => seekBy(5)}
            title="Adelantar 5 segundos"
            aria-label="Adelantar 5 segundos"
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
          >
            5s »
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="font-mono text-slate-300">
            {formatClock(currentTime)} / {formatClock(effectiveDuration)}
          </span>

          <select
            aria-label="Velocidad de reproducción"
            value={playbackRate}
            onChange={(e) => setPlaybackRate(Number(e.target.value))}
            className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-xs text-slate-200"
          >
            {SPEED_OPTIONS.map((rate) => (
              <option key={rate} value={rate}>
                {rate}x
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => onAutoFollowChange(!autoFollow)}
            title="Desplazar automáticamente el texto mientras se reproduce"
            className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
              autoFollow
                ? "border-sky-500/60 bg-sky-500/20 text-sky-300"
                : "border-slate-700 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            }`}
          >
            Seguir texto: {autoFollow ? "ON" : "OFF"}
          </button>
        </div>
      </div>

      <div className="mt-2.5">
        <input
          type="range"
          aria-label="Posición del audio"
          min={0}
          max={Math.max(effectiveDuration, 0.1)}
          step={0.05}
          value={Math.min(currentTime, Math.max(effectiveDuration, 0.1))}
          onChange={handleSliderChange}
          className="h-1.5 w-full cursor-pointer accent-sky-500"
        />
      </div>
    </div>
  );
};
