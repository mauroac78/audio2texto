export interface SpeakerPalette {
  key: string;
  borderHex: string;
  barPlayedHex: string;
  barUpcomingHex: string;
  capsuleBgLightHex: string;
  capsuleBgDarkHex: string;
  dotClass: string;
  textClass: string;
  badgeClass: string;
  spokenWordClass: string;
  activeWordClass: string;
}

const PALETTES: SpeakerPalette[] = [
  {
    key: "rose",
    borderHex: "#F43F5E",
    barPlayedHex: "#E11D48",
    barUpcomingHex: "#FDA4AF",
    capsuleBgLightHex: "rgba(255, 228, 230, 0.72)",
    capsuleBgDarkHex: "rgba(244, 63, 94, 0.16)",
    dotClass: "bg-rose-500",
    textClass: "text-rose-600 dark:text-rose-300",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-200 dark:border-rose-500/30",
    spokenWordClass: "rounded-sm bg-rose-100/90 text-slate-900 dark:bg-rose-500/25 dark:text-rose-100",
    activeWordClass: "inline-block rounded bg-rose-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-rose-400 dark:text-slate-950",
  },
  {
    key: "indigo",
    borderHex: "#6366F1",
    barPlayedHex: "#4F46E5",
    barUpcomingHex: "#A5B4FC",
    capsuleBgLightHex: "rgba(224, 231, 255, 0.75)",
    capsuleBgDarkHex: "rgba(99, 102, 241, 0.18)",
    dotClass: "bg-indigo-500",
    textClass: "text-indigo-600 dark:text-indigo-300",
    badgeClass: "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-200 dark:border-indigo-500/30",
    spokenWordClass: "rounded-sm bg-indigo-100/90 text-slate-900 dark:bg-indigo-500/25 dark:text-indigo-100",
    activeWordClass: "inline-block rounded bg-indigo-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-indigo-400 dark:text-slate-950",
  },
  {
    key: "emerald",
    borderHex: "#10B981",
    barPlayedHex: "#059669",
    barUpcomingHex: "#6EE7B7",
    capsuleBgLightHex: "rgba(209, 250, 229, 0.75)",
    capsuleBgDarkHex: "rgba(16, 185, 129, 0.16)",
    dotClass: "bg-emerald-500",
    textClass: "text-emerald-600 dark:text-emerald-300",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-200 dark:border-emerald-500/30",
    spokenWordClass: "rounded-sm bg-emerald-100/90 text-slate-900 dark:bg-emerald-500/25 dark:text-emerald-100",
    activeWordClass: "inline-block rounded bg-emerald-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-emerald-400 dark:text-slate-950",
  },
  {
    key: "amber",
    borderHex: "#F59E0B",
    barPlayedHex: "#D97706",
    barUpcomingHex: "#FCD34D",
    capsuleBgLightHex: "rgba(254, 243, 199, 0.78)",
    capsuleBgDarkHex: "rgba(245, 158, 11, 0.16)",
    dotClass: "bg-amber-500",
    textClass: "text-amber-600 dark:text-amber-300",
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-200 dark:border-amber-500/30",
    spokenWordClass: "rounded-sm bg-amber-100/95 text-slate-900 dark:bg-amber-500/25 dark:text-amber-100",
    activeWordClass: "inline-block rounded bg-amber-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-amber-400 dark:text-slate-950",
  },
  {
    key: "violet",
    borderHex: "#8B5CF6",
    barPlayedHex: "#7C3AED",
    barUpcomingHex: "#C4B5FD",
    capsuleBgLightHex: "rgba(237, 233, 254, 0.78)",
    capsuleBgDarkHex: "rgba(139, 92, 246, 0.18)",
    dotClass: "bg-violet-500",
    textClass: "text-violet-600 dark:text-violet-300",
    badgeClass: "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/15 dark:text-violet-200 dark:border-violet-500/30",
    spokenWordClass: "rounded-sm bg-violet-100/90 text-slate-900 dark:bg-violet-500/25 dark:text-violet-100",
    activeWordClass: "inline-block rounded bg-violet-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-violet-400 dark:text-slate-950",
  },
  {
    key: "cyan",
    borderHex: "#06B6D4",
    barPlayedHex: "#0891B2",
    barUpcomingHex: "#67E8F9",
    capsuleBgLightHex: "rgba(207, 250, 254, 0.78)",
    capsuleBgDarkHex: "rgba(6, 182, 212, 0.16)",
    dotClass: "bg-cyan-500",
    textClass: "text-cyan-600 dark:text-cyan-300",
    badgeClass: "bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-500/15 dark:text-cyan-200 dark:border-cyan-500/30",
    spokenWordClass: "rounded-sm bg-cyan-100/90 text-slate-900 dark:bg-cyan-500/25 dark:text-cyan-100",
    activeWordClass: "inline-block rounded bg-cyan-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-cyan-400 dark:text-slate-950",
  },
];

export function getSpeakerPalette(speakerId: string | null | undefined): SpeakerPalette {
  if (!speakerId) {
    return PALETTES[1]; // Neutral indigo when non-diarized
  }
  const match = speakerId.match(/(\d+)$/);
  let idx = 0;
  if (match) {
    idx = Number(match[1]);
  } else {
    for (let i = 0; i < speakerId.length; i += 1) {
      idx = (idx * 31 + speakerId.charCodeAt(i)) >>> 0;
    }
  }
  return PALETTES[idx % PALETTES.length];
}
