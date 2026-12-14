import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { describeError } from "../lib/errors";
import { formatClock } from "../lib/format";
import {
  MAX_SELECTION_PARTS,
  ResolvedSelection,
  resolveDomSelection,
  segmentTokens,
  SelectionPart,
  SelectionState,
  TokenRange,
} from "../lib/selection";
import { SegmentItem } from "../api/client";
import { btnPrimary, btnSecondarySm, focusRing, inputBase } from "../lib/ui";
import { IconPencil, IconPlus, IconUsers } from "./icons";
import { SpeakerChoice } from "./SegmentEditor";

interface SelectionActionsProps {
  /** Only selections inside this element count. */
  scopeRef: React.RefObject<HTMLElement>;
  /** Off while a fragment is open in the full form. */
  enabled: boolean;
  segById: (id: number) => SegmentItem | null;
  speakers: SpeakerChoice[];
  originalLangName: string;
  onCorrect: (sel: ResolvedSelection, text: string) => Promise<void>;
  /** Several fragments at once: each keeps its voice and timings; one Ctrl+Z undoes them all. */
  onCorrectMany: (edits: Array<{ part: SelectionPart; text: string }>) => Promise<void>;
  onAssign: (sel: ResolvedSelection, speakerId: string) => Promise<void>;
  /** Creates a voice and returns its id. */
  onCreateSpeaker: (name: string) => Promise<string>;
}

type Mode =
  | { kind: "idle" }
  | { kind: "toomany"; rect: DOMRect }
  | { kind: "many"; rect: DOMRect; parts: SelectionPart[] }
  | { kind: "correctMany"; rect: DOMRect; parts: SelectionPart[]; texts: string[] }
  | { kind: "bar"; sel: ResolvedSelection }
  | { kind: "correct"; sel: ResolvedSelection; text: string }
  | { kind: "assign"; sel: ResolvedSelection; newVoice: string | null };

const GAP = 8;
const WIDTH_GUESS = 260;

function placeBelow(rect: DOMRect, width: number): React.CSSProperties {
  const vw = window.innerWidth;
  const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, vw - width - 8));
  // Below the selection, so it never covers the system's own copy menu on touch screens
  const top = Math.min(rect.bottom + GAP, window.innerHeight - 56);
  return { position: "fixed", top, left, zIndex: 40 };
}

const sameRange = (a: TokenRange, b: TokenRange) => a.from === b.from && a.to === b.to;

/** Floating bar for the words selected inside one fragment: "Corregir" and "Lo dice…". */
export const SelectionActions: React.FC<SelectionActionsProps> = ({
  scopeRef,
  enabled,
  segById,
  speakers,
  originalLangName,
  onCorrect,
  onCorrectMany,
  onAssign,
  onCreateSpeaker,
}) => {
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(WIDTH_GUESS);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const uid = useId();

  const read = useCallback((): SelectionState => resolveDomSelection(window.getSelection(), scopeRef.current), [scopeRef]);

  const sync = useCallback(() => {
    const current = modeRef.current;
    if (current.kind === "correct" || current.kind === "assign" || current.kind === "correctMany") return; // frozen while acting on it
    const state = read();
    if (state.kind === "none") {
      if (current.kind !== "idle") setMode({ kind: "idle" });
      return;
    }
    if (state.kind === "toomany") {
      setMode({ kind: "toomany", rect: state.rect });
      return;
    }
    if (state.kind === "many") {
      setError(null);
      setMode({ kind: "many", rect: state.rect, parts: state.parts });
      return;
    }
    const { kind: _k, ...sel } = state;
    if (current.kind === "bar" && current.sel.segId === sel.segId && sameRange(current.sel.range, sel.range)) {
      setMode({ kind: "bar", sel }); // same words, new position (scroll)
      return;
    }
    setError(null);
    setMode({ kind: "bar", sel });
  }, [read]);

  useEffect(() => {
    if (!enabled) {
      setMode({ kind: "idle" });
      return;
    }
    let raf = 0;
    const schedule = () => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(sync);
    };
    document.addEventListener("selectionchange", schedule);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener("selectionchange", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [enabled, sync]);

  useLayoutEffect(() => {
    if (boxRef.current) setWidth(boxRef.current.offsetWidth || WIDTH_GUESS);
  }, [mode.kind]);

  const close = useCallback((clearSelection: boolean) => {
    setMode({ kind: "idle" });
    setError(null);
    setBusy(false);
    if (clearSelection) window.getSelection()?.removeAllRanges();
  }, []);

  useEffect(() => {
    if (mode.kind === "idle") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [mode.kind, close]);

  // Keyboard focus goes into each step and, when the bar closes, back to where it was
  const openerRef = useRef<HTMLElement | null>(null);
  const wasIdleRef = useRef(true);
  useEffect(() => {
    const idle = mode.kind === "idle";
    if (wasIdleRef.current && !idle) {
      const el = document.activeElement;
      openerRef.current = el instanceof HTMLElement && el !== document.body ? el : null;
    } else if (!wasIdleRef.current && idle) {
      const el = openerRef.current;
      openerRef.current = null;
      if (el && el.isConnected && el.offsetParent !== null && !boxRef.current?.contains(document.activeElement)) el.focus();
    }
    wasIdleRef.current = idle;
  }, [mode.kind]);

  useEffect(() => {
    if (mode.kind === "assign" && mode.newVoice === null) {
      window.requestAnimationFrame(() => {
        boxRef.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
      });
    } else if (mode.kind === "correct" || mode.kind === "correctMany" || (mode.kind === "assign" && mode.newVoice !== null)) {
      window.requestAnimationFrame(() => {
        const first = mode.kind === "correctMany" ? boxRef.current?.querySelector("textarea") : inputRef.current;
        first?.focus();
        if (mode.kind === "correct") inputRef.current?.select();
      });
    }
    // Only when entering these steps
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode.kind, mode.kind === "assign" ? mode.newVoice !== null : false]);

  // Clicking outside while correcting or assigning gives up
  useEffect(() => {
    if (mode.kind !== "correct" && mode.kind !== "assign" && mode.kind !== "correctMany") return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) close(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [mode.kind, close]);

  if (!enabled || mode.kind === "idle") return null;

  if (mode.kind === "toomany") {
    return (
      <div
        ref={boxRef}
        role="status"
        style={placeBelow(mode.rect, width)}
        className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white shadow-lg dark:bg-slate-700"
      >
        Para corregir de una vez, seleccioná hasta {MAX_SELECTION_PARTS} fragmentos.
      </div>
    );
  }

  if (mode.kind === "many" || mode.kind === "correctMany") {
    return (
      <ManyFragments
        mode={mode}
        boxRef={boxRef}
        width={width}
        busy={busy}
        error={error}
        segById={segById}
        speakers={speakers}
        onStart={() =>
          mode.kind === "many" &&
          setMode({
            kind: "correctMany",
            rect: mode.rect,
            parts: mode.parts,
            texts: mode.parts.map((p) => {
              const seg = segById(p.segId);
              return seg ? segmentTokens(seg, p.layer).slice(p.range.from, p.range.to + 1).join(" ") : "";
            }),
          })
        }
        onChange={(i, text) =>
          mode.kind === "correctMany" && setMode({ ...mode, texts: mode.texts.map((t, k) => (k === i ? text : t)) })
        }
        onCancel={() => close(false)}
        onSave={() => {
          if (mode.kind !== "correctMany" || busy) return;
          const edits = mode.parts
            .map((part, i) => ({ part, text: mode.texts[i] }))
            .filter(({ part, text }) => {
              const seg = segById(part.segId);
              const before = seg ? segmentTokens(seg, part.layer).slice(part.range.from, part.range.to + 1).join(" ") : "";
              return text.split(/\s+/).filter(Boolean).join(" ") !== before;
            });
          if (edits.length === 0) {
            close(true);
            return;
          }
          setBusy(true);
          setError(null);
          onCorrectMany(edits)
            .then(() => close(true))
            .catch((err) => {
              setError(describeError(err, "No se pudieron guardar las correcciones. Probá de nuevo.").message);
              setBusy(false);
            });
        }}
      />
    );
  }

  const sel = mode.sel;
  const seg = segById(sel.segId);
  if (!seg) return null;
  const tokens = segmentTokens(seg, sel.layer);
  const picked = tokens.slice(sel.range.from, sel.range.to + 1);
  const count = picked.length;
  const wholeFragment = sel.range.from === 0 && sel.range.to === tokens.length - 1;
  const canSplit = sel.layer === "original";

  const run = async (task: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await task();
      close(true);
    } catch (err) {
      setError(describeError(err, fallback).message);
      setBusy(false);
    }
  };

  const keepSelection = (e: React.MouseEvent) => {
    // Pressing a button must not clear the selected words
    if ((e.target as HTMLElement).closest("button")) e.preventDefault();
  };

  const errorLine = error && (
    <p role="alert" className="mt-2 max-w-xs text-xs text-rose-800 dark:text-rose-300">
      {error}
    </p>
  );

  const panel = "rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900";

  if (mode.kind === "bar") {
    return (
      <div
        ref={boxRef}
        role="toolbar"
        aria-label="Acciones sobre el texto seleccionado"
        style={placeBelow(sel.rect, width)}
        onMouseDown={keepSelection}
        className={`${panel} flex items-center gap-1`}
      >
        <span className="px-1.5 text-xs tabular-nums text-slate-600 dark:text-slate-400">
          {count === 1 ? "1 palabra" : `${count} palabras`}
        </span>
        <button
          type="button"
          onClick={() => setMode({ kind: "correct", sel, text: picked.join(" ") })}
          className={`flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-slate-800 hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800 ${focusRing}`}
        >
          <IconPencil className="h-3.5 w-3.5" />
          Corregir
        </button>
        <button
          type="button"
          onClick={() => setMode({ kind: "assign", sel, newVoice: null })}
          className={`flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-slate-800 hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800 ${focusRing}`}
        >
          <IconUsers className="h-3.5 w-3.5" />
          Lo dice…
        </button>
      </div>
    );
  }

  if (mode.kind === "correct") {
    const empty = !mode.text.trim();
    return (
      <div
        ref={boxRef}
        role="dialog"
        aria-label="Corregir las palabras seleccionadas"
        style={placeBelow(sel.rect, Math.max(width, 320))}
        className={`${panel} w-80 max-w-[calc(100vw-16px)] p-2.5`}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (busy) return;
            if (mode.text.trim() === picked.join(" ")) {
              close(true);
              return;
            }
            void run(() => onCorrect(sel, mode.text), "No se pudo guardar la corrección. Probá de nuevo.");
          }}
        >
          <label htmlFor={`${uid}-fix`} className="text-xs font-medium text-slate-700 dark:text-slate-300">
            {count === 1 ? "Cambiar la palabra por" : `Cambiar estas ${count} palabras por`}
          </label>
          <input
            id={`${uid}-fix`}
            ref={inputRef}
            type="text"
            value={mode.text}
            disabled={busy}
            autoComplete="off"
            spellCheck
            onChange={(e) => setMode({ ...mode, text: e.target.value })}
            className={`${inputBase} mt-1 py-1.5 text-sm`}
          />
          {empty && (
            <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400">
              {wholeFragment
                ? "El fragmento no puede quedar vacío. Para sacarlo entero, abrilo con doble clic y usá «Quitar fragmento»."
                : "Al guardar vacío, estas palabras se borran del fragmento."}
            </p>
          )}
          {errorLine}
          <div className="mt-2 flex items-center justify-end gap-2">
            <span className="mr-auto text-xs text-slate-600 dark:text-slate-400">El resto del fragmento no cambia.</span>
            <button type="button" onClick={() => close(false)} className={btnSecondarySm}>
              Cancelar
            </button>
            <button type="submit" disabled={busy || (empty && wholeFragment)} className={`${btnPrimary} px-3 py-1.5 text-xs`}>
              {busy ? "Guardando…" : "Guardar"}
            </button>
          </div>
        </form>
      </div>
    );
  }

  // Lo dice…
  const others = speakers.filter((s) => !(wholeFragment && s.id === seg.speaker));
  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-label="Quién dice las palabras seleccionadas"
      style={placeBelow(sel.rect, Math.max(width, 260))}
      onMouseDown={keepSelection}
      className={`${panel} w-64 max-w-[calc(100vw-16px)]`}
    >
      {!canSplit ? (
        <p className="p-2 text-xs text-slate-700 dark:text-slate-300">
          Para cambiar quién lo dice, seleccioná las palabras en el texto en {originalLangName.toLowerCase()}: ahí están sus
          tiempos.
        </p>
      ) : (
        <>
          <p className="px-2 pb-1 pt-1 text-xs font-medium text-slate-700 dark:text-slate-300">
            {wholeFragment ? "Todo el fragmento lo dice" : `«${picked.join(" ")}» lo dice`}
          </p>
          <ul className="max-h-56 overflow-y-auto">
            {others.map((s) => {
              const current = s.id === seg.speaker;
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    disabled={busy || current}
                    onClick={() => void run(() => onAssign(sel, s.id), "No se pudo cambiar quién lo dice. Probá de nuevo.")}
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-slate-800 hover:bg-slate-100 disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent dark:text-slate-100 dark:hover:bg-slate-800 ${focusRing}`}
                  >
                    <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${s.dotClass}`} />
                    <span className="truncate">{s.label}</span>
                    {current && <span className="ml-auto text-xs text-slate-500 dark:text-slate-400">ya lo dice</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          {mode.newVoice === null ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => setMode({ ...mode, newVoice: "" })}
              className={`mt-1 flex w-full items-center gap-2 rounded-lg border-t border-slate-100 px-2 py-1.5 text-left text-sm text-indigo-700 hover:bg-slate-100 dark:border-slate-800 dark:text-indigo-300 dark:hover:bg-slate-800 ${focusRing}`}
            >
              <IconPlus className="h-3.5 w-3.5" />
              Nueva voz…
            </button>
          ) : (
            <form
              className="mt-1 flex items-center gap-1.5 border-t border-slate-100 p-1.5 dark:border-slate-800"
              onSubmit={(e) => {
                e.preventDefault();
                if (busy) return;
                const name = mode.newVoice ?? "";
                void run(async () => {
                  const id = await onCreateSpeaker(name);
                  await onAssign(sel, id);
                }, "No se pudo crear la voz. Probá de nuevo.");
              }}
            >
              <label htmlFor={`${uid}-voice`} className="sr-only">
                Nombre de la voz nueva
              </label>
              <input
                id={`${uid}-voice`}
                ref={inputRef}
                type="text"
                maxLength={80}
                autoComplete="off"
                placeholder="Nombre (opcional)"
                value={mode.newVoice}
                disabled={busy}
                onChange={(e) => setMode({ ...mode, newVoice: e.target.value })}
                className={`${inputBase} min-w-0 flex-1 py-1 text-sm`}
              />
              <button type="submit" disabled={busy} className={btnSecondarySm}>
                {busy ? "…" : "Crear"}
              </button>
            </form>
          )}
        </>
      )}
      {errorLine}
    </div>
  );
};

interface ManyFragmentsProps {
  mode: { kind: "many"; rect: DOMRect; parts: SelectionPart[] } | { kind: "correctMany"; rect: DOMRect; parts: SelectionPart[]; texts: string[] };
  boxRef: React.MutableRefObject<HTMLDivElement | null>;
  width: number;
  busy: boolean;
  error: string | null;
  segById: (id: number) => SegmentItem | null;
  speakers: SpeakerChoice[];
  onStart: () => void;
  onChange: (index: number, text: string) => void;
  onCancel: () => void;
  onSave: () => void;
}

function AutoTextarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [props.value]);
  return <textarea ref={ref} rows={1} {...props} />;
}

/** A selection across fragments: one field per fragment, so each keeps its voice and timings. */
const ManyFragments: React.FC<ManyFragmentsProps> = ({
  mode,
  boxRef,
  width,
  busy,
  error,
  segById,
  speakers,
  onStart,
  onChange,
  onCancel,
  onSave,
}) => {
  const uid = useId();
  const panel = "rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900";
  if (mode.kind === "many") {
    return (
      <div
        ref={boxRef}
        role="toolbar"
        aria-label="Acciones sobre el texto seleccionado"
        style={placeBelow(mode.rect, width)}
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest("button")) e.preventDefault();
        }}
        className={`${panel} flex items-center gap-1`}
      >
        <span className="px-1.5 text-xs tabular-nums text-slate-600 dark:text-slate-400">{mode.parts.length} fragmentos</span>
        <button
          type="button"
          onClick={onStart}
          className={`flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-slate-800 hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800 ${focusRing}`}
        >
          <IconPencil className="h-3.5 w-3.5" />
          Corregir
        </button>
      </div>
    );
  }

  const labelFor = (seg: SegmentItem) => speakers.find((sp) => sp.id === seg.speaker);
  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-label={`Corregir ${mode.parts.length} fragmentos`}
      style={{ ...placeBelow(mode.rect, Math.min(480, window.innerWidth - 16)), maxHeight: "min(70vh, 560px)" }}
      className={`${panel} flex w-[30rem] max-w-[calc(100vw-16px)] flex-col p-2.5`}
    >
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          onSave();
        }}
      >
        <p className="mb-2 text-xs text-slate-600 dark:text-slate-400">
          Cada fragmento conserva su voz y sus tiempos. Enter guarda todo · Mayús+Enter, salto de línea · Esc cancela.
        </p>
        <ol className="min-h-0 space-y-2.5 overflow-y-auto pr-1">
          {mode.parts.map((part, i) => {
            const seg = segById(part.segId);
            if (!seg) return null;
            const total = segmentTokens(seg, part.layer).length;
            const whole = part.range.from === 0 && part.range.to === total - 1;
            const who = labelFor(seg);
            const id = `${uid}-${part.segId}`;
            const empty = !mode.texts[i].trim();
            return (
              <li key={part.segId}>
                <label htmlFor={id} className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                  {who && <span aria-hidden="true" className={`h-2 w-2 rounded-full ${who.dotClass}`} />}
                  {who?.label ?? "Fragmento"}
                  <span className="font-mono font-normal text-slate-500 dark:text-slate-400">{formatClock(seg.start)}</span>
                  {!whole && <span className="font-normal text-slate-500 dark:text-slate-400">· solo lo seleccionado</span>}
                </label>
                <AutoTextarea
                  id={id}
                  value={mode.texts[i]}
                  disabled={busy}
                  spellCheck
                  onChange={(e) => onChange(i, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      onSave();
                    }
                  }}
                  aria-invalid={(empty && whole) || undefined}
                  className={`${inputBase} resize-none py-1.5 text-sm leading-6`}
                />
                {empty && (
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    {whole
                      ? "Un fragmento no puede quedar vacío: para sacarlo entero, abrilo con doble clic y usá «Quitar fragmento»."
                      : "Al guardar vacío, estas palabras se borran del fragmento."}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
        {error && (
          <p role="alert" className="mt-2 text-xs text-rose-800 dark:text-rose-300">
            {error}
          </p>
        )}
        <div className="mt-2.5 flex items-center justify-end gap-2">
          <button type="button" onClick={onCancel} className={btnSecondarySm}>
            Cancelar
          </button>
          <button
            type="submit"
            disabled={
              busy ||
              mode.parts.some((part, i) => {
                const seg = segById(part.segId);
                const total = seg ? segmentTokens(seg, part.layer).length : 0;
                return !mode.texts[i].trim() && part.range.from === 0 && part.range.to === total - 1;
              })
            }
            className={`${btnPrimary} px-3 py-1.5 text-xs`}
          >
            {busy ? "Guardando…" : "Guardar todo"}
          </button>
        </div>
      </form>
    </div>
  );
};
