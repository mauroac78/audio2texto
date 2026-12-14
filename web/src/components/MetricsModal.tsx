import React, { useMemo, useRef } from "react";
import { JobDetail, JobResult } from "../api/client";
import {
  deviceLabel,
  formatClock,
  formatDateTime,
  formatMegabytes,
  formatNumber,
  formatProcessingSeconds,
  languageName,
  speedLabel,
  statusLabel,
} from "../lib/format";
import { computeRunMetrics } from "../lib/metrics";
import { translatorName } from "../lib/translators";
import { getSpeakerPalette } from "../lib/speakerColors";
import { btnSecondarySm } from "../lib/ui";
import { Dialog } from "./Dialog";

interface MetricsModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** null while loading: the dialog opens at once with placeholders. */
  detail: JobDetail | null;
  result: JobResult | null;
  /** Loading failed. */
  error?: string | null;
}

const card = "rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/70";
const cardLabel = "text-xs text-slate-600 dark:text-slate-400";
const cardFoot = "mt-0.5 text-xs text-slate-600 dark:text-slate-400";

function Skeleton() {
  return (
    <div aria-hidden="true" className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={`${card} h-[86px] animate-pulse`} />
        ))}
      </div>
      <div className={`${card} h-36 animate-pulse`} />
    </div>
  );
}

/** The technical name of each stage, for whoever wants it, without putting jargon in the label */
const STAGE_TECH: Record<string, string> = {
  extracting_audio: "Extracción de audio con FFmpeg",
  transcribing: "Reconocimiento de voz (ASR)",
  diarizing: "Diarización: quién habla en cada momento",
  translating: "Traducción automática",
};

const Body: React.FC<{ detail: JobDetail; result: JobResult | null }> = ({ detail, result }) => {
  const summary = useMemo(() => computeRunMetrics(detail, result), [detail, result]);
  const speed = speedLabel(summary.rtf);
  const lang = detail.detected_language;
  const facts: Array<[string, string]> = [
    ["Precisión (modelo)", detail.model_size || String(detail.options.model_size || "—")],
    ["Procesado en", `${deviceLabel(detail.device)}${detail.compute_type ? ` · ${detail.compute_type}` : ""}`],
    [
      "Idioma detectado",
      lang
        ? `${languageName(lang)}${detail.language_probability !== null ? ` (${Math.round(detail.language_probability * 100)} % de confianza)` : ""}`
        : "—",
    ],
    ["Tamaño del archivo", formatMegabytes(detail.file_size_bytes)],
  ];
  if (result?.translated_to && result.translation_backend) {
    facts.push(["Traductor", translatorName(result.translation_backend)]);
  }
  if (detail.enable_diarization) {
    facts.push(["Modelo de hablantes", detail.diarization_model || String(detail.options.diarization_model || "pyannote")]);
  }
  if (detail.started_at) facts.push(["Inicio", formatDateTime(detail.started_at)]);
  if (detail.completed_at) facts.push(["Fin", formatDateTime(detail.completed_at)]);

  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className={card}>
          <p className={cardLabel}>Duración</p>
          <p className="mt-1 text-xl font-bold tabular-nums text-slate-900 dark:text-white">
            {formatClock(summary.durationSeconds)}
          </p>
          <p className={cardFoot}>{detail.media_type === "video" ? "Video" : "Audio"}</p>
        </div>

        <div className={card}>
          <p className={cardLabel}>Tiempo de proceso</p>
          <p className="mt-1 text-xl font-bold tabular-nums text-indigo-700 dark:text-indigo-300">
            {formatProcessingSeconds(summary.totalProcessingSeconds)}
          </p>
          <p className={cardFoot} title={summary.rtf !== null ? `Factor de tiempo real (RTF): ${summary.rtf}` : undefined}>
            {speed ?? "—"}
          </p>
        </div>

        <div className={card}>
          <p className={cardLabel}>Palabras</p>
          <p className="mt-1 text-xl font-bold tabular-nums text-slate-900 dark:text-white">
            {formatNumber(summary.wordCount)}
          </p>
          <p className={cardFoot}>
            {summary.segmentCount} {summary.segmentCount === 1 ? "fragmento" : "fragmentos"}
            {summary.wordsPerMinute !== null ? ` · ${summary.wordsPerMinute} por minuto` : ""}
          </p>
        </div>

        <div className={card}>
          <p className={cardLabel}>Hablantes</p>
          <p className="mt-1 text-xl font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
            {summary.speakerCount}
          </p>
          <p className={cardFoot}>{summary.speakerCount > 0 ? "Voces separadas" : "Sin separar voces"}</p>
        </div>
      </div>

      <section className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/50">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Tiempos por etapa</h3>
          {summary.modelLoadSeconds !== null && (
            <span className="text-xs text-slate-600 dark:text-slate-400">
              <span title="Tiempo de cargar el modelo en memoria antes de empezar">Preparar el modelo:</span>{" "}
              <strong className="text-slate-800 dark:text-slate-200">
                {formatProcessingSeconds(summary.modelLoadSeconds)}
              </strong>
            </span>
          )}
        </div>

        {summary.stages.length > 0 ? (
          <ul className="mt-3 space-y-2.5">
            {summary.stages.map((st) => (
              <li key={st.key}>
                <div className="flex justify-between text-xs text-slate-700 dark:text-slate-300">
                  <span title={STAGE_TECH[st.key]}>{st.label}</span>
                  <span className="tabular-nums">
                    {formatProcessingSeconds(st.seconds)} ({st.pct} %)
                  </span>
                </div>
                <div aria-hidden="true" className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                  <div
                    className="h-full rounded-full bg-indigo-600 dark:bg-indigo-400"
                    style={{ width: `${Math.max(2, Math.min(100, st.pct))}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
            Se reutilizó un resultado anterior: no hubo tiempos nuevos de procesamiento.
          </p>
        )}

        {summary.reusedLayers.length > 0 && (
          <p className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200">
            Se reutilizó: <strong>{summary.reusedLayers.join(", ")}</strong>
            {summary.savedSecondsEstimate !== null &&
              ` (ahorro estimado: ${formatProcessingSeconds(summary.savedSecondsEstimate)})`}
          </p>
        )}
      </section>

      {summary.speakerStats.length > 0 && (
        <section className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/50">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Por hablante</h3>
          <div className="mt-2.5 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th scope="col" className="py-1.5 pr-3 font-medium">Hablante</th>
                  <th scope="col" className="py-1.5 pr-3 font-medium">Tiempo hablado</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-medium">Palabras</th>
                  <th scope="col" className="py-1.5 text-right font-medium">Fragmentos</th>
                </tr>
              </thead>
              <tbody>
                {summary.speakerStats.map((spk) => (
                  <tr key={spk.id} className="border-b border-slate-100 text-slate-800 last:border-0 dark:border-slate-800/50 dark:text-slate-200">
                    <th scope="row" className="py-1.5 pr-3 text-left font-medium">
                      <span
                        aria-hidden="true"
                        className={`mr-2 inline-block h-2.5 w-2.5 rounded-full align-middle ${getSpeakerPalette(spk.id).dotClass}`}
                      />
                      <span className={getSpeakerPalette(spk.id).textClass}>{spk.displayName}</span>
                    </th>
                    <td className="py-1.5 pr-3 tabular-nums">
                      {formatClock(spk.speechSeconds)} ({spk.speechPct} %)
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{formatNumber(spk.wordCount)}</td>
                    <td className="py-1.5 text-right tabular-nums">{spk.segmentCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/40">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Detalles técnicos</h3>
        <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-slate-600 dark:text-slate-400">{k}</dt>
              <dd className="font-medium text-slate-900 dark:text-slate-100">{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
};

export const MetricsModal: React.FC<MetricsModalProps> = ({ isOpen, onClose, detail, result, error }) => {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      labelledBy="metrics-modal-title"
      initialFocusRef={closeRef}
      panelClassName="w-full max-w-3xl p-6"
    >
      <div className="mb-4 flex items-start justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800">
        <div className="min-w-0">
          <h2 id="metrics-modal-title" className="text-lg font-semibold text-slate-900 dark:text-white">
            Métricas de procesamiento
          </h2>
          <p className="mt-0.5 truncate text-sm text-slate-600 dark:text-slate-400">
            {detail ? (
              <>
                {detail.original_filename} · {statusLabel(detail.status)}
              </>
            ) : error ? (
              "No se pudieron cargar"
            ) : (
              "Cargando…"
            )}
          </p>
        </div>
        <button ref={closeRef} type="button" onClick={onClose} className={btnSecondarySm}>
          Cerrar
        </button>
      </div>
      <div aria-busy={!detail && !error}>
        {detail ? (
          <Body detail={detail} result={result} />
        ) : error ? (
          <p role="alert" className="text-sm text-rose-800 dark:text-rose-200">
            {error}
          </p>
        ) : (
          <Skeleton />
        )}
      </div>
    </Dialog>
  );
};
