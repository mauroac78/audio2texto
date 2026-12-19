import React, { useCallback, useEffect, useRef, useState } from "react";

const OPEN_DELAY_MS = 350;
// Room the card needs below the row; with less, it opens upwards
const ROOM_PX = 170;

interface Peek {
  id: string;
  above: boolean;
}

/**
 * Which row of the list shows what its recording is about. One at a time, after the mouse rests on the
 * row for a moment, or at once when the keyboard reaches its name. Escape or a click puts it away.
 */
export function useBriefPeek() {
  const [peek, setPeek] = useState<Peek | null>(null);
  const timerRef = useRef<number | null>(null);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  const hide = useCallback(() => {
    cancel();
    setPeek(null);
  }, [cancel]);

  const show = useCallback(
    (id: string, row: HTMLElement, delay: number) => {
      cancel();
      const open = () => setPeek({ id, above: window.innerHeight - row.getBoundingClientRect().bottom < ROOM_PX });
      if (delay === 0) open();
      else timerRef.current = window.setTimeout(open, delay);
    },
    [cancel]
  );

  useEffect(() => cancel, [cancel]);

  useEffect(() => {
    if (!peek) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [peek, hide]);

  /** Handlers for the row; none when the recording has no summary. */
  const rowProps = (id: string, brief: string | null | undefined): React.HTMLAttributes<HTMLLIElement> =>
    brief
      ? {
          // A finger does not hover: there the description is always in the row
          onPointerEnter: (e) => {
            if (e.pointerType === "mouse") show(id, e.currentTarget, OPEN_DELAY_MS);
          },
          onPointerLeave: hide,
          onPointerDown: hide,
          onFocus: (e) => {
            const target = e.target as HTMLElement;
            if (target.matches("[data-job-name]:focus-visible")) show(id, e.currentTarget, 0);
            else hide();
          },
          onBlur: hide,
        }
      : {};

  return { peek, rowProps };
}

interface JobBriefCardProps {
  name: string;
  brief: string;
  above: boolean;
}

/** The mouse goes through it, so it never gets in the way of the next row. */
export const JobBriefCard: React.FC<JobBriefCardProps> = ({ name, brief, above }) => (
  <div
    aria-hidden="true"
    data-job-brief
    className={`pointer-events-none absolute left-4 right-4 z-30 max-w-lg rounded-lg border border-ink-200 bg-white px-4 py-3 shadow-lg dark:border-ink-700 dark:bg-ink-800 sm:left-[6.5rem] ${
      above ? "bottom-full mb-1.5" : "top-full mt-1.5"
    }`}
  >
    <p className="break-words text-sm font-semibold text-ink-900 dark:text-white">{name}</p>
    <p className="mt-1 text-sm leading-relaxed text-ink-700 dark:text-ink-200">{brief}</p>
  </div>
);
