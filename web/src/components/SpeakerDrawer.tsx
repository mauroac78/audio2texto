import React, { useEffect, useRef, useState } from "react";
import { ApiClientError, Audio2TextClient, JobResult } from "../api/client";
import { getSpeakerPalette } from "../lib/speakerColors";
import { IconSearch, IconX } from "./icons";

interface SpeakerDrawerProps {
  client: Audio2TextClient;
  jobId: string;
  result: JobResult;
  onSpeakersUpdated: (update: Pick<JobResult, "speaker_names" | "speakers">) => void;
  focusedSpeakerId: string | null;
  focusNonce: number;
  /** Bumped by the top-bar "Buscar" button to focus the search box */
  searchFocusNonce?: number;
  query: string;
  onQueryChange: (q: string) => void;
  matchCount: number;
}

export function formatTs(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

function buildDraft(result: JobResult): Record<string, string> {
  const draft: Record<string, string> = {};
  for (const spk of result.speakers) {
    draft[spk.id] = result.speaker_names?.[spk.id] || spk.name || "";
  }
  return draft;
}

export const SpeakerDrawer: React.FC<SpeakerDrawerProps> = ({
  client,
  jobId,
  result,
  onSpeakersUpdated,
  focusedSpeakerId,
  focusNonce,
  searchFocusNonce = 0,
  query,
  onQueryChange,
  matchCount,
}) => {
  const [draft, setDraft] = useState<Record<string, string>>(() => buildDraft(result));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (searchFocusNonce > 0) {
      searchRef.current?.focus();
      searchRef.current?.select();
    }
  }, [searchFocusNonce]);

  useEffect(() => {
    setDraft(buildDraft(result));
  }, [result.speakers, result.speaker_names]);

  useEffect(() => {
    if (!focusedSpeakerId) return;
    const el = inputRefs.current[focusedSpeakerId];
    if (el) {
      el.focus();
      el.select();
    }
  }, [focusedSpeakerId, focusNonce]);

  const totalSpeech = result.speakers.reduce((acc, s) => acc + s.total_speech_seconds, 0);
  const dirty = result.speakers.some(
    (spk) => (draft[spk.id] ?? "") !== (result.speaker_names?.[spk.id] || spk.name || "")
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const updated = await client.updateSpeakerNames(jobId, draft);
      onSpeakersUpdated({ speaker_names: updated.speaker_names, speakers: updated.speakers });
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2200);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "No se pudieron guardar los nombres.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <aside className="flex w-72 shrink-0 flex-col gap-5 overflow-y-auto border-r border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/60">
      {/* Search */}
      <section>
        <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Buscar en transcripción
        </h3>
        <div className="relative">
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Palabra o frase..."
            className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-8 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder-slate-500"
          />
          {query && (
            <button
              type="button"
              onClick={() => onQueryChange("")}
              aria-label="Limpiar búsqueda"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <IconX className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {query.trim() && (
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            {matchCount === 0
              ? "Sin resultados"
              : `${matchCount} ${matchCount === 1 ? "segmento coincide" : "segmentos coinciden"}`}
          </p>
        )}
      </section>

      {/* Speakers */}
      <section>
        <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Hablantes
        </h3>
        {result.speakers.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 px-3 py-3 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
            Sin diarización en esta corrida. Activá «Identificar hablantes» al crear una
            transcripción para separar las voces.
          </p>
        ) : (
          <form onSubmit={(e) => void handleSave(e)} className="space-y-3">
            {result.speakers.map((spk) => {
              const palette = getSpeakerPalette(spk.id);
              const pct =
                totalSpeech > 0 ? Math.round((spk.total_speech_seconds / totalSpeech) * 100) : 0;
              return (
                <div
                  key={spk.id}
                  className={`rounded-lg border bg-white p-2.5 dark:bg-slate-900 ${
                    focusedSpeakerId === spk.id
                      ? "border-indigo-400 dark:border-indigo-500/60"
                      : "border-slate-200 dark:border-slate-800"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-1.5 font-mono text-slate-500 dark:text-slate-400">
                      <span className={`h-2.5 w-2.5 rounded-full ${palette.dotClass}`} />
                      {spk.id}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400">
                      {formatTs(spk.total_speech_seconds)} · {pct}%
                    </span>
                  </div>
                  <input
                    ref={(el) => {
                      inputRefs.current[spk.id] = el;
                    }}
                    type="text"
                    maxLength={80}
                    value={draft[spk.id] ?? ""}
                    onChange={(e) => setDraft((prev) => ({ ...prev, [spk.id]: e.target.value }))}
                    placeholder="Ej: Entrevistador, Ana..."
                    className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder-slate-500"
                  />
                </div>
              );
            })}
            {error && <p className="text-xs text-rose-600 dark:text-rose-300">{error}</p>}
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={saving || !dirty}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-40 dark:bg-indigo-600 dark:hover:bg-indigo-500"
              >
                {saving ? "Guardando..." : "Guardar nombres"}
              </button>
              {saved && (
                <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  Nombres guardados
                </span>
              )}
            </div>
          </form>
        )}
      </section>
    </aside>
  );
};
