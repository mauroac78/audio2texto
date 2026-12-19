import React, { useEffect, useId, useRef, useState } from "react";
import { Audio2TextClient, JobResult } from "../api/client";
import { describeError } from "../lib/errors";
import { languageName } from "../lib/format";
import { resolveSpeakerDisplayName } from "../lib/metrics";
import { btnPrimary, btnSecondary, focusRing } from "../lib/ui";
import { IconCheck, IconChevronDown, IconFlag, IconShield } from "./icons";
import { ExportFormat, getPreferredExportFormat, setPreferredExportFormat } from "./UploadPanel";

interface ExportMenuProps {
  client: Audio2TextClient;
  jobId: string;
  result: JobResult;
  /** Language the editor is showing: the export starts on the same one. */
  defaultVariant?: "original" | "translated";
  /** The editor shows both languages: the export has to pick one, so say it. */
  viewingBoth?: boolean;
  /** What the file will carry: hand corrections, fragments still to review, parts without translation. */
  summary?: ExportSummary;
  /** The transcript has a summary, which the Word document can start with. */
  hasSummary?: boolean;
  /** Close the panel and go to the first fragment still to review. */
  onReview?: () => void;
}

export interface ExportSummary {
  edited: number;
  toReview: number;
  untranslated: number;
}

const FORMATS: Array<{ fmt: ExportFormat; name: string; use: string }> = [
  { fmt: "txt", name: "Texto", use: "Para leer o pegar en un documento" },
  { fmt: "docx", name: "Documento de Word", use: "Con el minuto de cada parte, listo para mandar" },
  { fmt: "srt", name: "Subtítulos SRT", use: "Para reproductores y editores de video" },
  { fmt: "vtt", name: "Subtítulos VTT", use: "Para video en la web" },
  { fmt: "json", name: "Datos JSON", use: "Con tiempos por palabra, para otros programas" },
];

export function buildCopyText(
  result: JobResult,
  variant: "original" | "translated",
  includeSpeakers: boolean
): string {
  if (variant === "translated" && result.translated_full_text) {
    return result.translated_full_text;
  }
  if (!includeSpeakers || result.speakers.length === 0) {
    return result.full_text;
  }
  const groups: Array<{ speaker: string | null; parts: string[] }> = [];
  for (const seg of result.segments) {
    const prev = groups[groups.length - 1];
    if (prev && prev.speaker === seg.speaker) {
      prev.parts.push(seg.text.trim());
    } else {
      groups.push({ speaker: seg.speaker, parts: [seg.text.trim()] });
    }
  }
  return groups
    .map((g) => {
      const body = g.parts.filter(Boolean).join(" ");
      return g.speaker ? `[${resolveSpeakerDisplayName(g.speaker, result)}] ${body}` : body;
    })
    .filter(Boolean)
    .join("\n\n");
}

const sectionLabel = "mb-1.5 text-sm font-medium text-ink-800 dark:text-ink-200";

/** Export popover (a non-modal dialog: it holds form controls, not menu items). */
export const ExportMenu: React.FC<ExportMenuProps> = ({
  client,
  jobId,
  result,
  defaultVariant = "original",
  viewingBoth = false,
  summary,
  hasSummary = false,
  onReview,
}) => {
  const [open, setOpen] = useState(false);
  const [variant, setVariant] = useState<"original" | "translated">(defaultVariant);
  const [includeSpeakers, setIncludeSpeakers] = useState(true);
  const [includeSummary, setIncludeSummary] = useState(true);
  const [format, setFormat] = useState<ExportFormat>(() => getPreferredExportFormat());
  const [status, setStatus] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();

  const hasTranslation = Boolean(result.translated_full_text || result.translated_to);
  const hasSpeakers = result.speakers.length > 0;
  const originalName = languageName(result.detected_language) || "Original";
  const translatedName = languageName(result.translated_to) || "Traducción";

  useEffect(() => {
    if (open) setVariant(defaultVariant);
  }, [open, defaultVariant]);

  useEffect(() => {
    if (!open) return;
    // Start on the chosen format, not on the summary's "Ir a revisar" above it
    const panel = panelRef.current;
    (panel?.querySelector<HTMLElement>("input:checked") ?? panel?.querySelector<HTMLElement>("input, button"))?.focus();
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const effectiveVariant = hasTranslation ? variant : "original";
  const effectiveSpeakers = hasSpeakers ? includeSpeakers : false;
  const untranslated = effectiveVariant === "translated" ? summary?.untranslated ?? 0 : 0;

  const handleDownload = async () => {
    setBusy(true);
    setError(null);
    setStatus("");
    try {
      const { blob, filename } = await client.exportBlob(
        jobId,
        format,
        effectiveVariant,
        effectiveSpeakers,
        includeSummary
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setPreferredExportFormat(format);
      setStatus(`Descargado: ${filename}`);
    } catch (err) {
      setError(describeError(err, "No se pudo descargar el archivo. Probá de nuevo.").message);
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    setError(null);
    try {
      await navigator.clipboard.writeText(buildCopyText(result, effectiveVariant, effectiveSpeakers));
      setStatus("Texto copiado al portapapeles.");
    } catch {
      setError("El navegador no permitió copiar. Usá la descarga en Texto.");
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`${btnPrimary} py-1.5`}
      >
        Exportar
        <IconChevronDown className="h-3.5 w-3.5" />
      </button>

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-labelledby={titleId}
          className="absolute right-0 top-full z-40 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-ink-200 bg-white p-4 shadow-xl dark:border-ink-700 dark:bg-ink-900"
        >
          <h2 id={titleId} className="sr-only">
            Exportar transcripción
          </h2>

          {summary && (summary.edited > 0 || summary.toReview > 0 || untranslated > 0) && (
            <div className="mb-4 space-y-1 text-xs">
              {summary.edited > 0 && (
                <p className="flex items-center gap-1.5 text-ink-700 dark:text-ink-300">
                  <IconCheck className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  {summary.edited === 1 ? "Incluye tu corrección a mano." : `Incluye tus ${summary.edited} correcciones a mano.`}
                </p>
              )}
              {summary.toReview > 0 && (
                <p className="flex flex-wrap items-center gap-x-1.5 text-amber-900 dark:text-amber-200">
                  <IconFlag className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                  {summary.toReview === 1 ? "1 fragmento sigue para revisar." : `${summary.toReview} fragmentos siguen para revisar.`}
                  {onReview && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onReview();
                      }}
                      className={`rounded-sm font-medium underline underline-offset-2 hover:text-amber-950 dark:hover:text-amber-100 ${focusRing}`}
                    >
                      Ir a revisar
                    </button>
                  )}
                </p>
              )}
              {untranslated > 0 && (
                <p className="flex items-center gap-1.5 text-amber-900 dark:text-amber-200">
                  <IconFlag className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                  {untranslated === 1
                    ? "1 parte no tiene traducción y no va a aparecer."
                    : `${untranslated} partes no tienen traducción y no van a aparecer.`}
                </p>
              )}
            </div>
          )}

          {hasTranslation && (
            <fieldset className="mb-4">
              <legend className={sectionLabel}>Idioma</legend>
              {viewingBoth && (
                <p className="-mt-1 mb-1.5 text-xs text-ink-600 dark:text-ink-400">
                  Estás viendo los dos: el archivo lleva uno solo.
                </p>
              )}
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-ink-100 p-1 dark:bg-ink-800">
                {(["original", "translated"] as const).map((v) => (
                  <label
                    key={v}
                    className={`flex min-h-8 cursor-pointer items-center justify-center rounded-md px-2 py-1 text-sm font-medium transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-500 ${
                      variant === v
                        ? "bg-white text-ink-900 shadow-sm dark:bg-ink-950 dark:text-white"
                        : "text-ink-700 hover:text-ink-900 dark:text-ink-300 dark:hover:text-white"
                    }`}
                  >
                    <input
                      type="radio"
                      name={`${titleId}-variant`}
                      value={v}
                      checked={variant === v}
                      onChange={() => setVariant(v)}
                      className="sr-only"
                    />
                    {v === "original" ? originalName : translatedName}
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <fieldset className="mb-4">
            <legend className={sectionLabel}>Formato</legend>
            <div className="space-y-1">
              {FORMATS.map(({ fmt, name, use }) => (
                <label
                  key={fmt}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-500 ${
                    format === fmt
                      ? "border-brand-500 bg-brand-50 dark:border-brand-400 dark:bg-brand-500/10"
                      : "border-ink-200 hover:border-ink-300 dark:border-ink-700 dark:hover:border-ink-600"
                  }`}
                >
                  <input
                    type="radio"
                    name={`${titleId}-format`}
                    value={fmt}
                    checked={format === fmt}
                    onChange={() => setFormat(fmt)}
                    className="mt-1 h-4 w-4 border-ink-400 text-brand-600 focus:outline-none dark:border-ink-600"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-ink-900 dark:text-white">
                      {name} <span className="font-mono text-xs font-normal text-ink-600 dark:text-ink-400">.{fmt}</span>
                    </span>
                    <span className="block text-xs text-ink-600 dark:text-ink-400">{use}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {hasSummary && format === "docx" && (
            <label className="mb-2 flex items-center gap-2 text-sm text-ink-800 dark:text-ink-200">
              <input
                type="checkbox"
                checked={includeSummary}
                onChange={(e) => setIncludeSummary(e.target.checked)}
                className="h-4 w-4 rounded border-ink-400 text-brand-600 dark:border-ink-600"
              />
              Empezar con el resumen
            </label>
          )}

          {hasSpeakers && (
            <label className="mb-4 flex items-center gap-2 text-sm text-ink-800 dark:text-ink-200">
              <input
                type="checkbox"
                checked={includeSpeakers}
                onChange={(e) => setIncludeSpeakers(e.target.checked)}
                className="h-4 w-4 rounded border-ink-400 text-brand-600 dark:border-ink-600"
              />
              Incluir quién habla
            </label>
          )}

          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void handleDownload()} className={`${btnPrimary} flex-1`}>
              {busy ? "Preparando…" : "Descargar"}
            </button>
            <button type="button" onClick={() => void handleCopy()} className={btnSecondary}>
              Copiar texto
            </button>
          </div>

          <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-600 dark:text-ink-400">
            <IconShield className="h-3.5 w-3.5 shrink-0 text-brand-700 dark:text-brand-300" />
            Se genera en el servidor de Audio2text, sin pasar por otros servicios.
          </p>
          <p role="status" className="mt-1 min-h-5 text-xs text-ink-700 dark:text-ink-300">
            {status}
          </p>
          {error && (
            <p role="alert" className="text-sm text-rose-800 dark:text-rose-300">
              {error}
            </p>
          )}
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              triggerRef.current?.focus();
            }}
            className={`sr-only focus:not-sr-only focus:mt-2 focus:block focus:rounded-sm focus:text-sm focus:text-brand-700 ${focusRing}`}
          >
            Cerrar
          </button>
        </div>
      )}
    </div>
  );
};
