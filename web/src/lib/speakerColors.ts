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

// Voices never use the brand violet (it marks actions and the current state) nor amber and yellow
// (they mark fragments to review and search matches), so a voice can't be mistaken for either.
const PALETTES: SpeakerPalette[] = [
  {
    key: "rose",
    borderHex: "#F43F5E",
    barPlayedHex: "#E11D48",
    barUpcomingHex: "#FDA4AF",
    capsuleBgLightHex: "rgba(255, 228, 230, 0.78)",
    capsuleBgDarkHex: "rgba(244, 63, 94, 0.16)",
    dotClass: "bg-rose-500",
    textClass: "text-rose-700 dark:text-rose-300",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-200 dark:border-rose-500/30",
    spokenWordClass: "text-ink-950 dark:text-white",
    activeWordClass: "rounded-sm bg-rose-200 text-ink-950 shadow-[0_0_0_2px] shadow-rose-200 dark:bg-rose-400 dark:text-ink-950 dark:shadow-rose-400",
  },
  {
    key: "blue",
    borderHex: "#3B82F6",
    barPlayedHex: "#2563EB",
    barUpcomingHex: "#93C5FD",
    capsuleBgLightHex: "rgba(219, 234, 254, 0.78)",
    capsuleBgDarkHex: "rgba(59, 130, 246, 0.16)",
    dotClass: "bg-blue-500",
    textClass: "text-blue-700 dark:text-blue-300",
    badgeClass: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-500/15 dark:text-blue-200 dark:border-blue-500/30",
    spokenWordClass: "text-ink-950 dark:text-white",
    activeWordClass: "rounded-sm bg-blue-200 text-ink-950 shadow-[0_0_0_2px] shadow-blue-200 dark:bg-blue-400 dark:text-ink-950 dark:shadow-blue-400",
  },
  {
    key: "emerald",
    borderHex: "#10B981",
    barPlayedHex: "#059669",
    barUpcomingHex: "#6EE7B7",
    capsuleBgLightHex: "rgba(209, 250, 229, 0.78)",
    capsuleBgDarkHex: "rgba(16, 185, 129, 0.16)",
    dotClass: "bg-emerald-500",
    textClass: "text-emerald-700 dark:text-emerald-300",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-200 dark:border-emerald-500/30",
    spokenWordClass: "text-ink-950 dark:text-white",
    activeWordClass: "rounded-sm bg-emerald-200 text-ink-950 shadow-[0_0_0_2px] shadow-emerald-200 dark:bg-emerald-400 dark:text-ink-950 dark:shadow-emerald-400",
  },
  {
    key: "fuchsia",
    borderHex: "#D946EF",
    barPlayedHex: "#C026D3",
    barUpcomingHex: "#F0ABFC",
    capsuleBgLightHex: "rgba(250, 232, 255, 0.78)",
    capsuleBgDarkHex: "rgba(217, 70, 239, 0.16)",
    dotClass: "bg-fuchsia-500",
    textClass: "text-fuchsia-700 dark:text-fuchsia-300",
    badgeClass: "bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200 dark:bg-fuchsia-500/15 dark:text-fuchsia-200 dark:border-fuchsia-500/30",
    spokenWordClass: "text-ink-950 dark:text-white",
    activeWordClass: "rounded-sm bg-fuchsia-200 text-ink-950 shadow-[0_0_0_2px] shadow-fuchsia-200 dark:bg-fuchsia-400 dark:text-ink-950 dark:shadow-fuchsia-400",
  },
  {
    key: "cyan",
    borderHex: "#06B6D4",
    barPlayedHex: "#0891B2",
    barUpcomingHex: "#67E8F9",
    capsuleBgLightHex: "rgba(207, 250, 254, 0.78)",
    capsuleBgDarkHex: "rgba(6, 182, 212, 0.16)",
    dotClass: "bg-cyan-500",
    textClass: "text-cyan-700 dark:text-cyan-300",
    badgeClass: "bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-500/15 dark:text-cyan-200 dark:border-cyan-500/30",
    spokenWordClass: "text-ink-950 dark:text-white",
    activeWordClass: "rounded-sm bg-cyan-200 text-ink-950 shadow-[0_0_0_2px] shadow-cyan-200 dark:bg-cyan-400 dark:text-ink-950 dark:shadow-cyan-400",
  },
  {
    key: "lime",
    borderHex: "#84CC16",
    barPlayedHex: "#65A30D",
    barUpcomingHex: "#BEF264",
    capsuleBgLightHex: "rgba(236, 252, 203, 0.78)",
    capsuleBgDarkHex: "rgba(132, 204, 22, 0.16)",
    dotClass: "bg-lime-500",
    textClass: "text-lime-700 dark:text-lime-300",
    badgeClass: "bg-lime-50 text-lime-700 border-lime-200 dark:bg-lime-500/15 dark:text-lime-200 dark:border-lime-500/30",
    spokenWordClass: "text-ink-950 dark:text-white",
    activeWordClass: "rounded-sm bg-lime-200 text-ink-950 shadow-[0_0_0_2px] shadow-lime-200 dark:bg-lime-400 dark:text-ink-950 dark:shadow-lime-400",
  }
];

/** Transcripts without separated voices read in the brand color. */
const NEUTRAL: SpeakerPalette =
{
    key: "brand",
    borderHex: "#8B5CF6",
    barPlayedHex: "#7C3AED",
    barUpcomingHex: "#C4B5FD",
    capsuleBgLightHex: "rgba(237, 233, 254, 0.78)",
    capsuleBgDarkHex: "rgba(139, 92, 246, 0.16)",
    dotClass: "bg-brand-500",
    textClass: "text-brand-700 dark:text-brand-300",
    badgeClass: "bg-brand-50 text-brand-700 border-brand-200 dark:bg-brand-500/15 dark:text-brand-200 dark:border-brand-500/30",
    spokenWordClass: "text-ink-950 dark:text-white",
    activeWordClass: "rounded-sm bg-brand-200 text-ink-950 shadow-[0_0_0_2px] shadow-brand-200 dark:bg-brand-400 dark:text-ink-950 dark:shadow-brand-400",
  };

export function getSpeakerPalette(speakerId: string | null | undefined): SpeakerPalette {
  if (!speakerId) {
    return NEUTRAL;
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
