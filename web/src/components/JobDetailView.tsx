import React, { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ApiClientError,
  Audio2TextClient,
  JobDetail,
  JobResult,
  SegmentItem,
} from "../api/client";
import {
  computeContainerScrollTarget,
  findActiveKaraokePosition,
  getWordKaraokeState,
} from "../lib/karaoke";
import { resolveSpeakerDisplayName } from "../lib/metrics";
import { AudioPlayer, SeekRequest } from "./AudioPlayer";
import { MetricsModal } from "./MetricsModal";
import { ExportFormat } from "./UploadPanel";

export interface MetricsOpenRequest {
  jobId: string;
  nonce: number;
}

interface JobDetailViewProps {
  client: Audio2TextClient;
  jobId: string | null;
  preferredExportFormat: ExportFormat;
  metricsRequest?: MetricsOpenRequest | null;
}

const SPEAKER_BADGE_COLORS = [
  "text-emerald-300",
  "text-sky-300",
  "text-amber-300",
  "text-violet-300",
  "text-rose-300",
  "text-cyan-300",
];

function speakerColorClass(speakerId: string): string {
  const match = speakerId.match(/(\d+)$/);
  const idx = match ? Number(match[1]) : speakerId.length;
  return SPEAKER_BADGE_COLORS[idx % SPEAKER_BADGE_COLORS.length];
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
  metricsRequest = null,
}) => {
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [result, setResult] = useState<JobResult | null>(null);
  const [tab, setTab] = useState<"text" | "segments" | "translation">("segments");
  const [query, setQuery] = useState("");
  const [includeSpeakers, setIncludeSpeakers] = useState(true);
  const [exportVariant, setExportVariant] = useState<"original" | "translated">("original");
  const [copied, setCopied] = useState(false);

  // Playback & karaoke state
  const [playbackUrl, setPlaybackUrl] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [autoFollow, setAutoFollow] = useState(true);
  const [seekRequest, setSeekRequest] = useState<SeekRequest | null>(null);

  // Metrics & speaker renaming UI state
  const [showMetrics, setShowMetrics] = useState(false);
  const [editingSpeakers, setEditingSpeakers] = useState(false);
  const [speakerDraft, setSpeakerDraft] = useState<Record<string, string>>({});
  const [savingSpeakers, setSavingSpeakers] = useState(false);
  const [speakerError, setSpeakerError] = useState<string | null>(null);
  const [speakerSavedMsg, setSpeakerSavedMsg] = useState(false);

  const [error, setError] = useState<string | null>(null);

  const scrollParentRef = useRef<HTMLDivElement | null>(null);
  const fullTextScrollRef = useRef<HTMLDivElement | null>(null);
  const activeSegCardRef = useRef<HTMLDivElement | null>(null);
  const activeSegWordRef = useRef<HTMLSpanElement | null>(null);
  const activeFullWordRef = useRef<HTMLSpanElement | null>(null);
  const pendingScrollRef = useRef<{ target: number; expiresAt: number } | null>(null);
  const handledMetricsNonceRef = useRef<number>(0);

  useEffect(() => {
    setResult(null);
    setDetail(null);
    setError(null);
    setQuery("");
    setShowMetrics(false);
    setEditingSpeakers(false);
    setSpeakerDraft({});
    setSpeakerError(null);
    setSpeakerSavedMsg(false);
    setCurrentTime(0);
    setIsPlaying(false);
    setSeekRequest(null);
    pendingScrollRef.current = null;
    if (!jobId) return;

    let cancelled = false;
    let timer: number | undefined;

    const load = async () => {
      try {
        const d = await client.getJob(jobId);
        if (cancelled) return;
        setDetail(d);
        if (d.status === "completed") {
          const res = await client.getJobResult(jobId, true);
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
    if (
      metricsRequest &&
      detail &&
      metricsRequest.jobId === detail.id &&
      metricsRequest.nonce !== handledMetricsNonceRef.current
    ) {
      handledMetricsNonceRef.current = metricsRequest.nonce;
      setShowMetrics(true);
    }
  }, [metricsRequest, detail]);

  useEffect(() => {
    let cancelled = false;
    let activeUrl: string | null = null;
    if (detail?.status === "completed" && detail.has_playback && jobId) {
      void client
        .fetchPlaybackBlob(jobId)
        .then((blob) => {
          const objUrl = URL.createObjectURL(blob);
          if (cancelled) {
            URL.revokeObjectURL(objUrl);
            return;
          }
          activeUrl = objUrl;
          setPlaybackUrl(objUrl);
        })
        .catch(() => {
          if (!cancelled) setPlaybackUrl(null);
        });
    } else {
      setPlaybackUrl(null);
    }
    return () => {
      cancelled = true;
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [client, jobId, detail?.status, detail?.has_playback]);

  const filteredSegments: SegmentItem[] = useMemo(() => {
    const segs = result?.segments || [];
    const q = query.trim().toLowerCase();
    if (!q) return segs;
    return segs.filter((s) => {
      const spkLabel = s.speaker ? resolveSpeakerDisplayName(s.speaker, result).toLowerCase() : "";
      return (
        s.text.toLowerCase().includes(q) ||
        (s.translated_text || "").toLowerCase().includes(q) ||
        (s.speaker || "").toLowerCase().includes(q) ||
        spkLabel.includes(q)
      );
    });
  }, [result, query]);

  const virtualizer = useVirtualizer({
    count: filteredSegments.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 74,
    overscan: 8,
  });

  const karaokeEnabled = playbackUrl !== null && (isPlaying || currentTime > 0 || seekRequest !== null);

  const activePosFiltered = useMemo(
    () =>
      karaokeEnabled
        ? findActiveKaraokePosition(filteredSegments, currentTime)
        : { segmentIndex: -1, wordIndex: -1 },
    [karaokeEnabled, filteredSegments, currentTime]
  );

  const fullSegments = result?.segments || [];
  const activePosFull = useMemo(
    () =>
      karaokeEnabled
        ? findActiveKaraokePosition(fullSegments, currentTime)
        : { segmentIndex: -1, wordIndex: -1 },
    [karaokeEnabled, fullSegments, currentTime]
  );

  useEffect(() => {
    pendingScrollRef.current = null;
  }, [tab]);

  // Re-bind / re-measure virtualizer when switching back to Segments or loading results
  useEffect(() => {
    if (tab === "segments" && filteredSegments.length > 0) {
      virtualizer.measure();
    }
  }, [tab, filteredSegments.length, virtualizer]);

  // Auto-scroll active karaoke word/segment smoothly inside its own scroll container
  useEffect(() => {
    if (!autoFollow || !karaokeEnabled) return;

    const scrollContainerToElement = (container: HTMLDivElement, el: HTMLElement) => {
      const cRect = container.getBoundingClientRect();
      const eRect = el.getBoundingClientRect();
      const target = computeContainerScrollTarget({
        scrollTop: container.scrollTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
        containerTop: cRect.top,
        elementTop: eRect.top,
        elementBottom: eRect.bottom,
      });
      if (target === null) return;

      const now = performance.now();
      const pending = pendingScrollRef.current;
      if (pending && now < pending.expiresAt && Math.abs(target - pending.target) < 140) {
        return;
      }
      pendingScrollRef.current = { target, expiresAt: now + 450 };
      container.scrollTo({ top: target, behavior: "smooth" });
    };

    if (tab === "segments" && activePosFiltered.segmentIndex >= 0) {
      const container = scrollParentRef.current;
      const targetEl = activeSegWordRef.current || activeSegCardRef.current;
      if (container && targetEl) {
        scrollContainerToElement(container, targetEl);
      } else if (container) {
        virtualizer.scrollToIndex(activePosFiltered.segmentIndex, { align: "center" });
      }
      return;
    }

    if (tab === "text" && activePosFull.segmentIndex >= 0) {
      const container = fullTextScrollRef.current;
      const targetEl = activeFullWordRef.current;
      if (container && targetEl) {
        scrollContainerToElement(container, targetEl);
      }
    }
  }, [
    tab,
    autoFollow,
    karaokeEnabled,
    activePosFiltered.segmentIndex,
    activePosFiltered.wordIndex,
    activePosFull.segmentIndex,
    activePosFull.wordIndex,
    virtualizer,
  ]);

  // Build speaker-grouped paragraphs for the "Texto completo" view
  const speakerParagraphs = useMemo(() => {
    const segs = result?.segments || [];
    const groups: Array<{
      speaker: string | null;
      items: Array<{ seg: SegmentItem; segIdx: number }>;
    }> = [];
    for (let i = 0; i < segs.length; i += 1) {
      const seg = segs[i];
      const prev = groups[groups.length - 1];
      if (prev && prev.speaker === seg.speaker) {
        prev.items.push({ seg, segIdx: i });
      } else {
        groups.push({ speaker: seg.speaker, items: [{ seg, segIdx: i }] });
      }
    }
    return groups;
  }, [result?.segments]);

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
  const canShowMetrics = Boolean(detail.metrics || (detail.status === "completed" && result));

  const seekTo = (time: number, autoplay = true) => {
    if (!playbackUrl) return;
    setCurrentTime(time);
    setSeekRequest((prev) => ({ time, autoplay, nonce: (prev?.nonce || 0) + 1 }));
  };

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
    let text = result.full_text;
    if (tab === "translation" && result.translated_full_text) {
      text = result.translated_full_text;
    } else if (hasSpeakers && includeSpeakers && speakerParagraphs.length > 0) {
      text = speakerParagraphs
        .map((grp) => {
          const body = grp.items.map((it) => it.seg.text.trim()).filter(Boolean).join(" ");
          if (!grp.speaker) return body;
          return `[${resolveSpeakerDisplayName(grp.speaker, result)}] ${body}`;
        })
        .filter(Boolean)
        .join("\n\n");
    }
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const openSpeakerEditor = () => {
    if (!result) return;
    const draft: Record<string, string> = {};
    for (const spk of result.speakers) {
      draft[spk.id] = result.speaker_names?.[spk.id] || spk.name || "";
    }
    setSpeakerDraft(draft);
    setSpeakerError(null);
    setSpeakerSavedMsg(false);
    setEditingSpeakers(true);
  };

  const handleSaveSpeakers = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!result) return;
    setSavingSpeakers(true);
    setSpeakerError(null);
    try {
      const updated = await client.updateSpeakerNames(detail.id, speakerDraft);
      setResult((prev) =>
        prev
          ? {
              ...prev,
              speaker_names: updated.speaker_names,
              speakers: updated.speakers,
            }
          : prev
      );
      setEditingSpeakers(false);
      setSpeakerSavedMsg(true);
      window.setTimeout(() => setSpeakerSavedMsg(false), 2500);
    } catch (err) {
      setSpeakerError(
        err instanceof ApiClientError ? err.message : "No se pudieron guardar los nombres."
      );
    } finally {
      setSavingSpeakers(false);
    }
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

        <div className="flex flex-wrap items-center gap-2">
          {canShowMetrics && (
            <button
              type="button"
              onClick={() => setShowMetrics(true)}
              className="rounded-lg border border-emerald-500/50 bg-emerald-950/40 px-2.5 py-1 text-xs font-medium text-emerald-300 transition hover:bg-emerald-900/50"
            >
              Métricas
            </button>
          )}

          {detail.status === "completed" && result && (
            <>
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
            </>
          )}
        </div>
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

      {/* Speakers summary + inline rename form */}
      {result && result.speakers.length > 0 && (
        <div className="mt-3 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-300">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-400">Hablantes:</span>
              {result.speakers.map((spk) => {
                const display = resolveSpeakerDisplayName(spk.id, result);
                return (
                  <span key={spk.id} className="rounded bg-slate-800 px-2 py-0.5 text-slate-200">
                    <strong className={speakerColorClass(spk.id)}>{display}</strong>
                    {display !== spk.id && (
                      <span className="ml-1 text-[10px] text-slate-500">({spk.id})</span>
                    )}{" "}
                    · {formatTs(spk.total_speech_seconds)}
                  </span>
                );
              })}
              {speakerSavedMsg && (
                <span className="text-[11px] font-medium text-emerald-400">Nombres guardados</span>
              )}
            </div>

            {!editingSpeakers && (
              <button
                type="button"
                onClick={openSpeakerEditor}
                className="rounded border border-slate-700 px-2.5 py-0.5 text-xs text-sky-300 hover:bg-slate-800"
              >
                Configurar nombres
              </button>
            )}
          </div>

          {editingSpeakers && (
            <form onSubmit={(e) => void handleSaveSpeakers(e)} className="mt-3 space-y-2 border-t border-slate-800 pt-2.5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {result.speakers.map((spk) => (
                  <label key={spk.id} className="flex items-center gap-2">
                    <span className={`w-24 shrink-0 font-mono text-[11px] ${speakerColorClass(spk.id)}`}>
                      {spk.id}
                    </span>
                    <input
                      type="text"
                      maxLength={80}
                      value={speakerDraft[spk.id] ?? ""}
                      onChange={(e) =>
                        setSpeakerDraft((prev) => ({ ...prev, [spk.id]: e.target.value }))
                      }
                      placeholder={`Nombre para ${spk.id}`}
                      className="flex-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-white placeholder-slate-500"
                    />
                  </label>
                ))}
              </div>
              {speakerError && <p className="text-xs text-rose-300">{speakerError}</p>}
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={savingSpeakers}
                  className="rounded-lg bg-sky-600 px-3 py-1 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {savingSpeakers ? "Guardando..." : "Guardar nombres"}
                </button>
                <button
                  type="button"
                  disabled={savingSpeakers}
                  onClick={() => setEditingSpeakers(false)}
                  className="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Cancelar
                </button>
              </div>
            </form>
          )}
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

      {/* Custom synced playback with karaoke controls */}
      {playbackUrl && (
        <div className="mt-4">
          <AudioPlayer
            src={playbackUrl}
            durationHint={detail.duration_seconds}
            autoFollow={autoFollow}
            onAutoFollowChange={setAutoFollow}
            onTimeUpdate={setCurrentTime}
            onPlayingChange={setIsPlaying}
            seekRequest={seekRequest}
          />
        </div>
      )}

      {detail.status === "completed" && !detail.has_playback && (
        <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2 text-xs text-slate-400">
          Audio de reproducción no disponible para esta corrida anterior. Los próximos archivos conservarán el audio automáticamente.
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
                    const isCurrent = karaokeEnabled && activePosFiltered.segmentIndex === vRow.index;
                    const suspect = seg.flags.includes("possible_hallucination");
                    const spkLabel = seg.speaker
                      ? resolveSpeakerDisplayName(seg.speaker, result)
                      : null;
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
                          ref={isCurrent ? activeSegCardRef : undefined}
                          onClick={() => seekTo(seg.start, true)}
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
                              {spkLabel && seg.speaker && (
                                <>
                                  {" · "}
                                  <strong className={speakerColorClass(seg.speaker)}>
                                    {spkLabel}
                                  </strong>
                                </>
                              )}
                            </span>
                            {suspect && (
                              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                                posible alucinación
                              </span>
                            )}
                          </div>

                          {seg.words && seg.words.length > 0 ? (
                            <p className="mt-1 leading-relaxed text-slate-100">
                              {seg.words.map((w, wIdx) => {
                                const state = karaokeEnabled
                                  ? getWordKaraokeState(
                                      vRow.index,
                                      wIdx,
                                      activePosFiltered,
                                      w,
                                      currentTime
                                    )
                                  : "upcoming";
                                const wordCls =
                                  state === "active"
                                    ? "inline-block rounded bg-sky-400 px-1 font-semibold text-slate-950 shadow-sm transition-colors"
                                    : state === "spoken"
                                    ? "text-sky-200 transition-colors"
                                    : "text-slate-100 hover:text-sky-300 transition-colors";
                                return (
                                  <React.Fragment key={`${seg.id}-w-${wIdx}`}>
                                    {wIdx > 0 ? " " : ""}
                                    <span
                                      ref={isCurrent && state === "active" ? activeSegWordRef : undefined}
                                      onClick={(e) => {
                                        if (!playbackUrl) return;
                                        e.stopPropagation();
                                        seekTo(w.start, true);
                                      }}
                                      title={playbackUrl ? `${formatTs(w.start)} — Clic para ir aquí` : undefined}
                                      className={`${wordCls} ${playbackUrl ? "cursor-pointer" : ""}`}
                                    >
                                      {w.word}
                                    </span>
                                  </React.Fragment>
                                );
                              })}
                            </p>
                          ) : (
                            <p className="mt-1 text-slate-100">{seg.text}</p>
                          )}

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
            <div
              ref={fullTextScrollRef}
              className="mt-3 max-h-[420px] space-y-3 overflow-auto rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-sm leading-relaxed text-slate-100"
            >
              {speakerParagraphs.length > 0 ? (
                speakerParagraphs.map((grp, gIdx) => {
                  const spkLabel = grp.speaker
                    ? resolveSpeakerDisplayName(grp.speaker, result)
                    : null;
                  return (
                    <div key={`grp-${gIdx}`}>
                      {spkLabel && grp.speaker && (
                        <p className={`mb-1 text-xs font-semibold ${speakerColorClass(grp.speaker)}`}>
                          [{spkLabel}]
                        </p>
                      )}
                      <p className="leading-relaxed">
                        {grp.items.map(({ seg, segIdx }, itemIdx) => {
                          const hasWords = seg.words && seg.words.length > 0;
                          if (!hasWords) {
                            const segActive = karaokeEnabled && activePosFull.segmentIndex === segIdx;
                            return (
                              <React.Fragment key={seg.id}>
                                {itemIdx > 0 ? " " : ""}
                                <span
                                  ref={segActive ? activeFullWordRef : undefined}
                                  onClick={() => seekTo(seg.start, true)}
                                  className={`${
                                    segActive
                                      ? "rounded bg-sky-400/90 px-1 font-medium text-slate-950"
                                      : "text-slate-100 hover:text-sky-300"
                                  } ${playbackUrl ? "cursor-pointer" : ""}`}
                                >
                                  {seg.text.trim()}
                                </span>
                              </React.Fragment>
                            );
                          }
                          return (
                            <React.Fragment key={seg.id}>
                              {itemIdx > 0 ? " " : ""}
                              {seg.words!.map((w, wIdx) => {
                                const state = karaokeEnabled
                                  ? getWordKaraokeState(
                                      segIdx,
                                      wIdx,
                                      activePosFull,
                                      w,
                                      currentTime
                                    )
                                  : "upcoming";
                                const isActiveWord = state === "active";
                                const wordCls = isActiveWord
                                  ? "inline-block rounded bg-sky-400 px-1 font-semibold text-slate-950 shadow-sm transition-colors"
                                  : state === "spoken"
                                  ? "text-sky-200 transition-colors"
                                  : "text-slate-100 hover:text-sky-300 transition-colors";
                                return (
                                  <React.Fragment key={`${seg.id}-ft-${wIdx}`}>
                                    {wIdx > 0 ? " " : ""}
                                    <span
                                      ref={isActiveWord ? activeFullWordRef : undefined}
                                      onClick={() => seekTo(w.start, true)}
                                      className={`${wordCls} ${playbackUrl ? "cursor-pointer" : ""}`}
                                    >
                                      {w.word}
                                    </span>
                                  </React.Fragment>
                                );
                              })}
                            </React.Fragment>
                          );
                        })}
                      </p>
                    </div>
                  );
                })
              ) : (
                <div className="whitespace-pre-wrap">{result.full_text}</div>
              )}
            </div>
          )}

          {tab === "translation" && (
            <div className="mt-3 max-h-[420px] overflow-auto rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-sm leading-relaxed text-slate-100 whitespace-pre-wrap">
              {result.translated_full_text || ""}
            </div>
          )}

          {/* Metrics footer */}
          {detail.metrics && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/50 px-3.5 py-2.5 text-xs text-slate-400">
              <div className="flex flex-wrap gap-4">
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
              {canShowMetrics && (
                <button
                  type="button"
                  onClick={() => setShowMetrics(true)}
                  className="text-sky-400 hover:underline"
                >
                  Ver resumen completo
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <MetricsModal
        isOpen={showMetrics}
        onClose={() => setShowMetrics(false)}
        detail={detail}
        result={result}
      />
    </section>
  );
};
