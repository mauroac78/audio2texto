import React, { useEffect, useMemo } from "react";
import { JobDetail, JobResult } from "../api/client";
import { computeRunMetrics } from "../lib/metrics";
import { getSpeakerPalette } from "../lib/speakerColors";

interface MetricsModalProps {
  isOpen: boolean;
  onClose: () => void;
  detail: JobDetail;
  result: JobResult | null;
}

function formatTs(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

function formatDurationSec(seconds: number): string {
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  if (seconds < 60) return `${seconds.toFixed(2)} s`;
  return `${formatTs(seconds)} (${seconds.toFixed(1)} s)`;
}

export const MetricsModal: React.FC<MetricsModalProps> = ({
  isOpen,
  onClose,
  detail,
  result,
}) => {
  const summary = useMemo(() => computeRunMetrics(detail, result), [detail, result]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="metrics-modal-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm dark:bg-slate-950/80"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <h2 id="metrics-modal-title" className="text-lg font-semibold text-slate-900 dark:text-white">
              Métricas de procesamiento
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {detail.original_filename} · Estado:{" "}
              <strong className="text-slate-700 dark:text-slate-200">{detail.status}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Cerrar
          </button>
        </div>

        {/* KPI Cards */}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 p-3">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Duración del audio</p>
            <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
              {formatTs(summary.durationSeconds)}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {detail.media_type === "video" ? "Video" : "Audio"}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 p-3">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Tiempo de proceso</p>
            <p className="mt-1 text-xl font-bold text-indigo-600 dark:text-indigo-300">
              {summary.totalProcessingSeconds.toFixed(2)}s
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              RTF {summary.rtf !== null ? summary.rtf : "-"}
              {summary.speedupFactor !== null ? ` · ${summary.speedupFactor}x` : ""}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 p-3">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Cantidad de palabras</p>
            <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
              {summary.wordCount.toLocaleString()}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {summary.segmentCount} seg.
              {summary.wordsPerMinute !== null ? ` · ${summary.wordsPerMinute} PPM` : ""}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 p-3">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Cantidad de hablantes</p>
            <p className="mt-1 text-xl font-bold text-emerald-700 dark:text-emerald-300">
              {summary.speakerCount}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {summary.speakerCount > 0 ? "Diarización activa" : "Sin diarización"}
            </p>
          </div>
        </div>

        {/* Stage breakdown */}
        <div className="mt-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Tiempos por etapa</h3>
            {summary.modelLoadSeconds !== null && (
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Carga de modelo:{" "}
                <strong className="text-slate-700 dark:text-slate-200">{summary.modelLoadSeconds}s</strong>
              </span>
            )}
          </div>

          {summary.stages.length > 0 ? (
            <div className="mt-3 space-y-2.5">
              {summary.stages.map((st) => (
                <div key={st.key}>
                  <div className="flex justify-between text-xs text-slate-600 dark:text-slate-300">
                    <span>{st.label}</span>
                    <span className="font-mono">
                      {formatDurationSec(st.seconds)} ({st.pct}%)
                    </span>
                  </div>
                  <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <div
                      className="h-full rounded-full bg-indigo-500"
                      style={{ width: `${Math.max(2, Math.min(100, st.pct))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              Resultado servido desde caché sin tiempos nuevos de cómputo.
            </p>
          )}

          {summary.reusedLayers.length > 0 && (
            <p className="mt-3 rounded-lg border border-emerald-300 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-1.5 text-xs text-emerald-800 dark:text-emerald-200">
              Capas reutilizadas: <strong>{summary.reusedLayers.join(", ")}</strong>
              {summary.savedSecondsEstimate !== null &&
                ` (ahorro estimado: ${Math.round(summary.savedSecondsEstimate)} s)`}
            </p>
          )}
        </div>

        {/* Speakers breakdown */}
        {summary.speakerStats.length > 0 && (
          <div className="mt-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Detalle por hablante</h3>
            <div className="mt-2.5 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-1.5 pr-3">Hablante</th>
                    <th className="py-1.5 pr-3">Tiempo hablado</th>
                    <th className="py-1.5 pr-3">Palabras</th>
                    <th className="py-1.5">Segmentos</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.speakerStats.map((spk) => (
                    <tr key={spk.id} className="border-b border-slate-100 dark:border-slate-800/50 text-slate-700 dark:text-slate-200">
                      <td className="py-1.5 pr-3 font-medium">
                        <span
                          className={`mr-2 inline-block h-2.5 w-2.5 rounded-full align-middle ${getSpeakerPalette(spk.id).dotClass}`}
                        />
                        <span className={getSpeakerPalette(spk.id).textClass}>{spk.displayName}</span>
                        {spk.displayName !== spk.id && (
                          <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                            ({spk.id})
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 pr-3 font-mono">
                        {formatTs(spk.speechSeconds)} ({spk.speechPct}%)
                      </td>
                      <td className="py-1.5 pr-3 font-mono">{spk.wordCount}</td>
                      <td className="py-1.5 font-mono">{spk.segmentCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Technical run info */}
        <div className="mt-5 grid grid-cols-1 gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 p-4 text-xs text-slate-600 dark:text-slate-300 sm:grid-cols-2">
          <div>
            <span className="text-slate-500">Modelo:</span>{" "}
            <strong className="text-indigo-600 dark:text-indigo-300">
              {detail.model_size || String(detail.options.model_size || "-")}
            </strong>
          </div>
          <div>
            <span className="text-slate-500">Hardware:</span>{" "}
            <strong>
              {detail.device || "-"}
              {detail.compute_type ? ` (${detail.compute_type})` : ""}
            </strong>
          </div>
          <div>
            <span className="text-slate-500">Idioma detectado:</span>{" "}
            <strong>
              {detail.detected_language || "-"}
              {detail.language_probability !== null
                ? ` (${Math.round(detail.language_probability * 100)}%)`
                : ""}
            </strong>
          </div>
          <div>
            <span className="text-slate-500">Tamaño archivo:</span>{" "}
            <strong>{(detail.file_size_bytes / (1024 * 1024)).toFixed(2)} MB</strong>
          </div>
          {detail.enable_diarization && (
            <div>
              <span className="text-slate-500">Diarización:</span>{" "}
              <strong>
                {detail.diarization_model || String(detail.options.diarization_model || "pyannote")}
              </strong>
            </div>
          )}
          {detail.started_at && (
            <div>
              <span className="text-slate-500">Inicio:</span>{" "}
              <span>{new Date(detail.started_at).toLocaleString()}</span>
            </div>
          )}
          {detail.completed_at && (
            <div>
              <span className="text-slate-500">Fin:</span>{" "}
              <span>{new Date(detail.completed_at).toLocaleString()}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
