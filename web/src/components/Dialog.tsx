import React, { useEffect, useId, useRef } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** Visible title; also names the dialog for screen readers. Omit when the children render their own heading and pass labelledBy. */
  title?: React.ReactNode;
  /** id of a heading inside children that names the dialog (when title is omitted). */
  labelledBy?: string;
  /** Optional line under the title. */
  description?: React.ReactNode;
  children: React.ReactNode;
  /** Element focused on open; defaults to the first focusable control. */
  initialFocusRef?: React.RefObject<HTMLElement>;
  /** alertdialog for confirmations of destructive actions. */
  role?: "dialog" | "alertdialog";
  /** Classes for the panel (width, padding). */
  panelClassName?: string;
  /** Hide the visible header (title stays available to screen readers). */
  hideHeader?: boolean;
  /** Close on overlay click (default true). */
  closeOnOverlay?: boolean;
  overlayClassName?: string;
  /** false: no card behind the content (photo viewer). */
  surface?: boolean;
}

/**
 * The app's single modal: focus moves in on open, Tab stays inside, Escape and the overlay close it,
 * and focus returns to whatever opened it.
 */
export const Dialog: React.FC<DialogProps> = ({
  open,
  onClose,
  title,
  labelledBy,
  description,
  children,
  initialFocusRef,
  role = "dialog",
  panelClassName = "w-full max-w-lg p-6",
  hideHeader = false,
  closeOnOverlay = true,
  overlayClassName = "bg-slate-900/40 backdrop-blur-sm dark:bg-slate-950/80",
  surface = true,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const descId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const first = initialFocusRef?.current ?? panel?.querySelector<HTMLElement>(FOCUSABLE) ?? panel;
    // An explicit target is where the reader starts, so the panel opens scrolled to the top
    if (initialFocusRef?.current) {
      first?.focus({ preventScroll: true });
      if (panel) panel.scrollTop = 0;
    } else first?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      );
      if (items.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === firstEl || document.activeElement === panel)) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (previouslyFocused && document.contains(previouslyFocused)) previouslyFocused.focus();
    };
    // Only on open/close: re-running on every render would steal focus while typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 ${overlayClassName}`}
      onMouseDown={(e) => {
        if (closeOnOverlay && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy ?? titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={`max-h-[90vh] ${/\boverflow-/.test(panelClassName) ? "" : "overflow-y-auto"} focus:outline-none ${
          surface ? "rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900" : ""
        } ${panelClassName}`}
      >
        {title !== undefined && (
        <div className={hideHeader ? "sr-only" : "mb-4"}>
          <h2 id={titleId} className="text-lg font-semibold text-slate-900 dark:text-white">
            {title}
          </h2>
          {description && (
            <div id={descId} className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
              {description}
            </div>
          )}
        </div>
        )}
        {children}
      </div>
    </div>
  );
};
