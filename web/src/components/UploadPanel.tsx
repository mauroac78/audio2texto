import React, { useEffect, useRef, useState } from "react";
import {
  ApiClientError,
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
import { QueuedFile, UploadFileList } from "./UploadFileList";
import { Wave } from "./Wave";
import {
  clearPendingUpload,
  getPendingUpload,
  PendingUploadRecord,
  uploadFileSmart,
  UploadStage,
} from "../lib/uploader";

const EXPORT_FORMATS = ["txt", "docx", "srt", "vtt", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
const EXPORT_PREF_KEY = "a2t_pref_export_format";

export function getPreferredExportFormat(): ExportFormat {
  const val = localStorage.getItem(EXPORT_PREF_KEY);
  return EXPORT_FORMATS.find((f) => f === val) ?? "txt";
}

interface UploadPanelProps {
  client: Audio2TextClient;
  systemStatus: SystemStatus | null;
  /** Called as each file gets in the queue. */
  onJobCreated: (job: JobSummary) => void;
  /** Every file was uploaded. */
  onFinished: (jobs: JobSummary[]) => void;
  /** Beside the button that starts. */
  footer?: React.ReactNode;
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

/** Only this file is at fault: the rest of the list goes on. */
const FILE_PROBLEMS = new Set([
  "INVALID_MEDIA",
  "UNSUPPORTED_CONTAINER",
  "UNSUPPORTED_EXTENSION",
  "MEDIA_TOO_LONG",
  "FILE_TOO_LARGE",
  "PAYLOAD_TOO_LARGE",
  "UPLOAD_SIZE_MISMATCH",
]);

const sameFile = (a: { name: string; size: number; lastModified: number }, b: typeof a) =>
  a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

export const UploadPanel: React.FC<UploadPanelProps> = ({
  client,
  systemStatus,
  onJobCreated,
  onFinished,
  footer,
}) => {
  const [items, setItems] = useState<QueuedFile[]>([]);
  const nextIdRef = useRef(1);
  // Which one of how many is being uploaded
  const [position, setPosition] = useState<{ n: number; of: number } | null>(null);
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

  const setItem = (id: number, changes: Partial<QueuedFile>) =>
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...changes } : i)));

  /** Uploads the files one after another. ``resumeRecord`` belongs to the first one. */
  const runUpload = async (queue: QueuedFile[], resumeRecord: PendingUploadRecord | null) => {
    const several = queue.length > 1;
    const options = buildOptions();
    setBusy(true);
    setPaused(false);
    setError(null);
    cancelRequestedRef.current = false;
    setItems((prev) => prev.map((i) => ({ ...i, state: "waiting", problem: undefined })));

    const upCtrl = new AbortController();
    uploadAbortRef.current = upCtrl;
    const created: JobSummary[] = [];

    try {
      for (const [index, item] of queue.entries()) {
        const resume = index === 0 ? resumeRecord : null;
        // Cancelled while a small file, which goes in one piece, was on its way
        if (cancelRequestedRef.current) throw new Error("cancelled");
        const dedupCtrl = new AbortController();
        dedupAbortRef.current = dedupCtrl;
        setPosition(several ? { n: index + 1, of: queue.length } : null);
        setItem(item.id, { state: "uploading" });
        setProgressPct(0);
        setStatusMessage(resume ? "Reanudando subida…" : "Preparando archivo…");
        try {
          const job = await uploadFileSmart({
            client,
            file: item.file,
            options: resume ? resume.options : options,
            resumePending: resume,
            signal: upCtrl.signal,
            dedupSignal: dedupCtrl.signal,
            channels: systemStatus?.upload_channels ?? 0,
            onStageChange: (st, msg) => {
              setStage(st);
              setStatusMessage(msg);
            },
            onProgress: (pct) => setProgressPct(pct),
            // With several files nobody is waiting beside each one: the earlier result is used
            confirmDedupAction: several
              ? undefined
              : (info) =>
                  new Promise<"reuse" | "force">((resolve) => {
                    setDedupPrompt({ info, resolve });
                  }),
          });
          setDedupPrompt(null);
          created.push(job);
          setItem(item.id, { state: "done" });
          onJobCreated(job);
        } catch (err) {
          if (!several || cancelRequestedRef.current || !(err instanceof ApiClientError) || !FILE_PROBLEMS.has(err.code)) {
            throw err;
          }
          setItem(item.id, { state: "failed", problem: describeError(err, "No se pudo subir.").message });
          await discardPending();
        }
      }
      setPendingUpload(getPendingUpload());
      setStage(null);
      setProgressPct(0);
      const failed = queue.length - created.length;
      setItems((prev) => prev.filter((i) => i.state === "failed"));
      setStatusMessage(
        failed > 0
          ? `${created.length === 1 ? "Se subió" : "Se subieron"} ${created.length} de ${queue.length}. ${
              failed === 1 ? "El que queda" : "Los que quedan"
            } en la lista no se ${failed === 1 ? "pudo" : "pudieron"} subir.`
          : null
      );
      if (failed === 0) onFinished(created);
    } catch (err) {
      setDedupPrompt(null);
      if (cancelRequestedRef.current) {
        // Cancel = stop + discard what already reached the server
        await discardPending();
        setPendingUpload(null);
        setPaused(false);
        setStage(null);
        setProgressPct(0);
        setStatusMessage(
          several
            ? `Subida cancelada.${created.length > 0 ? ` Ya se ${created.length === 1 ? "había subido 1" : `habían subido ${created.length}`}.` : ""} El resto sigue en la lista por si querés volver a intentarlo.`
            : "Subida cancelada. El archivo sigue elegido por si querés volver a intentarlo."
        );
      } else if (err instanceof Error && /paused/i.test(err.message)) {
        setPendingUpload(getPendingUpload());
        setPaused(true);
        setStatusMessage("Subida pausada. Podés reanudarla cuando quieras.");
      } else {
        setPendingUpload(getPendingUpload());
        setStatusMessage(null);
        setError(
          describeError(err, "La subida falló. Probá de nuevo; si se cortó a mitad, se reanuda desde donde quedó.")
        );
      }
      // What was uploaded leaves the list; the rest waits there for another try
      setItems((prev) =>
        prev.filter((i) => i.state !== "done").map((i) => (i.state === "uploading" ? { ...i, state: "waiting" } : i))
      );
    } finally {
      setBusy(false);
      setPosition(null);
      uploadAbortRef.current = null;
      dedupAbortRef.current = null;
    }
  };

  const discardPending = async () => {
    const pending = getPendingUpload();
    if (!pending) return;
    try {
      await client.abortUpload(pending.upload_id);
    } catch {
      // already gone
    }
    clearPendingUpload();
  };

  // Closing the page would lose what has not been uploaded yet
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  const pendingItem = pendingUpload ? items.find((i) => sameFile(i.file, pendingUpload)) : undefined;
  /** Uploads what is in the list, first the one that was left halfway. */
  const start = () => {
    if (items.length === 0) return;
    if (pendingItem) void runUpload([pendingItem, ...items.filter((i) => i !== pendingItem)], pendingUpload);
    else void runUpload(items, null);
  };
  const current = items.find((i) => i.state === "uploading");

  const handlePause = () => {
    uploadAbortRef.current?.abort();
  };

  const handleCancel = () => {
    cancelRequestedRef.current = true;
    dedupAbortRef.current?.abort();
    uploadAbortRef.current?.abort();
  };

  const addFiles = (files: File[]) => {
    if (files.length === 0) return;
    const bad = files.filter((f) => validateMediaFile(f) !== null);
    const good = files.filter((f) => !bad.includes(f));
    setItems((prev) => {
      const next = [...prev];
      for (const file of good) {
        if (!next.some((i) => sameFile(i.file, file))) next.push({ id: nextIdRef.current++, file, state: "waiting" });
      }
      return next;
    });
    setError(
      bad.length === 0
        ? null
        : bad.length === 1
        ? { message: validateMediaFile(bad[0])!, detail: null }
        : { message: `No se agregaron ${bad.length} archivos: no parecen audios ni videos, están vacíos o pesan más de 5 GB.`, detail: bad.map((f) => f.name).join(", ") }
    );
    if (good.length > 0) setStatusMessage(null);
  };

  const handleSkipVerification = () => {
    dedupAbortRef.current?.abort();
  };

  const handleResumeFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !pendingUpload) return;
    if (!sameFile(file, pendingUpload)) {
      setError({
        message: `Elegiste ${file.name}, pero la subida pendiente es de ${pendingUpload.name} (${formatMegabytes(pendingUpload.size)}). Elegí ese mismo archivo para reanudar.`,
        detail: null,
      });
      return;
    }
    const item: QueuedFile = { id: nextIdRef.current++, file, state: "waiting" };
    setItems([item, ...items]);
    void runUpload([item, ...items], pendingUpload);
  };

  const handleDiscardPending = async () => {
    await discardPending();
    setPendingUpload(null);
    setPaused(false);
    setStatusMessage(null);
  };

  const handleDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    addFiles(Array.from(e.dataTransfer.files ?? []));
  };

  const fieldSelect = `${inputBase} mt-1 px-3 py-2`;

  return (
    <section
      aria-label="Nueva transcripción"
      className="rounded-2xl border border-ink-200 bg-white p-4 shadow-sm dark:border-ink-800 dark:bg-ink-900/70 sm:p-5"
    >
      {pendingUpload && !busy && (
        <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100">
          <p className="font-medium">Tenés una subida a medio terminar</p>
          <p className="mt-1 text-sm text-amber-900 dark:text-amber-200/90">
            <strong>{pendingUpload.name}</strong> ({formatMegabytes(pendingUpload.size)}).{" "}
            {pendingItem ? "Podés seguir desde donde quedó." : "Elegí el mismo archivo para seguir desde donde quedó."}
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
            {pendingItem ? (
              <button
                type="button"
                onClick={start}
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
        multiple
        accept="audio/*,video/*,.mp3,.wav,.m4a,.ogg,.opus,.flac,.aac,.wma,.webm,.mp4,.mkv,.mov,.avi,.m4v"
        className="peer sr-only"
        disabled={busy}
        aria-describedby="upload-file-hint"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          addFiles(files);
        }}
      />
      {items.length > 0 ? (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleDrop}
          className="rounded-xl border border-brand-300 bg-brand-50/60 p-4 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 dark:border-brand-500/40 dark:bg-brand-500/10"
        >
          <UploadFileList
            items={items}
            busy={busy}
            inputId="upload-file"
            hintId="upload-file-hint"
            onRemove={(id) => {
              setItems((prev) => prev.filter((i) => i.id !== id));
              setStatusMessage(null);
            }}
            onClear={() => {
              setItems([]);
              setStatusMessage(null);
            }}
          />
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
          className={`block cursor-pointer rounded-xl border-2 border-dashed p-8 text-center transition-colors peer-focus-visible:border-brand-600 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/40 ${
            dragging
              ? "border-brand-600 bg-brand-50 dark:border-brand-400 dark:bg-brand-950/30"
              : "border-ink-400 bg-ink-50 hover:border-brand-500 dark:border-ink-600 dark:bg-ink-950/60 dark:hover:border-brand-400"
          }`}
        >
          <Wave className="mx-auto h-8 w-28" />
          <span className="mt-2 block text-sm font-medium text-ink-900 dark:text-ink-100">
            Arrastrá audios o videos, o{" "}
            <span className="text-brand-700 underline underline-offset-2 dark:text-brand-300">elegí los archivos</span>
          </span>
          <span id="upload-file-hint" className={`mt-1 block ${hintText}`}>
            MP3, WAV, M4A, OGG, OPUS, FLAC, MP4, MKV, MOV o WEBM, hasta 5 GB cada uno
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

        <div className="rounded-lg border border-ink-200 bg-ink-50 p-3 dark:border-ink-800 dark:bg-ink-950/60">
          <label className="flex items-center gap-2 text-sm font-medium text-ink-800 dark:text-ink-200">
            <input
              type="checkbox"
              checked={enableDiarization}
              disabled={busy || !diarizationAvailable}
              onChange={(e) => setEnableDiarization(e.target.checked)}
              aria-describedby="upload-diar-hint"
              className="h-4 w-4 rounded border-ink-400 text-brand-600 dark:border-ink-600 dark:bg-ink-900"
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
                    <span className="font-normal text-ink-600 dark:text-ink-400">(opcional)</span>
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

        <div className="rounded-lg border border-ink-200 bg-ink-50 p-3 dark:border-ink-800 dark:bg-ink-950/60">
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
          className={`rounded-sm text-sm font-medium text-brand-700 underline-offset-2 hover:underline dark:text-brand-300 ${focusRing}`}
        >
          {showAdvanced ? "Ocultar opciones avanzadas" : "Opciones avanzadas"}
        </button>
        {showAdvanced && (
          <div
            id="upload-advanced"
            className="mt-2 grid grid-cols-1 gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-800 dark:bg-ink-950/60 sm:grid-cols-3"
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
        <div className="mt-4 rounded-xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-800 dark:bg-ink-950/80">
          <div className="flex items-center justify-between gap-3 text-sm text-ink-700 dark:text-ink-300">
            <span role="status">
              {position ? `Archivo ${position.n} de ${position.of}: ` : ""}
              {statusMessage || "Procesando…"}
            </span>
            {(busy || paused) && <span className="tabular-nums">{progressPct} %</span>}
          </div>
          {(busy || paused) && (
            <div
              role="progressbar"
              aria-label="Progreso de la subida"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPct}
              className="mt-2 h-2 w-full overflow-hidden rounded-full bg-ink-200 dark:bg-ink-800"
            >
              <div
                className="h-full bg-gradient-to-r from-brand-500 to-brand-700 dark:from-brand-500 dark:to-brand-300 transition-[width] duration-200"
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
            {busy && stage === "uploading" && current && current.file.size > 20 * 1024 * 1024 && (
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

      <div className="mt-4 flex flex-wrap items-center justify-end gap-x-4 gap-y-3">
        {footer && <div className="min-w-0 flex-1 basis-60">{footer}</div>}
        <button type="button" disabled={items.length === 0 || busy} onClick={start} className={`${btnPrimary} px-5`}>
          {busy ? "Subiendo…" : items.length > 1 ? `Transcribir ${items.length} archivos` : "Transcribir"}
        </button>
      </div>
    </section>
  );
};
