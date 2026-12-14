export interface DiffToken {
  word: string;
  kind: "same" | "added" | "removed";
}

// Case and surrounding punctuation don't make two words different ("hola," = "Hola")
const norm = (w: string) => w.toLocaleLowerCase("es").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

/**
 * Word-level differences between what the system wrote and the correction, for showing
 * "what changed" (longest common subsequence; fragments are short, at most a few hundred words).
 * Returns two views: the original with removed words, and the correction with added words.
 */
export function diffWords(before: string, after: string): { before: DiffToken[]; after: DiffToken[] } {
  const a = before.trim().split(/\s+/).filter(Boolean);
  const b = after.trim().split(/\s+/).filter(Boolean);
  const na = a.map(norm);
  const nb = b.map(norm);
  const rows = a.length + 1;
  const cols = b.length + 1;
  const lcs = new Uint16Array(rows * cols);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i * cols + j] =
        na[i] === nb[j] ? lcs[(i + 1) * cols + j + 1] + 1 : Math.max(lcs[(i + 1) * cols + j], lcs[i * cols + j + 1]);
    }
  }
  const outBefore: DiffToken[] = [];
  const outAfter: DiffToken[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (na[i] === nb[j]) {
      outBefore.push({ word: a[i], kind: "same" });
      outAfter.push({ word: b[j], kind: "same" });
      i += 1;
      j += 1;
    } else if (lcs[(i + 1) * cols + j] >= lcs[i * cols + j + 1]) {
      outBefore.push({ word: a[i], kind: "removed" });
      i += 1;
    } else {
      outAfter.push({ word: b[j], kind: "added" });
      j += 1;
    }
  }
  for (; i < a.length; i += 1) outBefore.push({ word: a[i], kind: "removed" });
  for (; j < b.length; j += 1) outAfter.push({ word: b[j], kind: "added" });
  return { before: outBefore, after: outAfter };
}
