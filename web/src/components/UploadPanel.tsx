import React, { useEffect, useRef, useState } from "react";
import {
  Audio2TextClient,
  DedupLookupResponse,
  JobOptionsPayload,
  JobSummary,
  SystemStatus,
} from "../api/client";
import { describeError } from "../lib/errors";
import { formatMegabytes, languageName } from "../lib/format";
import { pickTranslator, translatorHint, translatorLabel, translatorsFor } from "../lib/translators";
import { btnPrimary, btnSecondarySm, focusRing, hintText, inputBase, labelText } from "../lib/ui";
import { IconUpload } from "./icons";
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
}

export function setPreferredExportFormat(fmt: ExportFormat): void {
  localStorage.setItem(EXPORT_PREF_KEY, fmt);
}

const MAX_BYTES = 5 * 1024 * 1024 * 1024;
const ACCEPTED_EXTENSIONS = [
  "mp3", "wav", "m4a", "ogg", "opus", "flac", "aac", "wma", "webm", "mp4", "mkv", "mov", "avi", "m4v",
];

/** Why a file can't be transcribed, or null when it can. Checked before anything is uploaded. */
export function validateMediaFile(file: File): string | null {
  const ext = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "";
  const looksLikeMedia =
    file.type.startsWith("audio/") || file.type.startsWith("video/") || ACCEPTED_EXTENSIONS.includes(ext);
  if (!looksLikeMedia) {
    return `${file.name} no parece un audio ni un video. Elegí un archivo MP3, WAV, M4A, MP4, MKV, MOV u otro formato de la lista.`;
  }
  if (file.size === 0) return `${file.name} está vacío.`;
  if (file.size > MAX_BYTES) return `${file.name} pesa ${formatMegabytes(file.size)}; el máximo es 5 GB.`;
  return null;
}

/** Plain names for the speech models, fastest to most precise. */
const MODEL_LABELS: Record<string, string> = {
  tiny: "Rápida (menos precisa)",
  base: "Rápida",
  small: "Equilibrada",
  medium: "Alta",
  "large-v2": "Máxima",
  "large-v3": "Máxima",
  "large-v3-turbo": "Alta y rápida",
  turbo: "Alta y rápida",
};

function modelLabel(m: string): string {
  return MODEL_LABELS[m] ? `${MODEL_LABELS[m]} · ${m}` : m;
}

const LANGUAGE_OPTIONS = [
  { code: "", label: "Detectar automáticamente" },
  { code: "es", label: "Español" },
  { code: "en", label: "Inglés" },
  { code: "pt", label: "Portugués" },
  { code: "fr", label: "Francés" },
  { code: "de", label: "Alemán" },
  { code: "it", label: "Italiano" },
  { code: "ja", label: "Japonés" },
  { code: "zh", label: "Chino" },
];

export const UploadPanel: React.FC<UploadPanelProps> = ({
  client,
  systemStatus,
  onJobCreated,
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
  const [translator, setTranslator] = useState("");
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
  const [error, setError] = useState<{ message: string; detail: string | null } | null>(null);
  const cancelRequestedRef = useRef(false);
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
  // Translators able to do this language pair; the picker shows only when there is a choice
  const translatorOptions = translatorsFor(capabilities?.translators || [], language, effectiveTranslateTo);
  const effectiveTranslator = pickTranslator(translatorOptions, translator, capabilities?.default_translator);
  const effectiveTranslatorHint = effectiveTranslator ? translatorHint(effectiveTranslator) : null;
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
      translator:
        translationAvailable && effectiveTranslateTo && effectiveTranslator ? effectiveTranslator : null,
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
    cancelRequestedRef.current = false;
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
      if (cancelRequestedRef.current) {
        // Cancel = stop + discard what already reached the server
        const pending = getPendingUpload();
        if (pending) {
          try {
            await client.abortUpload(pending.upload_id);
          } catch {
            // already gone
          }
          clearPendingUpload();
        }
        setPendingUpload(null);
        setPaused(false);
        setStage(null);
        setProgressPct(0);
        setStatusMessage("Subida cancelada. El archivo sigue elegido por si querés volver a intentarlo.");
      } else if (err instanceof Error && /paused/i.test(err.message)) {
        setPendingUpload(getPendingUpload());
        setPaused(true);
        setStatusMessage("Subida pausada. Podés reanudarla cuando quieras.");
      } else {
        setPendingUpload(getPendingUpload());
        setError(
          describeError(err, "La subida falló. Probá de nuevo; si se cortó a mitad, se reanuda desde donde quedó.")
        );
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

  const handleCancel = () => {
    cancelRequestedRef.current = true;
    dedupAbortRef.current?.abort();
    uploadAbortRef.current?.abort();
  };

  const pickFile = (f: File | null) => {
    if (!f) {
      setSelectedFile(null);
      return;
    }
    const problem = validateMediaFile(f);
    if (problem) {
      setSelectedFile(null);
      setError({ message: problem, detail: null });
      return;
    }
    setSelectedFile(f);
    setError(null);
    setStatusMessage(null);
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
      setError({
        message: `Elegiste ${file.name}, pero la subida pendiente es de ${pendingUpload.name} (${formatMegabytes(pendingUpload.size)}). Elegí ese mismo archivo para reanudar.`,
        detail: null,
      });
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

  const handleDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    const f = e.dataTransfer.files?.[0];
    if (f) pickFile(f);
  };

  const fieldSelect = `${inputBase} mt-1 px-3 py-2`;

  return (
    <section
      aria-label="Nueva transcripción"
      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70 sm:p-5"
    >
      {pendingUpload && !busy && (
        <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100">
          <p className="font-medium">Tenés una subida a medio terminar</p>
          <p className="mt-1 text-sm text-amber-900 dark:text-amber-200/90">
            <strong>{pendingUpload.name}</strong> ({formatMegabytes(pendingUpload.size)}). Elegí el mismo archivo para
            seguir desde donde quedó.
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <input
              ref={resumeInputRef}
              type="file"
              tabIndex={-1}
              aria-hidden="true"
              className="sr-only"
              onChange={handleResumeFilePicked}
            />
            {selectedFile &&
            selectedFile.name === pendingUpload.name &&
            selectedFile.size === pendingUpload.size ? (
              <button
                type="button"
                onClick={() => void runUpload(selectedFile, pendingUpload)}
                className={`${btnPrimary} bg-amber-700 hover:bg-amber-800 dark:hover:bg-amber-600`}
              >
                Reanudar subida
              </button>
            ) : (
              <button
                type="button"
                onClick={() => resumeInputRef.current?.click()}
                className={`${btnPrimary} bg-amber-700 hover:bg-amber-800 dark:hover:bg-amber-600`}
              >
                Elegir el archivo y reanudar
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleDiscardPending()}
              className={`${btnSecondarySm} border-amber-400 text-amber-950 hover:bg-amber-100 dark:border-amber-400/40 dark:text-amber-100 dark:hover:bg-amber-900/40`}
            >
              Descartar
            </button>
          </div>
        </div>
      )}

      {/* Drop zone: a label for the file input, so it is reachable and opens with the keyboard */}
      <input
        id="upload-file"
        ref={fileInputRef}
        type="file"
        accept="audio/*,video/*,.mp3,.wav,.m4a,.ogg,.opus,.flac,.aac,.wma,.webm,.mp4,.mkv,.mov,.avi,.m4v"
        className="peer sr-only"
        disabled={busy}
        aria-describedby="upload-file-hint"
        onChange={(e) => {
          const f = e.target.files?.[0] || null;
          e.target.value = "";
          pickFile(f);
        }}
      />
      {selectedFile ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-indigo-300 bg-indigo-50/60 p-4 peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-500 dark:border-indigo-500/40 dark:bg-indigo-500/10">
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-slate-900 dark:text-white" title={selectedFile.name}>
              {selectedFile.name}
            </p>
            <p id="upload-file-hint" className={hintText}>
              {formatMegabytes(selectedFile.size)}
              {selectedFile.size > 20 * 1024 * 1024 ? " · se sube por partes y se puede pausar" : ""}
            </p>
          </div>
          {!busy && (
            <div className="flex gap-2">
              <label htmlFor="upload-file" className={`${btnSecondarySm} cursor-pointer`}>
                Cambiar
              </label>
              <button
                type="button"
                onClick={() => {
                  setSelectedFile(null);
                  setStatusMessage(null);
                  if (fileInputRef.current) fileInputRef.current.value = "";
                }}
                className={btnSecondarySm}
              >
                Quitar
              </button>
            </div>
          )}
        </div>
      ) : (
        <label
          htmlFor="upload-file"
          onDragOver={(e) => {
            e.preventDefault();
            if (!busy) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`block cursor-pointer rounded-xl border-2 border-dashed p-8 text-center transition-colors peer-focus-visible:border-indigo-600 peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-500/40 ${
            dragging
              ? "border-indigo-600 bg-indigo-50 dark:border-indigo-400 dark:bg-indigo-950/30"
              : "border-slate-400 bg-slate-50 hover:border-indigo-500 dark:border-slate-600 dark:bg-slate-950/60 dark:hover:border-indigo-400"
          }`}
        >
          <IconUpload className="mx-auto h-6 w-6 text-slate-600 dark:text-slate-300" />
          <span className="mt-2 block text-sm font-medium text-slate-900 dark:text-slate-100">
            Arrastrá un audio o video, o{" "}
            <span className="text-indigo-700 underline underline-offset-2 dark:text-indigo-300">elegí un archivo</span>
          </span>
          <span id="upload-file-hint" className={`mt-1 block ${hintText}`}>
            MP3, WAV, M4A, OGG, OPUS, FLAC, MP4, MKV, MOV o WEBM, hasta 5 GB
          </span>
        </label>
      )}

      {/* Options */}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="upload-language" className={labelText}>
            Idioma de la grabación
          </label>
          <select
            id="upload-language"
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            disabled={busy}
            className={fieldSelect}
          >
            {LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="upload-model" className={labelText}>
            Precisión
          </label>
          <select
            id="upload-model"
            value={modelSize}
            onChange={(e) => setModelSize(e.target.value)}
            disabled={busy}
            aria-describedby="upload-model-hint"
            className={fieldSelect}
          >
            {allowedModels.map((m) => (
              <option key={m} value={m} disabled={isModelUnavailable(m)}>
                {modelLabel(m)}
                {isModelUnavailable(m) ? " (no descargada en este servidor)" : ""}
              </option>
            ))}
          </select>
          <p id="upload-model-hint" className={`mt-1 ${hintText}`}>
            Más precisión tarda más.
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/60">
          <label className="flex items-center gap-2 text-sm font-medium text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={enableDiarization}
              disabled={busy || !diarizationAvailable}
              onChange={(e) => setEnableDiarization(e.target.checked)}
              aria-describedby="upload-diar-hint"
              className="h-4 w-4 rounded border-slate-400 text-indigo-600 dark:border-slate-600 dark:bg-slate-900"
            />
            <span>Separar quién habla</span>
          </label>
          {!diarizationAvailable ? (
            <p id="upload-diar-hint" className={`mt-1 ${hintText}`}>
              No está disponible en este servidor; avisale a quien administra Audio2text.
            </p>
          ) : (
            <>
            <p id="upload-diar-hint" className={`mt-1 ${hintText}`}>
              Marca cada fragmento con quién lo dijo.
            </p>
            {enableDiarization && (
              <div className="mt-3 space-y-3">
                <div>
                  <label htmlFor="upload-diar-model" className={labelText}>
                    Modelo para separar voces
                  </label>
                  <select
                    id="upload-diar-model"
                    value={effectiveDiarModel}
                    onChange={(e) => setDiarizationModel(e.target.value)}
                    disabled={busy}
                    className={fieldSelect}
                  >
                    {diarModelsAvailable.map((dm) => {
                      const baseLabel =
                        dm === "pyannote-community-1"
                          ? "Más preciso (pyannote community-1)"
                          : dm === "pyannote-3.1"
                          ? "Clásico (pyannote 3.1)"
                          : dm;
                      const suffix = isDiarModelUnavailable(dm) ? " (no descargado)" : "";
                      return (
                        <option key={dm} value={dm} disabled={isDiarModelUnavailable(dm)}>
                          {baseLabel}
                          {suffix}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div>
                  <label htmlFor="upload-num-speakers" className={labelText}>
                    Cuántas personas hablan{" "}
                    <span className="font-normal text-slate-600 dark:text-slate-400">(opcional)</span>
                  </label>
                  <input
                    id="upload-num-speakers"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={20}
                    value={numSpeakers}
                    onChange={(e) => setNumSpeakers(e.target.value)}
                    placeholder="Detectar"
                    className={`${inputBase} mt-1 px-3 py-2`}
                  />
                </div>
              </div>
            )}
            </>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/60">
          <label htmlFor="upload-translate" className={labelText}>
            Traducir al
          </label>
          <select
            id="upload-translate"
            value={effectiveTranslateTo}
            onChange={(e) => setTranslateTo(e.target.value)}
            disabled={busy || !translationAvailable}
            aria-describedby="upload-translate-hint"
            className={fieldSelect}
          >
            <option value="">No traducir</option>
            {availableTargetOptions.map(([tgt, isPivot]) => (
              <option key={tgt} value={tgt}>
                {languageName(tgt)}
                {isPivot ? " (pasando por inglés)" : ""}
              </option>
            ))}
          </select>
          <p id="upload-translate-hint" className={`mt-1 ${hintText}`}>
            {translationAvailable
              ? "El texto original se conserva."
              : "No hay traducciones instaladas en este servidor."}
          </p>
          {translatorOptions.length > 1 && (
            <div className="mt-3">
              <label htmlFor="upload-translator" className={labelText}>
                Traductor
              </label>
              <select
                id="upload-translator"
                value={effectiveTranslator}
                onChange={(e) => setTranslator(e.target.value)}
                disabled={busy}
                aria-describedby={effectiveTranslatorHint ? "upload-translator-hint" : undefined}
                className={fieldSelect}
              >
                {translatorOptions.map((t) => (
                  <option key={t.id} value={t.id}>
                    {translatorLabel(t.id)}
                  </option>
                ))}
              </select>
              {effectiveTranslatorHint && (
                <p id="upload-translator-hint" className={`mt-1 ${hintText}`}>
                  {effectiveTranslatorHint}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Advanced options */}
      <div className="mt-3">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          aria-expanded={showAdvanced}
          aria-controls="upload-advanced"
          className={`rounded-sm text-sm font-medium text-indigo-700 underline-offset-2 hover:underline dark:text-indigo-300 ${focusRing}`}
        >
          {showAdvanced ? "Ocultar opciones avanzadas" : "Opciones avanzadas"}
        </button>
        {showAdvanced && (
          <div
            id="upload-advanced"
            className="mt-2 grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/60 sm:grid-cols-3"
          >
            <div className="sm:col-span-2">
              <label htmlFor="upload-prompt" className={labelText}>
                Contexto de la grabación
              </label>
              <input
                id="upload-prompt"
                type="text"
                maxLength={500}
                value={initialPrompt}
                onChange={(e) => setInitialPrompt(e.target.value)}
                aria-describedby="upload-prompt-hint"
                placeholder="Ej.: reunión de equipo sobre el presupuesto 2027"
                className={`${inputBase} mt-1 px-3 py-2`}
              />
              <p id="upload-prompt-hint" className={`mt-1 ${hintText}`}>
                Ayuda a reconocer el tema y el estilo.
              </p>
            </div>
            <div>
              <label htmlFor="upload-track" className={labelText}>
                Pista de audio
              </label>
              <input
                id="upload-track"
                type="number"
                inputMode="numeric"
                min={0}
                max={32}
                value={audioTrack}
                onChange={(e) => setAudioTrack(Number(e.target.value) || 0)}
                aria-describedby="upload-track-hint"
                className={`${inputBase} mt-1 px-3 py-2`}
              />
              <p id="upload-track-hint" className={`mt-1 ${hintText}`}>
                Para videos con varias; 0 es la primera.
              </p>
            </div>
            <div className="sm:col-span-3">
              <label htmlFor="upload-hotwords" className={labelText}>
                Nombres y términos que deben reconocerse
              </label>
              <input
                id="upload-hotwords"
                type="text"
                value={hotwordsRaw}
                onChange={(e) => setHotwordsRaw(e.target.value)}
                aria-describedby="upload-hotwords-hint"
                placeholder="Ej.: Audio2text, ARCA, Ana Pérez"
                className={`${inputBase} mt-1 px-3 py-2`}
              />
              <p id="upload-hotwords-hint" className={`mt-1 ${hintText}`}>
                Separados por coma.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Dedup confirmation prompt */}
      {dedupPrompt && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 text-sm text-emerald-950 dark:border-emerald-500/40 dark:bg-emerald-950/30 dark:text-emerald-100"
        >
          <p className="font-medium">Este archivo ya se transcribió antes</p>
          <p className="mt-1 text-sm text-emerald-900 dark:text-emerald-200/90">
            Podés usar ese resultado y ahorrar unos{" "}
            {Math.max(1, Math.round((dedupPrompt.info.saved_seconds_estimate || 0) / 60))} min, o procesarlo de nuevo
            con las opciones elegidas.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => dedupPrompt.resolve("reuse")}
              className={`${btnPrimary} bg-emerald-700 hover:bg-emerald-800 dark:hover:bg-emerald-600`}
            >
              Usar el resultado anterior
            </button>
            <button
              type="button"
              onClick={() => dedupPrompt.resolve("force")}
              className={btnSecondarySm}
            >
              Procesar de nuevo
            </button>
          </div>
        </div>
      )}

      {/* Progress / status */}
      {(busy || paused || statusMessage) && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/80">
          <div className="flex items-center justify-between gap-3 text-sm text-slate-700 dark:text-slate-300">
            <span role="status">{statusMessage || "Procesando…"}</span>
            {(busy || paused) && <span className="tabular-nums">{progressPct} %</span>}
          </div>
          {(busy || paused) && (
            <div
              role="progressbar"
              aria-label="Progreso de la subida"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPct}
              className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
            >
              <div
                className="h-full bg-indigo-600 transition-[width] duration-200 dark:bg-indigo-400"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
          <div className="mt-2.5 flex flex-wrap gap-2">
            {busy && stage === "hashing_full" && (
              <button
                type="button"
                onClick={handleSkipVerification}
                title="Deja de buscar si este archivo ya se transcribió antes y lo sube directamente"
                className={btnSecondarySm}
              >
                Saltear la comprobación de duplicados
              </button>
            )}
            {busy && stage === "uploading" && selectedFile && selectedFile.size > 20 * 1024 * 1024 && (
              <button
                type="button"
                onClick={handlePause}
                className={btnSecondarySm}
              >
                Pausar subida
              </button>
            )}
            {busy && (
              <button
                type="button"
                onClick={handleCancel}
                className={`${btnSecondarySm} border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-500/40 dark:text-rose-300 dark:hover:bg-rose-950/40`}
              >
                Cancelar subida
              </button>
            )}
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
        >
          <p>{error.message}</p>
          {error.detail && (
            <details className="mt-1 text-xs">
              <summary className={`cursor-pointer rounded-sm ${focusRing}`}>Detalle técnico</summary>
              <p className="mt-1 break-all font-mono">{error.detail}</p>
            </details>
          )}
        </div>
      )}

      <div className="mt-4 flex justify-end">
        <button
          type="button"
          disabled={!selectedFile || busy}
          onClick={() => selectedFile && void runUpload(selectedFile, null)}
          className={`${btnPrimary} px-5`}
        >
          {busy ? "Subiendo…" : "Transcribir"}
        </button>
      </div>
    </section>
  );
};
