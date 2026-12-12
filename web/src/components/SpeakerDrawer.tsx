import React, { useEffect, useRef, useState } from "react";
import { Audio2TextClient, JobResult } from "../api/client";
import { describeError } from "../lib/errors";
import { formatClock } from "../lib/format";
import { getSpeakerPalette } from "../lib/speakerColors";
import { btnGhostIcon, hintText, inputBase } from "../lib/ui";
import { IconCheck, IconX } from "./icons";

interface SpeakerDrawerProps {
  client: Audio2TextClient;
  jobId: string;
  result: JobResult;
  onSpeakersUpdated: (update: Pick<JobResult, "speaker_names" | "speakers" | "revision">) => void;
  focusedSpeakerId: string | null;
  focusNonce: number;
  onClose: () => void;
  /** Small screens: shown as a sheet over the transcript */
  overlay?: boolean;
}

/** Kept for older imports; the app's one clock format lives in lib/format. */
export const formatTs = formatClock;

function savedName(result: JobResult, id: string): string {
  const spk = result.speakers.find((s) => s.id === id);
  return result.speaker_names?.[id] || spk?.name || "";
}

type SaveState = "idle" | "saving" | "saved" | "error";

export const SpeakerDrawer: React.FC<SpeakerDrawerProps> = ({
  client,
  jobId,
  result,
  onSpeakersUpdated,
  focusedSpeakerId,
  focusNonce,
  onClose,
  overlay = false,
}) => {
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(result.speakers.map((s) => [s.id, savedName(result, s.id)]))
  );
  const [state, setState] = useState<Record<string, SaveState>>({});
  const [error, setError] = useState<string | null>(null);
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const resultRef = useRef(result);
  resultRef.current = result;

  // Names saved elsewhere (another field) refresh the others without dropping what is being typed
  useEffect(() => {
    setDraft((prev) => {
      const next: Record<string, string> = {};
      for (const s of result.speakers) {
        const editing = document.activeElement === inputRefs.current[s.id];
        next[s.id] = editing && prev[s.id] !== undefined ? prev[s.id] : savedName(result, s.id);
      }
      return next;
    });
  }, [result]);

  useEffect(() => {
    if (!focusedSpeakerId) return;
    const el = inputRefs.current[focusedSpeakerId];
    if (el) {
      el.focus();
      el.select();
    }
  }, [focusedSpeakerId, focusNonce]);

  const commit = async (id: string) => {
    const value = (draftRef.current[id] ?? "").trim();
    if (value === savedName(resultRef.current, id)) return;
    setState((s) => ({ ...s, [id]: "saving" }));
    setError(null);
    try {
      const names = Object.fromEntries(
        resultRef.current.speakers.map((s) => [s.id, s.id === id ? value : savedName(resultRef.current, s.id)])
      );
      const updated = await client.updateSpeakerNames(jobId, names);
      onSpeakersUpdated({ speaker_names: updated.speaker_names, speakers: updated.speakers, revision: updated.revision });
      setState((s) => ({ ...s, [id]: "saved" }));
      window.setTimeout(() => setState((s) => (s[id] === "saved" ? { ...s, [id]: "idle" } : s)), 2200);
    } catch (err) {
      setState((s) => ({ ...s, [id]: "error" }));
      setError(describeError(err, "No se pudo guardar el nombre. Probá de nuevo.").message);
    }
  };

  const totalSpeech = result.speakers.reduce((acc, s) => acc + s.total_speech_seconds, 0);

  return (
    <aside
      aria-label="Hablantes"
      className={`flex w-80 max-w-[85vw] shrink-0 flex-col overflow-y-auto border-r border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900 lg:w-72 ${
        overlay ? "fixed inset-y-0 left-0 z-40 shadow-2xl" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Hablantes</h2>
        <button type="button" onClick={onClose} aria-label="Cerrar el panel de hablantes" className={btnGhostIcon}>
          <IconX />
        </button>
      </div>

      <div className="px-4 pb-4">
        {result.speakers.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 px-3 py-3 text-sm text-slate-700 dark:border-slate-700 dark:text-slate-300">
            Esta transcripción no separó las voces. Para tenerlas, volvé a subir la grabación con «Separar quién habla».
          </p>
        ) : (
          <>
            <p className={`mb-3 ${hintText}`}>
              Escribí un nombre y salí del campo o tocá Enter: se guarda solo y se aplica a toda la transcripción.
            </p>
            <ul className="space-y-3">
              {result.speakers.map((spk, i) => {
                const palette = getSpeakerPalette(spk.id);
                const pct = totalSpeech > 0 ? Math.round((spk.total_speech_seconds / totalSpeech) * 100) : 0;
                const inputId = `speaker-name-${spk.id}`;
                const st = state[spk.id] ?? "idle";
                return (
                  <li
                    key={spk.id}
                    className={`rounded-lg border bg-white p-3 dark:bg-slate-950/60 ${
                      focusedSpeakerId === spk.id
                        ? "border-indigo-400 dark:border-indigo-500/60"
                        : "border-slate-200 dark:border-slate-800"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <label htmlFor={inputId} className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
                        <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${palette.dotClass}`} />
                        Voz {i + 1}
                      </label>
                      <span className="tabular-nums text-slate-600 dark:text-slate-400" title={spk.id}>
                        {formatClock(spk.total_speech_seconds)} · {pct} %
                      </span>
                    </div>
                    <div className="relative mt-1.5">
                      <input
                        id={inputId}
                        ref={(el) => {
                          inputRefs.current[spk.id] = el;
                        }}
                        type="text"
                        maxLength={80}
                        autoComplete="off"
                        value={draft[spk.id] ?? ""}
                        onChange={(e) => {
                          const v = e.target.value;
                          setDraft((prev) => ({ ...prev, [spk.id]: v }));
                          setState((s) => ({ ...s, [spk.id]: "idle" }));
                        }}
                        onBlur={() => void commit(spk.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void commit(spk.id);
                          } else if (e.key === "Escape") {
                            e.stopPropagation();
                            setDraft((prev) => ({ ...prev, [spk.id]: savedName(result, spk.id) }));
                          }
                        }}
                        placeholder="Ej.: Entrevistadora, Ana"
                        aria-describedby={`${inputId}-status`}
                        aria-invalid={st === "error" || undefined}
                        className={`${inputBase} px-3 py-2 pr-9`}
                      />
                      {st === "saved" && (
                        <IconCheck className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-700 dark:text-emerald-400" />
                      )}
                    </div>
                    <p id={`${inputId}-status`} role="status" className="sr-only">
                      {st === "saving" ? "Guardando" : st === "saved" ? "Nombre guardado" : ""}
                    </p>
                  </li>
                );
              })}
            </ul>
            {error && (
              <p role="alert" className="mt-3 text-sm text-rose-800 dark:text-rose-300">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
