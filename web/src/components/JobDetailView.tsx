import React, { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ApiClientError,
  Audio2TextClient,
  JobDetail,
  JobResult,
  SegmentItem,
} from "../api/client";
import { ExportFormat } from "./UploadPanel";

interface JobDetailViewProps {
  client: Audio2TextClient;
  jobId: string | null;
  preferredExportFormat: ExportFormat;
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

export const JobDetailView: React.FC<JobDetailViewProps> = ({
  client,
  jobId,
  preferredExportFormat,
}) => {
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [result, setResult] = useState<JobResult | null>(null);
  const [tab, setTab] = useState<"text" | "segments" | "translation">("segments");
  const [query, setQuery] = useState("");
  const [includeSpeakers, setIncludeSpeakers] = useState(true);
  const [exportVariant, setExportVariant] = useState<"original" | "translated">("original");
  const [copied, setCopied] = useState(false);
  const [playbackUrl, setPlaybackUrl] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const scrollParentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setResult(null);
    setDetail(null);
    setError(null);
    setQuery("");
    if (!jobId) return;

    let cancelled = false;
    let timer: number | undefined;

    const load = async () => {
      try {
        const d = await client.getJob(jobId);
        if (cancelled) return;
        setDetail(d);
        if (d.status === "completed") {
          const res = await client.getJobResult(jobId, false);
          if (!cancelled) setResult(res);
        } else if (d.status === "queued" || d.status === "running" || d.status === "cancelling") {
          timer = window.setTimeout(load, 2000);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiClientError ? err.message : "No se pudo cargar el trabajo.");
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [client, jobId]);

  useEffect(() => {
    let activeUrl: string | null = null;
    if (detail?.status === "completed" && detail.has_playback && jobId) {
      void client
        .fetchPlaybackBlob(jobId)
        .then((blob) => {
          activeUrl = URL.createObjectURL(blob);
          setPlaybackUrl(activeUrl);
        })
        .catch(() => {
          setPlaybackUrl(null);
        });
    } else {
      setPlaybackUrl(null);
    }
    return () => {
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [client, jobId, detail?.status, detail?.has_playback]);

  const filteredSegments: SegmentItem[] = useMemo(() => {
    const segs = result?.segments || [];
    const q = query.trim().toLowerCase();
    if (!q) return segs;
    return segs.filter(
      (s) =>
        s.text.toLowerCase().includes(q) ||
        (s.translated_text || "").toLowerCase().includes(q) ||
        (s.speaker || "").toLowerCase().includes(q)
    );
  }, [result, query]);

  const virtualizer = useVirtualizer({
    count: filteredSegments.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 68,
    overscan: 8,
  });

  if (!jobId) {
    return (
      <section className="flex min-h-[320px] items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/50 p-8 text-sm text-slate-500">
        Seleccioná un trabajo del historial o subí un archivo para ver la transcripción.
      </section>
    );
  }

  if (error) {
    return (
      <section className="rounded-2xl border border-rose-500/40 bg-rose-950/40 p-6 text-sm text-rose-200">
        {error}
      </section>
    );
  }

  if (!detail) {
    return (
      <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 text-sm text-slate-400">
        Cargando detalle del trabajo...
      </section>
    );
  }

  const hasSpeakers = (result?.speakers?.length || 0) > 0;
  const hasTranslation = Boolean(result?.translated_full_text || result?.translated_to);

  const handleDownload = async (fmt: ExportFormat) => {
    const { blob, filename } = await client.exportBlob(
      detail.id,
      fmt,
      hasTranslation ? exportVariant : "original",
      hasSpeakers ? includeSpeakers : false
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopy = async () => {
    if (!result) return;
    const text =
      tab === "translation" && result.translated_full_text
        ? result.translated_full_text
        : result.full_text;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 shadow-lg">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-white">{detail.original_filename}</h2>
          <p className="mt-1 text-xs text-slate-400">
            Estado: <strong className="text-slate-200">{detail.status}</strong>
            {detail.detected_language && (
              <>
                {" "}
                · Idioma:{" "}
                <strong className="text-sky-300">
                  {detail.detected_language} (
                  {Math.round((detail.language_probability || 0) * 100)}%)
                </strong>
              </>
            )}
            {detail.duration_seconds !== null && (
              <> · Duración: {formatTs(detail.duration_seconds)}</>
            )}
          </p>
        </div>

        {detail.status === "completed" && result && (
          <div className="flex flex-wrap items-center gap-2">
            {(["txt", "srt", "vtt", "json"] as ExportFormat[]).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => void handleDownload(fmt)}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium uppercase transition ${
                  fmt === preferredExportFormat
                    ? "bg-sky-600 text-white hover:bg-sky-500"
                    : "border border-slate-700 text-slate-300 hover:bg-slate-800"
                }`}
              >
                .{fmt}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
            >
              {copied ? "Copiado" : "Copiar texto"}
            </button>
          </div>
        )}
      </div>

      {/* Config used summary */}
      <div className="mt-3 flex flex-wrap gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-300">
        <span className="font-medium text-slate-400">Configuración:</span>
        <span className="rounded bg-slate-800 px-2 py-0.5">
          Modelo:{" "}
          <strong className="text-sky-300">
            {detail.model_size || String(detail.options.model_size || "default")}
          </strong>
        </span>
        {detail.device && (
          <span className="rounded bg-slate-800 px-2 py-0.5">
            Hardware:{" "}
            <strong className="text-slate-100">
              {detail.device}
              {detail.compute_type ? ` (${detail.compute_type})` : ""}
            </strong>
          </span>
        )}
        <span className="rounded bg-slate-800 px-2 py-0.5">
          Idioma pedido:{" "}
          <strong className="text-slate-100">
            {detail.requested_language || "Automático"}
          </strong>
        </span>
        <span className="rounded bg-slate-800 px-2 py-0.5">
          Diarización:{" "}
          <strong className="text-slate-100">
            {detail.enable_diarization
              ? detail.options.num_speakers
                ? `Sí (${String(detail.options.num_speakers)} habl.)`
                : "Sí"
              : "No"}
          </strong>
        </span>
        <span className="rounded bg-slate-800 px-2 py-0.5">
          Traducción:{" "}
          <strong className="text-slate-100">{detail.translate_to || "No"}</strong>
        </span>
        <span className="rounded bg-slate-800 px-2 py-0.5">
          Caché:{" "}
          <strong className="text-slate-100">{String(detail.options.reuse || "auto")}</strong>
        </span>
        {Number(detail.options.audio_track || 0) > 0 && (
          <span className="rounded bg-slate-800 px-2 py-0.5">
            Pista: #{String(detail.options.audio_track)}
          </span>
        )}
        {Boolean(detail.options.initial_prompt) && (
          <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">
            Prompt: &ldquo;{String(detail.options.initial_prompt)}&rdquo;
          </span>
        )}
        {Boolean(detail.options.hotwords) && (
          <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">
            Hotwords: {String(detail.options.hotwords)}
          </span>
        )}
      </div>

      {/* Speakers summary */}
      {result && result.speakers.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-300">
          <span className="font-medium text-slate-400">Hablantes:</span>
          {result.speakers.map((spk) => (
            <span key={spk.id} className="rounded bg-slate-800 px-2 py-0.5 text-slate-200">
              <strong className="text-emerald-300">{spk.id}</strong> ·{" "}
              {formatTs(spk.total_speech_seconds)}
            </span>
          ))}
        </div>
      )}

      {/* Reuse banner */}
      {(detail.reuse || result?.reused_from) && (
        <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
          Se reutilizó la transcripción previa (ahorro estimado:{" "}
          {Math.round(
            detail.reuse?.saved_seconds_estimate ||
              detail.metrics?.saved_seconds_estimate ||
              0
          )}{" "}
          s). Para reprocesar desde cero, volvé a subir el archivo eligiendo &ldquo;Reprocesar
          igual&rdquo;.
        </div>
      )}

      {/* Warnings & errors */}
      {detail.error && (
        <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-sm text-rose-200">
          <strong>{detail.error.code}:</strong> {detail.error.message}
        </div>
      )}

      {detail.warnings.length > 0 && (
        <div className="mt-3 space-y-1">
          {detail.warnings.map((w, idx) => (
            <div
              key={`${w.code}-${idx}`}
              className="rounded-lg border border-amber-500/30 bg-amber-950/30 px-3 py-1.5 text-xs text-amber-200"
            >
              <strong>{w.code}:</strong> {w.message}
            </div>
          ))}
        </div>
      )}

      {/* Active progress view */}
      {(detail.status === "queued" ||
        detail.status === "running" ||
        detail.status === "cancelling") && (
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <div className="flex justify-between text-xs text-slate-300">
            <span>
              {detail.stage || "En cola"}
              {detail.queue_position ? ` (posición #${detail.queue_position})` : ""}
            </span>
            <span>{detail.progress_pct}%</span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-sky-500 transition-all"
              style={{ width: `${detail.progress_pct}%` }}
            />
          </div>
        </div>
      )}

      {/* Synced playback */}
      {playbackUrl && (
        <div className="mt-4">
          <audio
            ref={audioRef}
            controls
            src={playbackUrl}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            className="w-full"
          />
        </div>
      )}

      {/* Result viewer */}
      {result && (
        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setTab("segments")}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                  tab === "segments" ? "bg-slate-800 text-white" : "text-slate-400 hover:text-white"
                }`}
              >
                Segmentos ({result.segments.length})
              </button>
              <button
                type="button"
                onClick={() => setTab("text")}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                  tab === "text" ? "bg-slate-800 text-white" : "text-slate-400 hover:text-white"
                }`}
              >
                Texto completo
              </button>
              {hasTranslation && (
                <button
                  type="button"
                  onClick={() => setTab("translation")}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                    tab === "translation"
                      ? "bg-slate-800 text-white"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  Traducción ({result.translated_to})
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
              {hasSpeakers && (
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={includeSpeakers}
                    onChange={(e) => setIncludeSpeakers(e.target.checked)}
                  />
                  Incluir hablantes
                </label>
              )}
              {hasTranslation && (
                <select
                  value={exportVariant}
                  onChange={(e) => setExportVariant(e.target.value as "original" | "translated")}
                  className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs"
                >
                  <option value="original">Exportar original</option>
                  <option value="translated">Exportar traducido</option>
                </select>
              )}
            </div>
          </div>

          {tab === "segments" && (
            <div className="mt-3">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar dentro de la transcripción..."
                className="mb-3 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-white placeholder-slate-500"
              />
              <div
                ref={scrollParentRef}
                className="h-[420px] overflow-auto rounded-xl border border-slate-800 bg-slate-950/60 p-2"
              >
                <div
                  style={{
                    height: `${virtualizer.getTotalSize()}px`,
                    position: "relative",
                    width: "100%",
                  }}
                >
                  {virtualizer.getVirtualItems().map((vRow) => {
                    const seg = filteredSegments[vRow.index];
                    const isCurrent =
                      playbackUrl !== null &&
                      currentTime >= seg.start &&
                      currentTime <= seg.end;
                    const suspect = seg.flags.includes("possible_hallucination");
                    return (
                      <div
                        key={seg.id}
                        data-index={vRow.index}
                        ref={virtualizer.measureElement}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          transform: `translateY(${vRow.start}px)`,
                        }}
                        className="pb-1.5"
                      >
                        <div
                          onClick={() => {
                            if (audioRef.current) {
                              audioRef.current.currentTime = seg.start;
                              void audioRef.current.play();
                            }
                          }}
                          className={`rounded-lg border px-3 py-2 text-sm transition ${
                            isCurrent
                              ? "border-sky-500 bg-sky-950/40"
                              : suspect
                              ? "border-amber-500/40 bg-amber-950/20"
                              : "border-slate-800/80 bg-slate-900/60"
                          } ${playbackUrl ? "cursor-pointer hover:border-slate-600" : ""}`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                            <span>
                              {formatTs(seg.start)} → {formatTs(seg.end)}
                              {seg.speaker ? ` · ${seg.speaker}` : ""}
                            </span>
                            {suspect && (
                              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                                posible alucinación
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-slate-100">{seg.text}</p>
                          {seg.translated_text && (
                            <p className="mt-1 text-xs italic text-sky-300/90">
                              {seg.translated_text}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {tab === "text" && (
            <div className="mt-3 max-h-[420px] overflow-auto rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-sm leading-relaxed text-slate-100 whitespace-pre-wrap">
              {result.full_text}
            </div>
          )}

          {tab === "translation" && (
            <div className="mt-3 max-h-[420px] overflow-auto rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-sm leading-relaxed text-slate-100 whitespace-pre-wrap">
              {result.translated_full_text || ""}
            </div>
          )}

          {/* Metrics footer */}
          {detail.metrics && (
            <div className="mt-4 flex flex-wrap gap-4 rounded-xl border border-slate-800 bg-slate-950/50 px-3.5 py-2.5 text-xs text-slate-400">
              {typeof detail.metrics.rtf === "number" && (
                <span>
                  RTF: <strong className="text-slate-200">{detail.metrics.rtf}</strong>
                </span>
              )}
              {typeof detail.metrics.model_load_seconds === "number" && (
                <span>
                  Carga modelo:{" "}
                  <strong className="text-slate-200">{detail.metrics.model_load_seconds}s</strong>
                </span>
              )}
              {detail.metrics.stage_seconds &&
                Object.entries(detail.metrics.stage_seconds).map(([k, v]) => (
                  <span key={k}>
                    {k}: <strong className="text-slate-200">{v}s</strong>
                  </span>
                ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
