/** Translators installed on the server, as `capabilities.translators` lists them. */
export interface TranslatorInfo {
  id: string;
  pairs: Array<{ source: string; target: string; pivot?: boolean }>;
}

const TRANSLATORS: Record<string, { name: string; label: string; hint: string }> = {
  hymt3: {
    name: "Hy-MT3",
    label: "Mejor calidad · Hy-MT3",
    hint: "Traducción más natural. Tarda unos minutos por hora de audio.",
  },
  argos: {
    name: "Argos",
    label: "Rápida · Argos",
    hint: "Traduce en segundos, con un resultado más literal.",
  },
};

/** Short name, for summaries: "Hy-MT3". */
export function translatorName(id: string | null | undefined): string {
  if (!id) return "";
  return TRANSLATORS[id]?.name ?? id;
}

/** Name for the picker: "Mejor calidad · Hy-MT3". */
export function translatorLabel(id: string): string {
  return TRANSLATORS[id]?.label ?? id;
}

export function translatorHint(id: string): string | null {
  return TRANSLATORS[id]?.hint ?? null;
}

/** Translators that can translate into `target`, from `source` when the recording's language is set. */
export function translatorsFor(
  translators: TranslatorInfo[],
  source: string,
  target: string
): TranslatorInfo[] {
  if (!target) return [];
  const tgt = target.toLowerCase();
  const src = source.toLowerCase();
  return translators.filter((t) =>
    t.pairs.some((p) => p.target.toLowerCase() === tgt && (!src || p.source.toLowerCase() === src))
  );
}

/** The one chosen if it can still be used, else the server default, else the first that can. */
export function pickTranslator(
  options: TranslatorInfo[],
  wanted: string,
  serverDefault: string | null | undefined
): string {
  if (wanted && options.some((t) => t.id === wanted)) return wanted;
  if (serverDefault && options.some((t) => t.id === serverDefault)) return serverDefault;
  return options[0]?.id ?? "";
}
