import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ApiClientError, SegmentChanges, SegmentItem } from "../api/client";
import { describeError } from "../lib/errors";
import { formatClock } from "../lib/format";
import { btnPrimary, btnSecondarySm, focusRing, hintText, inputBase } from "../lib/ui";
import { IconPlay, IconTrash } from "./icons";

export interface SpeakerChoice {
  id: string;
  label: string;
  dotClass: string;
}

interface SegmentEditorProps {
  segment: SegmentItem;
  /** Which texts are editable: the ones the reader is looking at. */
  showOriginal: boolean;
  showTranslation: boolean;
  originalLabel: string;
  translationLabel: string;
  translationLang?: string;
  speakers: SpeakerChoice[];
  canListen: boolean;
  onListen: () => void;
  onSave: (changes: SegmentChanges) => Promise<void>;
  onDiscard: () => Promise<void>;
  onCancel: () => void;
  /** Side by side when both texts show and there is room. */
  sideBySide?: boolean;
}

const MAX_CHARS = 2000;

const normalize = (s: string | null | undefined) => (s ?? "").split(/\s+/).filter(Boolean).join(" ");

/** Builds only the fields that really changed, so an untouched form sends nothing. */
export function diffSegment(
  segment: SegmentItem,
  draft: { text: string; translated: string; speaker: string | null }
): SegmentChanges {
  const changes: SegmentChanges = {};
  if (normalize(draft.text) !== normalize(segment.text)) changes.text = draft.text;
  if (segment.translated_text !== null && normalize(draft.translated) !== normalize(segment.translated_text)) {
    changes.translated_text = draft.translated;
  }
  if (draft.speaker && draft.speaker !== segment.speaker) changes.speaker = draft.speaker;
  return changes;
}

function useAutoHeight(ref: React.RefObject<HTMLTextAreaElement>, value: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [ref, value]);
}

export const SegmentEditor: React.FC<SegmentEditorProps> = ({
  segment,
  showOriginal,
  showTranslation,
  originalLabel,
  translationLabel,
  translationLang,
  speakers,
  canListen,
  onListen,
  onSave,
  onDiscard,
  onCancel,
  sideBySide = false,
}) => {
  const uid = useId();
  const [text, setText] = useState(normalize(segment.text));
  const [translated, setTranslated] = useState(normalize(segment.translated_text));
  const [speaker, setSpeaker] = useState<string | null>(segment.speaker);
  const [busy, setBusy] = useState<"save" | "discard" | null>(null);
  const [error, setError] = useState<{ message: string; detail: string | null; conflict: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const trRef = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useAutoHeight(textRef, text);
  useAutoHeight(trRef, translated);

  const hasTranslation = segment.translated_text !== null;
  const editOriginal = showOriginal || !hasTranslation;
  const editTranslation = hasTranslation && showTranslation;

  useEffect(() => {
    const el = editOriginal ? textRef.current : trRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    boxRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    el.setSelectionRange(el.value.length, el.value.length);
    // Only when opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changes = diffSegment(segment, { text, translated, speaker });
  const dirty = Object.keys(changes).length > 0;
  const emptyText = editOriginal && !normalize(text);
  const emptyTranslation = editTranslation && !normalize(translated);
  const tooLong = text.length > MAX_CHARS || translated.length > MAX_CHARS;
  const invalid = emptyText || emptyTranslation || tooLong;
  const translationStale = hasTranslation && !editTranslation && changes.text !== undefined;

  const run = async (kind: "save" | "discard") => {
    if (busy) return;
    if (kind === "save" && (!dirty || invalid)) {
      if (!dirty) onCancel();
      return;
    }
    setBusy(kind);
    setError(null);
    try {
      if (kind === "save") await onSave(changes);
      else await onDiscard();
    } catch (err) {
      const friendly = describeError(err, "No se pudo guardar la corrección. Probá de nuevo.");
      setError({ ...friendly, conflict: err instanceof ApiClientError && err.code === "RESULT_CONFLICT" });
      setBusy(null);
    }
  };

  const onFieldKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void run("save");
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) onCancel();
    }
  };

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText([text, editTranslation ? translated : ""].filter(Boolean).join("\n\n"));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const field = (
    id: string,
    label: string,
    value: string,
    set: (v: string) => void,
    ref: React.RefObject<HTMLTextAreaElement>,
    lang?: string,
    empty?: boolean
  ) => (
    <div className="min-w-0 flex-1">
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
        {label}
      </label>
      <textarea
        id={id}
        ref={ref}
        lang={lang}
        rows={2}
        value={value}
        disabled={busy !== null}
        onChange={(e) => set(e.target.value)}
        onKeyDown={onFieldKey}
        aria-invalid={empty || undefined}
        aria-describedby={`${uid}-keys${empty ? ` ${id}-empty` : ""}`}
        className={`${inputBase} resize-none py-2 text-base leading-7`}
      />
      {empty && (
        <p id={`${id}-empty`} className="mt-1 text-xs text-rose-700 dark:text-rose-300">
          No puede quedar vacío. Si el fragmento no corresponde al audio, usá “Quitar fragmento”.
        </p>
      )}
    </div>
  );

  return (
    <div
      ref={boxRef}
      role="group"
      aria-label={`Corregir el fragmento de ${formatClock(segment.start)}`}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="my-2 rounded-xl border border-indigo-300 bg-white p-3 shadow-sm dark:border-indigo-500/50 dark:bg-slate-900"
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-slate-600 dark:text-slate-400">
          {formatClock(segment.start)} – {formatClock(segment.end)}
        </span>
        {speakers.length > 0 && (
          <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
            <span>Habla</span>
            <select
              value={speaker ?? ""}
              disabled={busy !== null}
              onChange={(e) => setSpeaker(e.target.value || null)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  onCancel();
                }
              }}
              className={`${inputBase} w-auto py-1 pr-8 text-sm`}
            >
              {speakers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {canListen && (
          <button type="button" onClick={onListen} className={`${btnSecondarySm} ml-auto`}>
            <IconPlay className="h-3.5 w-3.5" />
            Escuchar el fragmento
          </button>
        )}
      </div>

      <div className={sideBySide && editOriginal && editTranslation ? "flex flex-col gap-3 lg:flex-row" : "flex flex-col gap-3"}>
        {editOriginal && field(`${uid}-text`, originalLabel, text, setText, textRef, undefined, emptyText)}
        {editTranslation &&
          field(`${uid}-tr`, translationLabel, translated, setTranslated, trRef, translationLang, emptyTranslation)}
      </div>

      {translationStale && (
        <p className="mt-2 text-xs text-amber-900 dark:text-amber-200">
          La traducción no se actualiza sola: elegí “Ambos” para corregirla también.
        </p>
      )}
      {tooLong && (
        <p className="mt-2 text-xs text-rose-700 dark:text-rose-300">Cada texto puede tener hasta {MAX_CHARS} caracteres.</p>
      )}

      {error && (
        <div role="alert" className="mt-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200">
          <p>{error.message}</p>
          {error.conflict && (
            <button type="button" onClick={() => void copyDraft()} className={`${btnSecondarySm} mt-2`}>
              {copied ? "Copiado" : "Copiar mi corrección"}
            </button>
          )}
          {error.detail && !error.conflict && (
            <details className="mt-1 text-xs">
              <summary className={`cursor-pointer rounded-sm ${focusRing}`}>Detalle técnico</summary>
              <p className="mt-1 break-all font-mono">{error.detail}</p>
            </details>
          )}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void run("save")}
          disabled={busy !== null || invalid}
          className={`${btnPrimary} min-h-9 px-3 py-1.5 text-sm disabled:opacity-50`}
        >
          {busy === "save" ? "Guardando…" : error && !error.conflict ? "Reintentar" : "Guardar"}
        </button>
        <button type="button" onClick={onCancel} disabled={busy !== null} className={btnSecondarySm}>
          Cancelar
        </button>
        <span id={`${uid}-keys`} className={`${hintText} hidden sm:inline`}>
          Enter guarda · Esc cancela · Mayús+Enter, salto de línea
        </span>
        <button
          type="button"
          onClick={() => void run("discard")}
          disabled={busy !== null}
          title="El fragmento no corresponde al audio: se oculta de la lectura y de las exportaciones"
          className={`ml-auto inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-950/40 ${focusRing}`}
        >
          <IconTrash className="h-4 w-4" />
          {busy === "discard" ? "Quitando…" : "Quitar fragmento"}
        </button>
      </div>
    </div>
  );
};
