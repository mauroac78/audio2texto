import React, { useEffect, useId, useRef, useState } from "react";
import { Audio2TextClient, JobResult } from "../api/client";
import { describeError } from "../lib/errors";
import { formatClock } from "../lib/format";
import { resolveSpeakerDisplayName, voiceLabel } from "../lib/metrics";
import { getSpeakerPalette } from "../lib/speakerColors";
import { btnGhostIcon, btnPrimary, btnSecondary, btnSecondarySm, focusRing, hintText, inputBase } from "../lib/ui";

const voiceAction = `min-h-8 shrink-0 rounded-md px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;
import { Dialog } from "./Dialog";
import { IconCheck, IconPlus, IconX } from "./icons";

/** Voice changes run by the editor, which keeps the transcript, Ctrl+Z and the notices in step. */
export interface SpeakerActions {
  merge: (from: string, into: string) => Promise<void>;
  undoMerge: (from: string) => Promise<void>;
  /** Returns the new voice id. */
  create: () => Promise<string>;
  remove: (id: string) => Promise<void>;
}

interface SpeakerDrawerProps {
  client: Audio2TextClient;
  jobId: string;
  result: JobResult;
  onSpeakersUpdated: (update: Pick<JobResult, "speaker_names" | "speakers" | "revision">) => void;
  /** A name was saved: the editor keeps it in its undo history. */
  onRenamed?: (speakerId: string, before: string, after: string) => void;
  actions: SpeakerActions;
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
  onRenamed,
  actions,
  focusedSpeakerId,
  focusNonce,
  onClose,
  overlay = false,
}) => {
  const [busy, setBusy] = useState<string | null>(null);
  const [mergeFrom, setMergeFrom] = useState<string | null>(null);
  // A voice just added: Escape on its empty name takes it back
  const [freshId, setFreshId] = useState<string | null>(null);
  const [localFocus, setLocalFocus] = useState<{ id: string; nonce: number } | null>(null);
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

  useEffect(() => {
    if (!localFocus) return;
    const el = inputRefs.current[localFocus.id];
    if (el) {
      el.focus();
      el.select();
    }
  }, [localFocus, result]);

  const run = async (key: string, task: () => Promise<void>, fallback: string) => {
    setBusy(key);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(describeError(err, fallback).message);
    } finally {
      setBusy(null);
    }
  };

  const addVoice = () =>
    run(
      "create",
      async () => {
        const id = await actions.create();
        setFreshId(id);
        setLocalFocus({ id, nonce: Date.now() });
      },
      "No se pudo agregar la voz. Probá de nuevo."
    );

  const hasFragments = (id: string) => result.segments.some((sg) => sg.speaker === id);
  const fragmentCount = (id: string) => result.segments.filter((sg) => sg.speaker === id && !sg.discarded).length;
  const nameOf = (id: string) => resolveSpeakerDisplayName(id, result);
  const merges = [...(result.speaker_merges ?? [])].reverse();
  const commit = async (id: string) => {
    const value = (draftRef.current[id] ?? "").trim();
    const previous = savedName(resultRef.current, id);
    if (value === previous) return;
    setState((s) => ({ ...s, [id]: "saving" }));
    setError(null);
    try {
      const names = Object.fromEntries(
        resultRef.current.speakers.map((s) => [s.id, s.id === id ? value : savedName(resultRef.current, s.id)])
      );
      const updated = await client.updateSpeakerNames(jobId, names);
      onSpeakersUpdated({ speaker_names: updated.speaker_names, speakers: updated.speakers, revision: updated.revision });
      onRenamed?.(id, previous, value);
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
      className={`flex w-80 max-w-[85vw] shrink-0 flex-col overflow-y-auto border-r border-ink-200 bg-ink-50 dark:border-ink-800 dark:bg-ink-900 lg:w-72 ${
        overlay ? "fixed inset-y-0 left-0 z-40 shadow-2xl" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
        <h2 className="text-sm font-semibold text-ink-900 dark:text-white">Hablantes</h2>
        <button type="button" onClick={onClose} aria-label="Cerrar el panel de hablantes" className={btnGhostIcon}>
          <IconX />
        </button>
      </div>

      <div className="px-4 pb-4">
        {result.speakers.length === 0 ? (
          <div className="rounded-lg border border-dashed border-ink-300 px-3 py-3 text-sm text-ink-700 dark:border-ink-700 dark:text-ink-300">
            <p>Esta transcripción no separó las voces.</p>
            <p className={`mt-1.5 ${hintText}`}>
              Podés separarlas a mano: todo lo dicho hasta ahora queda en Voz 1 y después pasás a la voz nueva los
              fragmentos que correspondan.
            </p>
            <button type="button" onClick={() => void addVoice()} disabled={busy !== null} className={`${btnSecondarySm} mt-3`}>
              <IconPlus className="h-3.5 w-3.5" />
              {busy === "create" ? "Agregando…" : "Agregar voz"}
            </button>
            {error && (
              <p role="alert" className="mt-3 text-sm text-rose-800 dark:text-rose-300">
                {error}
              </p>
            )}
          </div>
        ) : (
          <>
            <p className={`mb-3 ${hintText}`}>
              Escribí un nombre y salí del campo o tocá Enter: se guarda solo y se aplica a toda la transcripción.
            </p>
            <ul className="space-y-3">
              {result.speakers.map((spk) => {
                const palette = getSpeakerPalette(spk.id);
                const pct = totalSpeech > 0 ? Math.round((spk.total_speech_seconds / totalSpeech) * 100) : 0;
                const inputId = `speaker-name-${spk.id}`;
                const st = state[spk.id] ?? "idle";
                const empty = !hasFragments(spk.id);
                const others = result.speakers.filter((o) => o.id !== spk.id);
                return (
                  <li
                    key={spk.id}
                    className={`rounded-lg border bg-white p-3 dark:bg-ink-950/60 ${
                      focusedSpeakerId === spk.id
                        ? "border-brand-400 dark:border-brand-500/60"
                        : "border-ink-200 dark:border-ink-800"
                    }`}
                  >
                    <div className="-mr-1.5 -mt-1.5 flex items-center justify-between gap-2 text-xs">
                      <label htmlFor={inputId} className="flex items-center gap-1.5 font-medium text-ink-800 dark:text-ink-200">
                        <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${palette.dotClass}`} />
                        {voiceLabel(spk.id)}
                      </label>
                      <span className="ml-auto tabular-nums text-ink-600 dark:text-ink-400" title={spk.id}>
                        {empty ? "Todavía sin fragmentos" : `${formatClock(spk.total_speech_seconds)} · ${pct} %`}
                      </span>
                      {/* One action per voice, so it is a button and not a menu that hides it */}
                      {empty ? (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void run("remove", () => actions.remove(spk.id), "No se pudo quitar la voz.")}
                          aria-label={`Quitar ${nameOf(spk.id)}`}
                          className={`${voiceAction} text-rose-700 hover:bg-rose-50 hover:text-rose-800 dark:text-rose-300 dark:hover:bg-rose-500/10`}
                        >
                          Quitar voz
                        </button>
                      ) : others.length > 0 ? (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => setMergeFrom(spk.id)}
                          aria-label={`Unir ${nameOf(spk.id)} con otra voz`}
                          className={`${voiceAction} text-ink-700 hover:bg-ink-100 hover:text-ink-900 dark:text-ink-300 dark:hover:bg-ink-800 dark:hover:text-white`}
                        >
                          Unir con…
                        </button>
                      ) : null}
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
                            if (freshId === spk.id && !(draft[spk.id] ?? "").trim() && !hasFragments(spk.id)) {
                              setFreshId(null);
                              void run("remove", () => actions.remove(spk.id), "No se pudo quitar la voz.");
                              return;
                            }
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
            <button type="button" onClick={() => void addVoice()} disabled={busy !== null} className={`${btnSecondarySm} mt-3`}>
              <IconPlus className="h-3.5 w-3.5" />
              {busy === "create" ? "Agregando…" : "Agregar voz"}
            </button>

            {merges.length > 0 && (
              <section aria-label="Voces unidas" className="mt-5 border-t border-ink-200 pt-3 dark:border-ink-800">
                <h3 className="text-xs font-semibold text-ink-800 dark:text-ink-200">Voces unidas</h3>
                <ul className="mt-2 space-y-2">
                  {merges.map((m) => {
                    const fromName = m.name || voiceLabel(m.from);
                    return (
                      <li key={`${m.from}-${m.at ?? ""}`} className="text-xs leading-5 text-ink-700 dark:text-ink-300">
                        <span className="font-medium">{fromName}</span> se unió a{" "}
                        <span className="font-medium">{nameOf(m.into)}</span>
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() =>
                            void run(`undo-${m.from}`, () => actions.undoMerge(m.from), "No se pudo separar la voz.")
                          }
                          className="ml-1.5 font-medium text-brand-700 underline decoration-brand-300 underline-offset-2 hover:decoration-brand-600 disabled:opacity-60 dark:text-brand-300"
                        >
                          {busy === `undo-${m.from}` ? "Separando…" : "Separar de nuevo"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </>
        )}
        {mergeFrom && (
          <MergeDialog
            result={result}
            from={mergeFrom}
            fragments={fragmentCount(mergeFrom)}
            busy={busy === "merge"}
            onCancel={() => setMergeFrom(null)}
            onConfirm={(into) =>
              void run(
                "merge",
                async () => {
                  await actions.merge(mergeFrom, into);
                  setMergeFrom(null);
                },
                "No se pudieron unir las voces. Probá de nuevo."
              )
            }
          />
        )}
      </div>
    </aside>
  );
};

interface MergeDialogProps {
  result: JobResult;
  from: string;
  fragments: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (into: string) => void;
}

/** Pick the voice that stays; the sentence says exactly what will happen before anything moves. */
const MergeDialog: React.FC<MergeDialogProps> = ({ result, from, fragments, busy, onCancel, onConfirm }) => {
  const others = result.speakers.filter((s) => s.id !== from);
  // No voice chosen up front: joining is a decision, not a default
  const [into, setInto] = useState<string>("");
  const firstRef = useRef<HTMLInputElement | null>(null);
  const groupId = useId();
  const fromName = resolveSpeakerDisplayName(from, result);
  const intoName = into ? resolveSpeakerDisplayName(into, result) : "";
  const seconds = result.speakers.find((s) => s.id === from)?.total_speech_seconds ?? 0;

  return (
    <Dialog
      open
      onClose={onCancel}
      title={`Unir ${fromName} con otra voz`}
      description="Usalo cuando la separación de voces partió a una misma persona en dos."
      initialFocusRef={firstRef}
      panelClassName="w-full max-w-sm p-5"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (into && !busy) onConfirm(into);
        }}
      >
        <fieldset>
          <legend id={groupId} className="text-sm font-medium text-ink-800 dark:text-ink-200">
            Es la misma persona que
          </legend>
          <div className="mt-2 space-y-1.5">
            {others.map((o, i) => (
              <label
                key={o.id}
                className="flex cursor-pointer items-center gap-2 rounded-lg border border-ink-200 px-3 py-2 text-sm has-[:checked]:border-brand-400 has-[:checked]:bg-brand-50 dark:border-ink-700 dark:has-[:checked]:border-brand-500/60 dark:has-[:checked]:bg-brand-500/10"
              >
                <input
                  ref={i === 0 ? firstRef : undefined}
                  type="radio"
                  name={groupId}
                  value={o.id}
                  checked={into === o.id}
                  onChange={() => setInto(o.id)}
                  className="accent-brand-600"
                />
                <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${getSpeakerPalette(o.id).dotClass}`} />
                <span className="font-medium text-ink-900 dark:text-white">{resolveSpeakerDisplayName(o.id, result)}</span>
                <span className="ml-auto tabular-nums text-xs text-ink-600 dark:text-ink-400">
                  {formatClock(o.total_speech_seconds)}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <p className="mt-3 text-sm text-ink-700 dark:text-ink-300" aria-live="polite">
          {into ? (
            <>
              {fragments === 1 ? "El fragmento" : `Los ${fragments} fragmentos`} de <strong>{fromName}</strong> (
              {formatClock(seconds)} de habla) {fragments === 1 ? "pasa" : "pasan"} a <strong>{intoName}</strong>, y{" "}
              {fromName} deja de aparecer. Podés separarlas de nuevo cuando quieras.
            </>
          ) : (
            "Elegí con qué voz unirla para ver qué va a pasar."
          )}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className={btnSecondary}>
            Cancelar
          </button>
          <button type="submit" disabled={busy || !into} className={btnPrimary}>
            {busy ? "Uniendo…" : "Unir"}
          </button>
        </div>
      </form>
    </Dialog>
  );
};
