import React, { useEffect, useRef, useState } from "react";
import {
  ApiClientError,
  Audio2TextClient,
  DedupLookupResponse,
  JobOptionsPayload,
  JobSummary,
  SystemStatus,
} from "../api/client";
import {
  clearPendingUpload,
  getPendingUpload,
  PendingUploadRecord,
  uploadFileSmart,
  UploadStage,
} from "../lib/uploader";

export type ExportFormat = "txt" | "srt" | "vtt" | "json";
const EXPORT_PREF_KEY = "a2t_pref_export_format";

export function getPreferredExportFormat(): ExportFormat {
  const val = localStorage.getItem(EXPORT_PREF_KEY);
  if (val === "txt" || val === "srt" || val === "vtt" || val === "json") {
    return val;
  }
  return "txt";
}

interface UploadPanelProps {
  client: Audio2TextClient;
  systemStatus: SystemStatus | null;
  onJobCreated: (job: JobSummary) => void;
  preferredExportFormat: ExportFormat;
  onPreferredExportFormatChange: (fmt: ExportFormat) => void;
}

const LANGUAGE_OPTIONS = [
  { code: "", label: "Automático (detectar idioma)" },
  { code: "es", label: "Español (es)" },
  { code: "en", label: "Inglés (en)" },
  { code: "pt", label: "Portugués (pt)" },
  { code: "fr", label: "Francés (fr)" },
  { code: "de", label: "Alemán (de)" },
  { code: "it", label: "Italiano (it)" },
  { code: "ja", label: "Japonés (ja)" },
  { code: "zh", label: "Chino (zh)" },
];

export const UploadPanel: React.FC<UploadPanelProps> = ({
  client,
  systemStatus,
  onJobCreated,
  preferredExportFormat,
  onPreferredExportFormatChange,
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pendingUpload, setPendingUpload] = useState<PendingUploadRecord | null>(() =>
    getPendingUpload()
  );
  const [dragging, setDragging] = useState(false);

  // Job options
  const [language, setLanguage] = useState("");
  const [modelSize, setModelSize] = useState(
    () => systemStatus?.default_whisper_model || ""
  );
  const [enableDiarization, setEnableDiarization] = useState(false);
  const [diarizationModel, setDiarizationModel] = useState("");
  const [numSpeakers, setNumSpeakers] = useState("");
  const [translateTo, setTranslateTo] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [initialPrompt, setInitialPrompt] = useState("");
  const [hotwordsRaw, setHotwordsRaw] = useState("");
  const [audioTrack, setAudioTrack] = useState(0);

  // Upload state
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [stage, setStage] = useState<UploadStage | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [progressPct, setProgressPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [dedupPrompt, setDedupPrompt] = useState<{
    info: DedupLookupResponse;
    resolve: (choice: "reuse" | "force") => void;
  } | null>(null);

  const uploadAbortRef = useRef<AbortController | null>(null);
  const dedupAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const resumeInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!modelSize && systemStatus?.default_whisper_model) {
      setModelSize(systemStatus.default_whisper_model);
    }
  }, [systemStatus, modelSize]);

  const capabilities = systemStatus?.capabilities;
  const diarizationAvailable = Boolean(capabilities?.diarization);
  const diarModelsAvailable = capabilities?.diarization_models_available || [
    "pyannote-community-1",
    "pyannote-3.1",
  ];
  const cachedDiarModels = new Set(capabilities?.diarization_models_cached || []);
  const isDiarModelUnavailable = (m: string) =>
    Boolean(capabilities?.offline_mode) && cachedDiarModels.size > 0 && !cachedDiarModels.has(m);
  const firstCachedDiarModel = diarModelsAvailable.find((m) => cachedDiarModels.has(m));
  const defaultDiarModel =
    capabilities?.default_diarization_model || firstCachedDiarModel || diarModelsAvailable[0] || "pyannote-community-1";
  const effectiveDiarModel =
    diarizationModel && !isDiarModelUnavailable(diarizationModel)
      ? diarizationModel
      : defaultDiarModel;

  useEffect(() => {
    if (!diarizationModel && defaultDiarModel) {
      setDiarizationModel(defaultDiarModel);
    }
  }, [diarizationModel, defaultDiarModel]);
  const translationPairs = capabilities?.translation_pairs || [];
  const translationAvailable = translationPairs.length > 0;
  const filteredTranslationPairs = language
    ? translationPairs.filter((p) => p.source.toLowerCase() === language.toLowerCase())
    : translationPairs;
  const availableTargetsMap = new Map<string, boolean>();
  for (const p of filteredTranslationPairs) {
    if (language && p.target.toLowerCase() === language.toLowerCase()) continue;
    const isPivot = Boolean(p.pivot);
    const prev = availableTargetsMap.get(p.target);
    availableTargetsMap.set(p.target, prev === undefined ? isPivot : prev && isPivot);
  }
  const availableTargetOptions = Array.from(availableTargetsMap.entries());
  const effectiveTranslateTo = availableTargetOptions.some(([tgt]) => tgt === translateTo)
    ? translateTo
    : "";
  const allowedModels = systemStatus?.allowed_models || ["small"];
  const cachedModels = new Set(capabilities?.asr_models_cached || []);
  // Offline server: a model that is not downloaded would fail inside the worker, so it can't be picked
  const isModelUnavailable = (m: string) =>
    Boolean(capabilities?.offline_mode) && cachedModels.size > 0 && !cachedModels.has(m);
  const firstCachedModel = allowedModels.find((m) => cachedModels.has(m));

  useEffect(() => {
    if (modelSize && isModelUnavailable(modelSize) && firstCachedModel) {
      setModelSize(firstCachedModel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelSize, firstCachedModel, capabilities?.offline_mode]);

  const buildOptions = (): JobOptionsPayload => {
    const hotwords = hotwordsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      language: language || null,
      model_size: modelSize || null,
      enable_diarization: diarizationAvailable ? enableDiarization : false,
      diarization_model:
        diarizationAvailable && enableDiarization ? effectiveDiarModel : null,
      num_speakers:
        diarizationAvailable && enableDiarization && numSpeakers
          ? Number(numSpeakers)
          : null,
      translate_to: translationAvailable && effectiveTranslateTo ? effectiveTranslateTo : null,
      initial_prompt: initialPrompt.trim() || null,
      hotwords: hotwords.length > 0 ? hotwords : null,
      audio_track: audioTrack,
      reuse: "auto",
    };
  };

  const runUpload = async (file: File, resumeRecord: PendingUploadRecord | null) => {
    setBusy(true);
    setPaused(false);
    setError(null);
    setProgressPct(0);
    setStatusMessage(resumeRecord ? "Reanudando subida..." : "Preparando archivo...");

    const upCtrl = new AbortController();
    const dedupCtrl = new AbortController();
    uploadAbortRef.current = upCtrl;
    dedupAbortRef.current = dedupCtrl;

    try {
      const job = await uploadFileSmart({
        client,
        file,
        options: resumeRecord ? resumeRecord.options : buildOptions(),
        resumePending: resumeRecord,
        signal: upCtrl.signal,
        dedupSignal: dedupCtrl.signal,
        onStageChange: (st, msg) => {
          setStage(st);
          setStatusMessage(msg);
        },
        onProgress: (pct) => setProgressPct(pct),
        confirmDedupAction: (info) =>
          new Promise<"reuse" | "force">((resolve) => {
            setDedupPrompt({ info, resolve });
          }),
      });
      setDedupPrompt(null);
      setPendingUpload(getPendingUpload());
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setStatusMessage(null);
      setStage(null);
      setProgressPct(0);
      onJobCreated(job);
    } catch (err) {
      setDedupPrompt(null);
      setPendingUpload(getPendingUpload());
      if (err instanceof Error && /paused/i.test(err.message)) {
        setPaused(true);
        setStatusMessage("Subida pausada. Podés reanudarla cuando quieras.");
      } else if (err instanceof ApiClientError) {
        setError(`${err.code}: ${err.message}`);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError("Error inesperado durante la subida.");
      }
    } finally {
      setBusy(false);
      uploadAbortRef.current = null;
      dedupAbortRef.current = null;
    }
  };

  const handlePause = () => {
    uploadAbortRef.current?.abort();
  };

  const handleSkipVerification = () => {
    dedupAbortRef.current?.abort();
  };

  const handleResumeFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !pendingUpload) return;
    if (
      file.name !== pendingUpload.name ||
      file.size !== pendingUpload.size ||
      file.lastModified !== pendingUpload.lastModified
    ) {
      setError(
        `El archivo seleccionado (${file.name}) no coincide con la subida pendiente (${pendingUpload.name}, ${pendingUpload.size} bytes).`
      );
      return;
    }
    setSelectedFile(file);
    void runUpload(file, pendingUpload);
  };

  const handleDiscardPending = async () => {
    if (pendingUpload) {
      try {
        await client.abortUpload(pendingUpload.upload_id);
      } catch {
        // ignore if already expired
      }
    }
    clearPendingUpload();
    setPendingUpload(null);
    setPaused(false);
    setStatusMessage(null);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) {
      setSelectedFile(f);
      setError(null);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 shadow-sm">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Nuevo trabajo</h2>
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <label htmlFor="pref-format">Formato preferido:</label>
          <select
            id="pref-format"
            value={preferredExportFormat}
            onChange={(e) => {
              const fmt = e.target.value as ExportFormat;
              localStorage.setItem(EXPORT_PREF_KEY, fmt);
              onPreferredExportFormatChange(fmt);
            }}
            className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-slate-700 dark:text-slate-200"
          >
            <option value="txt">.txt</option>
            <option value="srt">.srt</option>
            <option value="vtt">.vtt</option>
            <option value="json">.json</option>
          </select>
        </div>
      </div>

      {pendingUpload && !busy && (
        <div className="mb-4 rounded-xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/30 p-3.5 text-sm text-amber-900 dark:text-amber-100">
          <p className="font-medium">Tenés una subida interrumpida pendiente</p>
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-200/80">
            Archivo: <strong>{pendingUpload.name}</strong> (
            {(pendingUpload.size / (1024 * 1024)).toFixed(1)} MB). Seleccioná el mismo archivo para
            reanudar desde donde quedó.
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <input
              ref={resumeInputRef}
              type="file"
              className="hidden"
              onChange={handleResumeFilePicked}
            />
            {selectedFile &&
            selectedFile.name === pendingUpload.name &&
            selectedFile.size === pendingUpload.size ? (
              <button
                type="button"
                onClick={() => void runUpload(selectedFile, pendingUpload)}
                className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
              >
                Reanudar subida
              </button>
            ) : (
              <button
                type="button"
                onClick={() => resumeInputRef.current?.click()}
                className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
              >
                Seleccionar archivo y reanudar
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleDiscardPending()}
              className="rounded-lg border border-amber-300 dark:border-amber-400/40 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40"
            >
              Descartar
            </button>
          </div>
        </div>
      )}

      {/* Drag & drop area */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        onClick={() => !busy && fileInputRef.current?.click()}
        className={`cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition ${
          dragging
            ? "border-indigo-400 bg-indigo-50 dark:bg-indigo-950/30"
            : "border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 hover:border-indigo-400 dark:hover:border-slate-500"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*,video/*,.mp3,.wav,.m4a,.ogg,.opus,.flac,.aac,.wma,.webm,.mp4,.mkv,.mov,.avi,.m4v"
          className="hidden"
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0] || null;
            e.target.value = "";
            setSelectedFile(f);
            setError(null);
          }}
        />
        {selectedFile ? (
          <div>
            <p className="font-medium text-indigo-600 dark:text-indigo-300">{selectedFile.name}</p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB —{" "}
              {selectedFile.size > 20 * 1024 * 1024
                ? "Subida por bloques reanudable"
                : "Subida directa"}
            </p>
            {!busy && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedFile(null);
                  if (fileInputRef.current) fileInputRef.current.value = "";
                }}
                className="mt-2 rounded border border-slate-300 dark:border-slate-700 px-2.5 py-0.5 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Quitar
              </button>
            )}
          </div>
        ) : (
          <div>
            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
              Arrastrá un audio o video acá, o hacé clic para elegir
            </p>
            <p className="mt-1 text-xs text-slate-500">
              MP3, WAV, M4A, OGG, OPUS, FLAC, MP4, MKV, MOV, WEBM (hasta 5 GB)
            </p>
          </div>
        )}
      </div>

      {/* Options */}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className="block text-xs font-medium text-slate-500 dark:text-slate-400">Idioma del audio</label>
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            disabled={busy}
            className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
          >
            {LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-500 dark:text-slate-400">Modelo Whisper</label>
          <select
            value={modelSize}
            onChange={(e) => setModelSize(e.target.value)}
            disabled={busy}
            className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
          >
            {allowedModels.map((m) => (
              <option key={m} value={m} disabled={isModelUnavailable(m)}>
                {m}{" "}
                {cachedModels.has(m) ? "(descargado)" : isModelUnavailable(m) ? "(no descargado)" : ""}
              </option>
            ))}
          </select>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3">
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={enableDiarization}
              disabled={busy || !diarizationAvailable}
              onChange={(e) => setEnableDiarization(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900"
            />
            <span>Identificar hablantes (diarización)</span>
          </label>
          {!diarizationAvailable ? (
            <p className="mt-1 text-xs text-slate-500">
              No disponible en este servidor (requiere pipeline pyannote en caché o HF_TOKEN).
            </p>
          ) : (
            enableDiarization && (
              <div className="mt-2 space-y-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Modelo de diarización
                  </label>
                  <select
                    value={effectiveDiarModel}
                    onChange={(e) => setDiarizationModel(e.target.value)}
                    disabled={busy}
                    className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs text-slate-900 dark:text-white"
                  >
                    {diarModelsAvailable.map((dm) => {
                      const baseLabel =
                        dm === "pyannote-community-1"
                          ? "pyannote-community-1 (más preciso · CC-BY-4.0)"
                          : dm === "pyannote-3.1"
                          ? "pyannote-3.1 (clásico · MIT)"
                          : dm;
                      const suffix = cachedDiarModels.has(dm)
                        ? " (descargado)"
                        : isDiarModelUnavailable(dm)
                        ? " (no descargado)"
                        : "";
                      return (
                        <option key={dm} value={dm} disabled={isDiarModelUnavailable(dm)}>
                          {baseLabel}
                          {suffix}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={numSpeakers}
                  onChange={(e) => setNumSpeakers(e.target.value)}
                  placeholder="Nº hablantes (opcional)"
                  className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs text-slate-900 dark:text-white"
                />
              </div>
            )
          )}
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3">
          <label className="block text-xs font-medium text-slate-500 dark:text-slate-400">Traducir salida a</label>
          <select
            value={effectiveTranslateTo}
            onChange={(e) => setTranslateTo(e.target.value)}
            disabled={busy || !translationAvailable}
            className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100 disabled:opacity-50"
          >
            <option value="">Sin traducción</option>
            {availableTargetOptions.map(([tgt, isPivot]) => (
              <option key={tgt} value={tgt}>
                {tgt}
                {isPivot ? " (vía en)" : ""}
              </option>
            ))}
          </select>
          {!translationAvailable && (
            <p className="mt-1 text-xs text-slate-500">
              Sin pares de traducción instalados en este servidor.
            </p>
          )}
        </div>
      </div>

      {/* Advanced options */}
      <div className="mt-3">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline"
        >
          {showAdvanced ? "Ocultar opciones avanzadas" : "Mostrar opciones avanzadas"}
        </button>
        {showAdvanced && (
          <div className="mt-2 grid grid-cols-1 gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block text-xs text-slate-500 dark:text-slate-400">
                Prompt inicial (vocabulario o contexto)
              </label>
              <input
                type="text"
                maxLength={500}
                value={initialPrompt}
                onChange={(e) => setInitialPrompt(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 dark:text-slate-400">Pista de audio (índice)</label>
              <input
                type="number"
                min={0}
                max={32}
                value={audioTrack}
                onChange={(e) => setAudioTrack(Number(e.target.value) || 0)}
                className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block text-xs text-slate-500 dark:text-slate-400">
                Palabras clave / hotwords (separadas por coma)
              </label>
              <input
                type="text"
                value={hotwordsRaw}
                onChange={(e) => setHotwordsRaw(e.target.value)}
                placeholder="Audio2text, FastAPI, Whisper"
                className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
              />
            </div>
          </div>
        )}
      </div>

      {/* Dedup confirmation prompt */}
      {dedupPrompt && (
        <div className="mt-4 rounded-xl border border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 p-3.5 text-sm text-emerald-900 dark:text-emerald-100">
          <p className="font-medium">
            Este archivo ya se procesó anteriormente (ahorro estimado:{" "}
            {Math.round(dedupPrompt.info.saved_seconds_estimate || 0)} s).
          </p>
          <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-200/80">
            Capas reutilizables: {(dedupPrompt.info.reusable_layers || []).join(", ") || "asr"}.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => dedupPrompt.resolve("reuse")}
              className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
            >
              Usar resultado existente
            </button>
            <button
              type="button"
              onClick={() => dedupPrompt.resolve("force")}
              className="rounded-lg border border-emerald-300 dark:border-emerald-400/50 px-3 py-1.5 text-xs text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
            >
              Reprocesar igual
            </button>
          </div>
        </div>
      )}

      {/* Progress / status */}
      {(busy || paused || statusMessage) && (
        <div className="mt-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/80 p-3">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
            <span>{statusMessage || "Procesando..."}</span>
            <span>{progressPct}%</span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div
              className="h-full bg-indigo-500 transition-all duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {busy && stage === "hashing_full" && (
              <button
                type="button"
                onClick={handleSkipVerification}
                className="rounded border border-slate-300 dark:border-slate-600 px-2.5 py-1 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Omitir verificación
              </button>
            )}
            {busy && stage === "uploading" && selectedFile && selectedFile.size > 20 * 1024 * 1024 && (
              <button
                type="button"
                onClick={handlePause}
                className="rounded border border-amber-300 dark:border-amber-500/50 px-2.5 py-1 text-xs text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-950/50"
              >
                Pausar subida
              </button>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="mt-4 rounded-lg border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-950/50 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
          {error}
        </div>
      )}

      <div className="mt-4 flex justify-end">
        <button
          type="button"
          disabled={!selectedFile || busy}
          onClick={() => selectedFile && void runUpload(selectedFile, null)}
          className="rounded-lg bg-slate-900 dark:bg-indigo-600 px-5 py-2 text-sm font-semibold text-white transition hover:bg-slate-800 dark:hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? "Subiendo..." : "Transcribir"}
        </button>
      </div>
    </section>
  );
};
