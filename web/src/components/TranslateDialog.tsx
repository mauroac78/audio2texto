import React, { useEffect, useState } from "react";
import type { SystemStatus } from "../api/client";
import { languageName } from "../lib/format";
import { pickTranslator, translationTargets, translatorHint, translatorLabel, translatorsFor } from "../lib/translators";
import { btnPrimary, btnSecondary, hintText, inputBase, labelText } from "../lib/ui";
import { Dialog } from "./Dialog";

type Capabilities = SystemStatus["capabilities"];

interface TranslateDialogProps {
  open: boolean;
  /** Language of the recording, as it was detected. */
  sourceLanguage: string | null | undefined;
  /** Language of the translation it already has, if any: the new one replaces it. */
  currentTranslation: string | null | undefined;
  capabilities: Capabilities | null | undefined;
  onClose: () => void;
  /** Rejects with a message to show when the server says no. */
  onTranslate: (translateTo: string, translator: string | null) => Promise<void>;
}

const fieldSelect = `${inputBase} mt-1 w-full px-3 py-2`;

/** Translate a finished transcript from its saved text: no need to upload the audio again. */
export const TranslateDialog: React.FC<TranslateDialogProps> = ({
  open,
  sourceLanguage,
  currentTranslation,
  capabilities,
  onClose,
  onTranslate,
}) => {
  const source = (sourceLanguage || "").toLowerCase();
  const current = (currentTranslation || "").toLowerCase();
  const targets = translationTargets(capabilities?.translation_pairs || [], source).sort(([a], [b]) =>
    languageName(a).localeCompare(languageName(b), "es")
  );
  const firstChoice =
    targets.find(([t]) => t === "en" && t !== current)?.[0] ?? targets.find(([t]) => t !== current)?.[0] ?? "";

  const [target, setTarget] = useState(firstChoice);
  const [translator, setTranslator] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTarget(firstChoice);
      setTranslator("");
      setError(null);
      setBusy(false);
    }
    // Only when it opens: afterwards the person chooses
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const effectiveTarget = targets.some(([t]) => t === target) ? target : firstChoice;
  const translatorOptions = translatorsFor(capabilities?.translators || [], source, effectiveTarget);
  const effectiveTranslator = pickTranslator(translatorOptions, translator, capabilities?.default_translator);
  const hint = effectiveTranslator ? translatorHint(effectiveTranslator) : null;
  const sourceName = languageName(source) || "el idioma de la grabación";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveTarget || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onTranslate(effectiveTarget, effectiveTranslator || null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "No se pudo empezar a traducir. Probá de nuevo.");
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      title={current ? "Traducir a otro idioma" : "Traducir"}
      description="Se traduce el texto como está ahora, con tus correcciones y los nombres de los hablantes. No hace falta volver a subir el audio."
      panelClassName="w-full max-w-md p-6"
    >
      {targets.length === 0 ? (
        <>
          <p className="text-sm text-ink-700 dark:text-ink-300">
            Este servidor no tiene un traductor instalado para el {sourceName.toLowerCase()}.
          </p>
          <div className="mt-5 flex justify-end">
            <button type="button" onClick={onClose} className={btnSecondary}>
              Cerrar
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={(e) => void submit(e)}>
          <label htmlFor="translate-to" className={labelText}>
            Traducir al
          </label>
          <select
            id="translate-to"
            value={effectiveTarget}
            onChange={(e) => setTarget(e.target.value)}
            disabled={busy}
            className={fieldSelect}
          >
            {targets.map(([tgt, isPivot]) => (
              <option key={tgt} value={tgt}>
                {languageName(tgt)}
                {isPivot ? " (pasando por inglés)" : ""}
                {tgt === current ? " (otra vez)" : ""}
              </option>
            ))}
          </select>

          {translatorOptions.length > 1 && (
            <div className="mt-4">
              <label htmlFor="translate-with" className={labelText}>
                Traductor
              </label>
              <select
                id="translate-with"
                value={effectiveTranslator}
                onChange={(e) => setTranslator(e.target.value)}
                disabled={busy}
                aria-describedby={hint ? "translate-with-hint" : undefined}
                className={fieldSelect}
              >
                {translatorOptions.map((t) => (
                  <option key={t.id} value={t.id}>
                    {translatorLabel(t.id)}
                  </option>
                ))}
              </select>
              {hint && (
                <p id="translate-with-hint" className={`mt-1 ${hintText}`}>
                  {hint}
                </p>
              )}
            </div>
          )}

          {current && (
            <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
              Reemplaza la traducción al {languageName(current).toLowerCase()}, con las correcciones que le hayas
              hecho.
            </p>
          )}

          <p className={`mt-4 ${hintText}`}>
            Mientras se traduce, la transcripción no se puede corregir. Si cancelás, queda como estaba.
          </p>

          {error && (
            <p role="alert" className="mt-3 text-sm text-rose-700 dark:text-rose-300">
              {error}
            </p>
          )}

          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={busy} className={btnSecondary}>
              Cancelar
            </button>
            <button type="submit" disabled={busy || !effectiveTarget} className={btnPrimary}>
              {busy ? "Enviando…" : "Traducir"}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
};
