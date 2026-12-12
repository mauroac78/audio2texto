import { SegmentItem } from "../api/client";

/** Which text of a fragment a selection lives in. */
export type SelectionLayer = "original" | "translation";

export interface TokenRange {
  /** Inclusive token indexes. */
  from: number;
  to: number;
}

/** Tokens a character range touches; a word cut in half counts whole. Null when it only covers spaces. */
export function tokensInRange(text: string, startOffset: number, endOffset: number): TokenRange | null {
  const lo = Math.min(startOffset, endOffset);
  const hi = Math.max(startOffset, endOffset);
  let from = -1;
  let to = -1;
  let i = 0;
  for (const m of text.matchAll(/\S+/g)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (end > lo && start < hi) {
      if (from < 0) from = i;
      to = i;
    }
    i += 1;
  }
  return from < 0 ? null : { from, to };
}

/** The words a fragment shows, in the order the selection counts them. */
export function segmentTokens(seg: SegmentItem, layer: SelectionLayer): string[] {
  if (layer === "translation") return (seg.translated_text ?? "").split(/\s+/).filter(Boolean);
  if (seg.words && seg.words.length > 0) return seg.words.map((w) => w.word.trim()).filter(Boolean);
  return seg.text.split(/\s+/).filter(Boolean);
}

/** Full text after replacing tokens from..to with what the person typed (empty removes them). */
export function replaceTokens(tokens: string[], range: TokenRange, replacement: string): string {
  const added = replacement.split(/\s+/).filter(Boolean);
  return [...tokens.slice(0, range.from), ...added, ...tokens.slice(range.to + 1)].join(" ");
}

export const SEL_SEG_ATTR = "data-sel-seg";
export const SEL_LAYER_ATTR = "data-sel-layer";

export interface ResolvedSelection {
  segId: number;
  layer: SelectionLayer;
  range: TokenRange;
  rect: DOMRect;
}

export type SelectionState = { kind: "none" } | { kind: "multi"; rect: DOMRect } | ({ kind: "ok" } & ResolvedSelection);

function selRoot(node: Node | null): HTMLElement | null {
  const el = node instanceof HTMLElement ? node : node?.parentElement ?? null;
  return el?.closest<HTMLElement>(`[${SEL_SEG_ATTR}]`) ?? null;
}

function offsetWithin(root: HTMLElement, node: Node, offset: number): number {
  const pre = document.createRange();
  pre.selectNodeContents(root);
  pre.setEnd(node, offset);
  return pre.toString().length;
}

/** Maps the page selection to words of one fragment, or says it spans several. */
export function resolveDomSelection(sel: Selection | null, scope: HTMLElement | null): SelectionState {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return { kind: "none" };
  const range = sel.getRangeAt(0);
  if (scope && !scope.contains(range.commonAncestorContainer)) return { kind: "none" };
  const startRoot = selRoot(range.startContainer);
  const endRoot = selRoot(range.endContainer);
  const rect = typeof range.getBoundingClientRect === "function" ? range.getBoundingClientRect() : new DOMRect();
  if (!startRoot && !endRoot) {
    // Across several fragments the common ancestor holds more than one text root
    const holder = range.commonAncestorContainer instanceof HTMLElement ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
    return holder && holder.querySelector(`[${SEL_SEG_ATTR}]`) && range.toString().trim() ? { kind: "multi", rect } : { kind: "none" };
  }
  if (!startRoot || startRoot !== endRoot) return range.toString().trim() ? { kind: "multi", rect } : { kind: "none" };
  const text = startRoot.textContent ?? "";
  const tokens = tokensInRange(
    text,
    offsetWithin(startRoot, range.startContainer, range.startOffset),
    offsetWithin(startRoot, range.endContainer, range.endOffset)
  );
  if (!tokens) return { kind: "none" };
  const segId = Number(startRoot.getAttribute(SEL_SEG_ATTR));
  const layer = (startRoot.getAttribute(SEL_LAYER_ATTR) as SelectionLayer) || "original";
  return { kind: "ok", segId, layer, range: tokens, rect };
}
