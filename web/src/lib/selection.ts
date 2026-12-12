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

/** Words picked in one fragment of a selection that spans several. */
export interface SelectionPart {
  segId: number;
  layer: SelectionLayer;
  range: TokenRange;
}

/** How many fragments one correction may span. */
export const MAX_SELECTION_PARTS = 20;

export type SelectionState =
  | { kind: "none" }
  | ({ kind: "ok" } & ResolvedSelection)
  | { kind: "many"; rect: DOMRect; layer: SelectionLayer; parts: SelectionPart[] }
  | { kind: "toomany"; rect: DOMRect };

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

function partOf(root: HTMLElement, range: Range): SelectionPart | null {
  const text = root.textContent ?? "";
  const start = root.contains(range.startContainer) ? offsetWithin(root, range.startContainer, range.startOffset) : 0;
  const end = root.contains(range.endContainer) ? offsetWithin(root, range.endContainer, range.endOffset) : text.length;
  const tokens = tokensInRange(text, start, end);
  if (!tokens) return null;
  return {
    segId: Number(root.getAttribute(SEL_SEG_ATTR)),
    layer: (root.getAttribute(SEL_LAYER_ATTR) as SelectionLayer) || "original",
    range: tokens,
  };
}

/** Maps the page selection to the words it covers, in one fragment or in several. */
export function resolveDomSelection(sel: Selection | null, scope: HTMLElement | null): SelectionState {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return { kind: "none" };
  const range = sel.getRangeAt(0);
  if (scope && !scope.contains(range.commonAncestorContainer)) return { kind: "none" };
  const rect = typeof range.getBoundingClientRect === "function" ? range.getBoundingClientRect() : new DOMRect();
  const startRoot = selRoot(range.startContainer);
  const endRoot = selRoot(range.endContainer);
  if (startRoot && startRoot === endRoot) {
    const part = partOf(startRoot, range);
    return part ? { kind: "ok", ...part, rect } : { kind: "none" };
  }
  const holder =
    range.commonAncestorContainer instanceof HTMLElement
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  if (!holder) return { kind: "none" };
  const roots = Array.from(holder.querySelectorAll<HTMLElement>(`[${SEL_SEG_ATTR}]`)).filter((r) =>
    range.intersectsNode(r)
  );
  if (startRoot && !roots.includes(startRoot)) roots.unshift(startRoot);
  if (roots.length === 0) return { kind: "none" };
  // With both texts side by side the drag also crosses the other column: keep the one it started in
  const layer = ((startRoot ?? roots[0]).getAttribute(SEL_LAYER_ATTR) as SelectionLayer) || "original";
  const seen = new Set<number>();
  const parts: SelectionPart[] = [];
  for (const root of roots) {
    if ((root.getAttribute(SEL_LAYER_ATTR) || "original") !== layer) continue;
    const part = partOf(root, range);
    if (!part || seen.has(part.segId)) continue;
    seen.add(part.segId);
    parts.push(part);
  }
  if (parts.length === 0) return { kind: "none" };
  if (parts.length === 1) return { kind: "ok", ...parts[0], rect };
  if (parts.length > MAX_SELECTION_PARTS) return { kind: "toomany", rect };
  return { kind: "many", rect, layer, parts };
}
