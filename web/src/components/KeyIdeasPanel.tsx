import React, { useMemo } from "react";
import type { JobResult } from "../api/client";
import { extractKeyIdeas } from "../lib/keyIdeas";
import { resolveSpeakerDisplayName } from "../lib/metrics";
import { getSpeakerPalette } from "../lib/speakerColors";
import { IconBulb, IconSparkles, IconSpeaker } from "./icons";
import { formatTs } from "./SpeakerDrawer";

interface KeyIdeasPanelProps {
  result: JobResult;
  /** Playback audio is available: cards seek the player */
  canPlay: boolean;
  activeTime: number;
  onSelect: (time: number) => void;
}

const NO_SPEAKER_BORDER = "#6366F1";

const UPCOMING: Array<{ title: string; text: string; icon: React.ReactNode }> = [
  {
    title: "Resumen con IA",
    text: "Próximamente: resúmenes ejecutivos, minutas y capítulos generados en este equipo.",
    icon: <IconSparkles className="h-4 w-4 text-violet-500" />,
  },
  {
    title: "Audio-resumen",
    text: "Próximamente: escuchá un resumen hablado de la grabación.",
    icon: <IconSpeaker className="h-4 w-4 text-cyan-500" />,
  },
];

export const KeyIdeasPanel: React.FC<KeyIdeasPanelProps> = ({ result, canPlay, activeTime, onSelect }) => {
  const ideas = useMemo(() => extractKeyIdeas(result.segments), [result.segments]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <section className="mx-auto max-w-4xl space-y-4 px-6 py-6">
        <header>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900 dark:text-white">
            <IconBulb className="h-5 w-5 text-amber-500" />
            Ideas clave
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Fragmentos más representativos de la grabación. Hacé clic para escucharlos.
          </p>
        </header>

        {ideas.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
            No hay suficiente texto para extraer ideas clave.
          </p>
        ) : (
          <ul className="space-y-3">
            {ideas.map((idea) => {
              const palette = idea.speaker ? getSpeakerPalette(idea.speaker) : null;
              const isActive = activeTime >= idea.start && activeTime < idea.end;
              return (
                <li key={idea.segmentId}>
                  <button
                    type="button"
                    data-key-idea
                    disabled={!canPlay}
                    onClick={() => onSelect(idea.start)}
                    title={canPlay ? "Escuchar este fragmento" : "Este trabajo no tiene audio para reproducir"}
                    style={{ borderLeftColor: palette?.borderHex ?? NO_SPEAKER_BORDER }}
                    className={`w-full rounded-xl border border-l-4 bg-white px-4 py-3 text-left shadow-sm transition disabled:cursor-default dark:bg-slate-900/90 ${
                      isActive
                        ? "border-indigo-400 ring-1 ring-indigo-400/40 dark:border-indigo-500/60"
                        : "border-slate-200/90 enabled:hover:border-indigo-300 enabled:hover:shadow-md dark:border-slate-800"
                    }`}
                  >
                    <span className="flex items-center gap-2 text-xs">
                      <span className="font-mono text-slate-500 dark:text-slate-400">{formatTs(idea.start)}</span>
                      {idea.speaker && palette && (
                        <span className={`font-semibold ${palette.textClass}`}>
                          {resolveSpeakerDisplayName(idea.speaker, result)}
                        </span>
                      )}
                    </span>
                    <span className="mt-1 block text-sm leading-relaxed text-slate-800 dark:text-slate-100">
                      {idea.text}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="grid gap-3 pt-3 sm:grid-cols-2">
          {UPCOMING.map((card) => (
            <div
              key={card.title}
              aria-disabled="true"
              className="rounded-xl border border-slate-200/90 bg-white/60 px-4 py-3.5 dark:border-slate-800 dark:bg-slate-900/50"
            >
              <p className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                {card.icon}
                {card.title}
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400 dark:text-slate-500">{card.text}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
