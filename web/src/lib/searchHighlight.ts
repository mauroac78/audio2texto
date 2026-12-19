/** Without accents or capitals, like the server's search does. */
function fold(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
}

/** The text in pieces, telling which ones are the searched words: «reunion» marks «Reunión». */
export function highlightParts(text: string, query: string): Array<{ text: string; hit: boolean }> {
  const terms = fold(query)
    .split(/\s+/)
    .filter((t) => t.length > 1);
  const chars = Array.from(text);
  // Folding may change the length: remember which character each folded one came from
  const origin: number[] = [];
  let folded = "";
  chars.forEach((c, i) => {
    const f = fold(c);
    folded += f;
    for (let k = 0; k < f.length; k++) origin.push(i);
  });
  const hit = new Array<boolean>(chars.length).fill(false);
  for (const term of terms) {
    for (let at = folded.indexOf(term); at >= 0; at = folded.indexOf(term, at + term.length)) {
      hit.fill(true, origin[at], origin[at + term.length - 1] + 1);
    }
  }
  const parts: Array<{ text: string; hit: boolean }> = [];
  chars.forEach((c, i) => {
    const last = parts[parts.length - 1];
    if (last && last.hit === hit[i]) last.text += c;
    else parts.push({ text: c, hit: hit[i] });
  });
  return parts;
}
