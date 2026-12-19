// Shared control styles: one primary button, one focus ring, one chip, used across the app.
// The brand accent is the violet of the logo in both themes (white on brand-600 is 5.7:1).

export const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-ink-900";

const btnBase = `inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

export const btnPrimary = `${btnBase} bg-brand-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 dark:hover:bg-brand-500`;

export const btnSecondary = `${btnBase} border border-ink-300 bg-white px-3 py-2 text-sm text-ink-700 hover:bg-ink-50 hover:text-ink-900 dark:border-ink-700 dark:bg-ink-900 dark:text-ink-200 dark:hover:bg-ink-800 dark:hover:text-white`;

export const btnSecondarySm = `${btnBase} border border-ink-300 bg-white px-2.5 py-1.5 text-xs text-ink-700 hover:bg-ink-50 hover:text-ink-900 dark:border-ink-700 dark:bg-ink-900 dark:text-ink-200 dark:hover:bg-ink-800 dark:hover:text-white`;

export const btnDanger = `${btnBase} bg-rose-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-rose-700 dark:hover:bg-rose-500`;

export const btnGhostIcon = `${btnBase} h-9 w-9 shrink-0 text-ink-600 hover:bg-ink-100 hover:text-ink-900 dark:text-ink-300 dark:hover:bg-ink-800 dark:hover:text-white`;

/** Pressed state for toggle buttons (aria-pressed) and the selected option of segmented controls. */
export const toggleOn =
  "border-brand-300 bg-brand-50 text-brand-800 dark:border-brand-500/50 dark:bg-brand-500/15 dark:text-brand-100";
export const toggleOff =
  "border-ink-300 bg-white text-ink-700 hover:bg-ink-50 dark:border-ink-700 dark:bg-ink-900 dark:text-ink-200 dark:hover:bg-ink-800";

export const inputBase =
  "w-full rounded-lg border border-ink-400 bg-white text-sm text-ink-900 placeholder-ink-500 transition-colors focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-60 dark:border-ink-600 dark:bg-ink-950 dark:text-ink-100 dark:placeholder-ink-400 dark:focus:border-brand-400";

export const labelText = "block text-sm font-medium text-ink-800 dark:text-ink-200";
export const hintText = "text-xs leading-5 text-ink-600 dark:text-ink-400";

/** Small uppercase-free section heading used in panels. */
export const panelHeading = "text-sm font-semibold text-ink-900 dark:text-white";

/** Searched words inside a text. */
export const searchMark = "rounded-sm bg-yellow-200 text-ink-950 dark:bg-yellow-400/35 dark:text-yellow-50";
