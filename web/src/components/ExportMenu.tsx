import React, { useEffect, useRef, useState } from "react";
import { Audio2TextClient, JobResult } from "../api/client";
import { resolveSpeakerDisplayName } from "../lib/metrics";
import { IconChevronDown } from "./icons";
import { ExportFormat } from "./UploadPanel";

interface ExportMenuProps {
  client: Audio2TextClient;
  jobId: string;
  result: JobResult;
  preferredExportFormat: ExportFormat;
}

const FORMATS: ExportFormat[] = ["txt", "srt", "vtt", "json"];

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

export const ExportMenu: React.FC<ExportMenuProps> = ({
  client,
  jobId,
  result,
  preferredExportFormat,
}) => {
  const [open, setOpen] = useState(false);
  const [variant, setVariant] = useState<"original" | "translated">("original");
  const [includeSpeakers, setIncludeSpeakers] = useState(true);
  const [copied, setCopied] = useState(false);
  const [busyFmt, setBusyFmt] = useState<ExportFormat | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const hasTranslation = Boolean(result.translated_full_text || result.translated_to);
  const hasSpeakers = result.speakers.length > 0;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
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

  const handleDownload = async (fmt: ExportFormat) => {
    setBusyFmt(fmt);
    setError(null);
    try {
      const { blob, filename } = await client.exportBlob(
        jobId,
        fmt,
        effectiveVariant,
        effectiveSpeakers
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError("No se pudo exportar el archivo.");
    } finally {
      setBusyFmt(null);
    }
  };

  const handleCopy = async () => {
    setError(null);
    try {
      await navigator.clipboard.writeText(
        buildCopyText(result, effectiveVariant, effectiveSpeakers)
      );
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("El navegador no permitió copiar al portapapeles.");
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
      >
        Exportar
        <IconChevronDown className="h-3.5 w-3.5" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-40 mt-2 w-72 rounded-xl border border-slate-200 bg-white p-3.5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
        >
          {hasTranslation && (
            <div className="mb-3">
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Idioma a exportar
              </p>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
                {(["original", "translated"] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setVariant(v)}
                    className={`rounded-md px-2 py-1 text-xs font-medium transition ${
                      variant === v
                        ? "bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white"
                        : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                    }`}
                  >
                    {v === "original" ? "Original" : `Traducido (${result.translated_to || "?"})`}
                  </button>
                ))}
              </div>
            </div>
          )}

          {hasSpeakers && (
            <label className="mb-3 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={includeSpeakers}
                onChange={(e) => setIncludeSpeakers(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-600"
              />
              Incluir nombres de hablantes
            </label>
          )}

          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Descargar
          </p>
          <div className="grid grid-cols-4 gap-1.5">
            {FORMATS.map((fmt) => (
              <button
                key={fmt}
                type="button"
                disabled={busyFmt !== null}
                onClick={() => void handleDownload(fmt)}
                className={`rounded-md px-2 py-1.5 text-xs font-semibold uppercase transition disabled:opacity-50 ${
                  fmt === preferredExportFormat
                    ? "bg-indigo-600 text-white hover:bg-indigo-500"
                    : "border border-slate-200 text-slate-700 hover:border-indigo-400 dark:border-slate-700 dark:text-slate-200"
                }`}
              >
                {busyFmt === fmt ? "…" : `.${fmt}`}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="mt-3 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {copied ? "¡Copiado!" : "Copiar texto al portapapeles"}
          </button>

          {error && <p className="mt-2 text-xs text-rose-600 dark:text-rose-300">{error}</p>}
        </div>
      )}
    </div>
  );
};
