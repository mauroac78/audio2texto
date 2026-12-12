// Shared control styles: one primary button, one focus ring, one chip, used across the app.
// The brand accent is indigo in both themes (white on indigo-600 is 6.3:1).

export const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-slate-900";

const btnBase = `inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

export const btnPrimary = `${btnBase} bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 dark:hover:bg-indigo-500`;

export const btnSecondary = `${btnBase} border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white`;

export const btnSecondarySm = `${btnBase} border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white`;

export const btnDanger = `${btnBase} bg-rose-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-rose-700 dark:hover:bg-rose-500`;

export const btnGhostIcon = `${btnBase} h-9 w-9 shrink-0 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white`;

/** Pressed state for toggle buttons (aria-pressed) and the selected option of segmented controls. */
export const toggleOn =
  "border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-500/50 dark:bg-indigo-500/15 dark:text-indigo-100";
export const toggleOff =
  "border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800";

export const inputBase =
  "w-full rounded-lg border border-slate-400 bg-white text-sm text-slate-900 placeholder-slate-500 transition-colors focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100 dark:placeholder-slate-400 dark:focus:border-indigo-400";

export const labelText = "block text-sm font-medium text-slate-800 dark:text-slate-200";
export const hintText = "text-xs leading-5 text-slate-600 dark:text-slate-400";

/** Small uppercase-free section heading used in panels. */
export const panelHeading = "text-sm font-semibold text-slate-900 dark:text-white";
