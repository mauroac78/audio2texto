import React, { useEffect, useRef, useState } from "react";
import { formatClock, formatDateTime } from "../lib/format";
import { summaryAsText, SummaryState } from "../lib/summary";
import { btnPrimary, btnSecondarySm, focusRing } from "../lib/ui";
import { IconAlert, IconCheck, IconCopy, IconRefresh, IconSparkles } from "./icons";
import { Wave } from "./Wave";

interface SummaryPanelProps {
  state: SummaryState;
  /** Who writes it: the text is sent there. */
  provider: string;
  title: string;
  onGenerate: (force: boolean) => void;
  onReload: () => void;
  /** Plays from that second; without it (no audio kept) the minutes are plain text. */
  onSeek?: (time: number) => void;
}

/** The minute where something is said: a button that plays it. Summaries of before had none. */
const Minute: React.FC<{ start: number | null; onSeek?: (time: number) => void }> = ({ start, onSeek }) => {
  if (start === null) return null;
  const clock = formatClock(start);
  if (!onSeek) return <span className="mr-2 text-sm tabular-nums text-ink-600 dark:text-ink-400">{clock}</span>;
  return (
    <button
      type="button"
      onClick={() => onSeek(start)}
      title="Escuchar desde acá"
      aria-label={`Escuchar desde ${clock}`}
      className={`mr-2 rounded px-1 py-0.5 text-sm font-semibold tabular-nums text-brand-700 underline decoration-brand-300 underline-offset-4 transition-colors hover:bg-brand-50 hover:decoration-brand-600 dark:text-brand-300 dark:decoration-brand-500/60 dark:hover:bg-brand-500/15 ${focusRing}`}
    >
      {clock}
    </button>
  );
};

const heading = "text-base font-semibold text-ink-900 dark:text-white";
const bodyText = "text-[15px] leading-relaxed text-ink-800 dark:text-ink-100";

export const SummaryPanel: React.FC<SummaryPanelProps> = ({ state, provider, title, onGenerate, onReload, onSeek }) => {
  const { loaded, summary, stale, generating, error, loadFailed } = state;
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  // The button that was pressed goes away: keyboard and screen reader continue at the summary,
  // unless the person has moved on to something else (the search box, the player)
  const wasGenerating = useRef(generating);
  useEffect(() => {
    const focusLost = !document.activeElement || document.activeElement === document.body;
    if (wasGenerating.current && !generating && summary && !error && focusLost) headingRef.current?.focus();
    wasGenerating.current = generating;
  }, [generating, summary, error]);

  useEffect(() => setCopied(null), [summary]);

  const copy = async () => {
    if (!summary) return;
    try {
      await navigator.clipboard.writeText(summaryAsText(summary, title));
      setCopied("ok");
    } catch {
      setCopied("failed");
    }
  };

  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      <section aria-labelledby="summary-heading" aria-busy={generating} className="mx-auto max-w-4xl px-6 py-6">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="min-w-0">
            <h2
              id="summary-heading"
              ref={headingRef}
              tabIndex={-1}
              className="flex items-center gap-2 text-lg font-semibold text-ink-900 outline-none dark:text-white"
            >
              <IconSparkles className="h-5 w-5 text-brand-600 dark:text-brand-300" />
              Resumen
            </h2>
            {summary && (
              <p className="mt-1 text-sm text-ink-600 dark:text-ink-400">
                Escrito por {summary.provider ?? provider} · {formatDateTime(summary.created_at)} · Puede tener errores:
                ante la duda, mirá el texto.
              </p>
            )}
          </div>
          {summary && !generating && (
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => void copy()} className={btnSecondarySm}>
                {copied === "ok" ? <IconCheck className="h-3.5 w-3.5" /> : <IconCopy className="h-3.5 w-3.5" />}
                {copied === "ok" ? "Copiado" : "Copiar"}
              </button>
              {!stale && (
                <button
                  type="button"
                  onClick={() => onGenerate(true)}
                  title={`Vuelve a mandar el texto a ${provider} y reemplaza este resumen`}
                  className={btnSecondarySm}
                >
                  <IconRefresh className="h-3.5 w-3.5" />
                  Rehacer
                </button>
              )}
            </div>
          )}
        </div>

        <div aria-live="polite">
          {copied === "ok" && <span className="sr-only">Resumen copiado al portapapeles.</span>}
          {copied === "failed" && (
            <p className="mt-3 text-sm text-rose-700 dark:text-rose-300">
              El navegador no permitió copiar. Seleccioná el texto y copialo con Ctrl+C.
            </p>
          )}
          {generating && (
            <div className="mt-4 flex items-center gap-3 text-sm text-ink-700 dark:text-ink-300">
              <Wave animated className="h-5 w-14 shrink-0" />
              <span>Haciendo el resumen. Suele tardar menos de un minuto; podés volver al texto mientras tanto.</span>
            </div>
          )}
          {stale && summary && !generating && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100">
              <span>La transcripción cambió después de este resumen.</span>
              <button type="button" onClick={() => onGenerate(false)} className={btnSecondarySm}>
                <IconRefresh className="h-3.5 w-3.5" />
                Actualizar el resumen
              </button>
            </div>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-100"
          >
            <p className="flex items-start gap-2">
              <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
              {error.message}
            </p>
            {error.detail && (
              <details className="ml-6 mt-1.5 text-xs">
                <summary className={`w-fit cursor-pointer rounded ${focusRing}`}>Detalle técnico</summary>
                <p className="mt-1 break-words font-mono">{error.detail}</p>
              </details>
            )}
            {loadFailed && (
              <button type="button" onClick={onReload} className={`${btnSecondarySm} ml-6 mt-3`}>
                Reintentar
              </button>
            )}
          </div>
        )}

        {!loaded && !error && !generating && (
          <p role="status" className="mt-4 text-sm text-ink-600 dark:text-ink-400">
            Cargando…
          </p>
        )}

        {loaded && !summary && !generating && (
          <div className="mt-4 max-w-prose space-y-4">
            <p className={bodyText}>
              Un párrafo con lo importante, los puntos principales y las tareas o acuerdos, cada uno con su minuto para
              escucharlo. Siempre en español, aunque la grabación esté en otro idioma.
            </p>
            <button type="button" onClick={() => onGenerate(false)} className={btnPrimary}>
              <IconSparkles className="h-4 w-4" />
              Resumir
            </button>
            <p className="text-sm text-ink-600 dark:text-ink-400">
              Al tocar «Resumir», el texto de esta transcripción se manda a {provider}. El audio no se manda.
            </p>
          </div>
        )}

        {summary && (
          <div className={`mt-5 max-w-prose ${generating ? "opacity-60" : ""}`}>
            <p className={bodyText}>{summary.overview}</p>

            {summary.points.length > 0 && (
              <>
                <h3 className={`${heading} mt-7`}>Puntos principales</h3>
                <ul className={`mt-2.5 list-disc space-y-2 pl-5 marker:text-brand-500 ${bodyText}`}>
                  {summary.points.map((p, i) => (
                    <li key={i}>
                      <Minute start={p.start} onSeek={onSeek} />
                      {p.text}
                    </li>
                  ))}
                </ul>
              </>
            )}

            <h3 className={`${heading} mt-7`}>Tareas y acuerdos</h3>
            {summary.actions.length > 0 ? (
              <ul className={`mt-2.5 list-disc space-y-2.5 pl-5 marker:text-brand-500 ${bodyText}`}>
                {summary.actions.map((a, i) => {
                  const extra = [a.owner, a.due].filter(Boolean).join(" · ");
                  return (
                    <li key={i}>
                      <Minute start={a.start} onSeek={onSeek} />
                      {a.text}
                      {extra && <span className="block text-sm text-ink-600 dark:text-ink-400">{extra}</span>}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-ink-600 dark:text-ink-400">No se mencionan tareas ni acuerdos.</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
