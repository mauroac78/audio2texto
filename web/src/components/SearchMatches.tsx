import React from "react";
import type { JobSummary, SearchMatch } from "../api/client";
import { formatClock } from "../lib/format";
import { highlightParts } from "../lib/searchHighlight";
import { focusRing, searchMark } from "../lib/ui";

interface SearchMatchesProps {
  job: JobSummary;
  query: string;
  onOpen: (match: SearchMatch) => void;
}

/** Where the searched words are said in one recording; each line opens it at that minute. */
export const SearchMatches: React.FC<SearchMatchesProps> = ({ job, query, onOpen }) => {
  const matches = job.matches ?? [];
  if (matches.length === 0) return null;
  const more = (job.match_count ?? matches.length) - matches.length;
  return (
    <div className="relative z-10 mt-2">
      <ul aria-label={`Dónde se dice en ${job.original_filename}`} className="space-y-0.5">
        {matches.map((m) => (
          <li key={m.segment_id}>
            <button
              type="button"
              onClick={() => onOpen(m)}
              className={`flex w-full items-baseline gap-2.5 rounded-md px-2 py-1 text-left text-sm text-ink-800 hover:bg-brand-50 dark:text-ink-200 dark:hover:bg-brand-500/10 ${focusRing}`}
            >
              <span className="sr-only">Abrir en </span>
              <span className="shrink-0 font-medium tabular-nums text-brand-700 dark:text-brand-300">
                {formatClock(m.start)}
              </span>
              <span className="min-w-0 break-words">
                {highlightParts(m.text, query).map((p, i) =>
                  p.hit ? (
                    <mark key={i} className={searchMark}>
                      {p.text}
                    </mark>
                  ) : (
                    <React.Fragment key={i}>{p.text}</React.Fragment>
                  )
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {more > 0 && (
        <p className="mt-0.5 px-2 text-xs text-ink-600 dark:text-ink-400">
          {more === 1 ? "Y 1 momento más." : `Y ${more} momentos más.`}
        </p>
      )}
    </div>
  );
};
