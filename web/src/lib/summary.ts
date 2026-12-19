import { useCallback, useEffect, useRef, useState } from "react";
import type { Audio2TextClient, TranscriptSummary } from "../api/client";
import { describeError, FriendlyError } from "./errors";
import { formatClock } from "./format";

/** What the box starts with: the basics do not include the tasks. */
export const DEFAULT_REQUEST = "Las tareas y los acuerdos, con quién se encarga y para cuándo.";
export const MAX_REQUEST_CHARS = 2000;

export interface SummaryState {
  /** The saved summary was asked for and the answer arrived. */
  loaded: boolean;
  summary: TranscriptSummary | null;
  /** The text or the names changed after it was written. */
  stale: boolean;
  generating: boolean;
  error: FriendlyError | null;
  /** The error is about reading the saved one, not about writing a new one. */
  loadFailed: boolean;
}

const EMPTY: SummaryState = { loaded: false, summary: null, stale: false, generating: false, error: null, loadFailed: false };

/**
 * The summary of one transcript. Lives in the editor, not in the panel, so going back to the text
 * while it is being written loses nothing. It is read again every time the panel opens or the
 * transcript changes (`revision`: a speaker can be renamed beside the open panel), because that may
 * have left it out of date.
 */
export function useSummary(client: Audio2TextClient, jobId: string, open: boolean, revision?: number) {
  const [state, setState] = useState<SummaryState>(EMPTY);
  // What is written in the box, here for the same reason; null: untouched
  const [draft, setDraft] = useState<string | null>(null);
  const request = draft ?? state.summary?.request ?? DEFAULT_REQUEST;
  const generatingRef = useRef(false);
  const aliveRef = useRef(true);
  // Only the latest question may answer: a slow read must not cover a summary written after it
  const turnRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => setDraft(null), [jobId]);

  const load = useCallback(async () => {
    if (generatingRef.current) return;
    const turn = ++turnRef.current;
    const current = () => aliveRef.current && turn === turnRef.current;
    setState((prev) => ({ ...prev, error: null, loadFailed: false }));
    try {
      const res = await client.getSummary(jobId);
      if (current()) setState({ ...EMPTY, loaded: true, summary: res.summary, stale: res.stale });
    } catch (err) {
      if (current()) {
        setState((prev) => ({ ...prev, loadFailed: true, error: describeError(err, "No se pudo abrir el resumen. Probá de nuevo.") }));
      }
    }
  }, [client, jobId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load, revision]);

  const generate = useCallback(
    async (force: boolean) => {
      if (generatingRef.current) return;
      generatingRef.current = true;
      turnRef.current += 1;
      setState((prev) => ({ ...prev, generating: true, error: null, loadFailed: false }));
      try {
        const res = await client.createSummary(jobId, request.trim(), force);
        if (aliveRef.current) {
          setState({ ...EMPTY, loaded: true, summary: res.summary, stale: res.stale });
          setDraft(null);
        }
      } catch (err) {
        if (aliveRef.current) {
          setState((prev) => ({ ...prev, generating: false, error: describeError(err, "No se pudo hacer el resumen. Probá de nuevo.") }));
        }
      } finally {
        generatingRef.current = false;
      }
    },
    [client, jobId, request]
  );

  return { state, load, generate, request, setRequest: setDraft };
}

export type AnswerPart = string | { start: number };
export interface AnswerBlock {
  list: boolean;
  lines: AnswerPart[][];
}

/** The answer as paragraphs and lists, with its "[12:40]" as seconds. */
export function parseAnswer(answer: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  let open = false;
  for (const raw of answer.split("\n")) {
    const line = raw.trim();
    if (!line) {
      open = false;
      continue;
    }
    const item = /^-\s+(.*)$/.exec(line);
    const last = blocks[blocks.length - 1];
    const parts = (item ? item[1] : line)
      .split(/(\[(?:\d{1,2}:)?\d{1,3}:\d{2}\])/)
      .filter((p) => p.trim())
      .map((p): AnswerPart => {
        const mark = /^\[([\d:]+)\]$/.exec(p);
        return mark ? { start: mark[1].split(":").reduce((total, n) => total * 60 + Number(n), 0) } : p.trim();
      });
    // Items separated by blank lines are still one list
    if (last && last.list === Boolean(item) && (open || item)) last.lines.push(parts);
    else blocks.push({ list: Boolean(item), lines: [parts] });
    open = true;
  }
  return blocks;
}

const withTime = (start: number | null, text: string) => (start === null ? text : `${formatClock(start)} · ${text}`);

/** Plain text to paste in a mail or a document. */
export function summaryAsText(summary: TranscriptSummary, title: string): string {
  const parts = [`Resumen: ${title}`, summary.overview];
  if (summary.points.length > 0) parts.push(`Puntos principales\n${summary.points.map((p) => `- ${withTime(p.start, p.text)}`).join("\n")}`);
  if (summary.actions.length > 0) {
    parts.push(
      `Tareas y acuerdos\n${summary.actions
        .map((a) => {
          const extra = [a.owner, a.due].filter(Boolean).join(", ");
          return `- ${withTime(a.start, a.text)}${extra ? ` (${extra})` : ""}`;
        })
        .join("\n")}`
    );
  }
  if (summary.answer) parts.push(`${summary.request}\n${summary.answer}`);
  return parts.join("\n\n");
}
