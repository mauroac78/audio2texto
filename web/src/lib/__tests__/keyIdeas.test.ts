import { describe, expect, it } from "vitest";
import type { SegmentItem } from "../../api/client";
import { extractKeyIdeas } from "../keyIdeas";

let nextId = 0;
function seg(start: number, text: string, extra: Partial<SegmentItem> = {}): SegmentItem {
  nextId += 1;
  return {
    id: nextId,
    source_segment_id: nextId,
    start,
    end: start + 2,
    speaker: "SPEAKER_00",
    text,
    translated_text: null,
    flags: [],
    ...extra,
  };
}

describe("extractKeyIdeas", () => {
  it("returns [] for no segments", () => {
    expect(extractKeyIdeas([])).toEqual([]);
  });

  it("returns all eligible segments in time order when there are <= 8", () => {
    const out = extractKeyIdeas([
      seg(12, "Segundo punto el reproductor sincronizado permite saltar"),
      seg(0, "Buenos días a todos comenzamos la revisión técnica"),
      seg(19, "Tercer punto los subtítulos se descargan en varios formatos"),
      seg(5, "Primer punto todo el procesamiento corre de manera privada"),
    ]);
    expect(out.map((k) => k.start)).toEqual([0, 5, 12, 19]);
    expect(out[0].text).toBe("Buenos días a todos comenzamos la revisión técnica");
  });

  it("drops segments with fewer than 4 words and possible_hallucination flags", () => {
    const out = extractKeyIdeas([
      seg(0, "Sí, claro."),
      seg(3, "Gracias por mirar este video hasta el final", { flags: ["possible_hallucination"] }),
      seg(6, "El presupuesto del proyecto vence el viernes próximo"),
    ]);
    expect(out.map((k) => k.start)).toEqual([6]);
  });

  it("caps at 8 and favors segments sharing recurring terms", () => {
    const segments: SegmentItem[] = [];
    for (let i = 0; i < 30; i++) {
      const text =
        i % 5 === 0
          ? `Revisamos presupuesto proyecto cliente etapa ${i}`
          : `palabra${i}a palabra${i}b palabra${i}c palabra${i}d`;
      segments.push(seg(i * 3, text));
    }
    const out = extractKeyIdeas(segments);
    expect(out).toHaveLength(6); // clamp(round(30 * 0.2), 3, 8)
    for (const k of out) expect(k.text).toContain("presupuesto");
    expect(out.map((k) => k.start)).toEqual([...out.map((k) => k.start)].sort((a, b) => a - b));
  });

  it("ignores stopwords and accents when scoring", () => {
    const segments: SegmentItem[] = [];
    for (let i = 0; i < 20; i++) {
      segments.push(seg(i * 3, `relleno${i} distinto${i} aislado${i} suelto${i}`));
    }
    segments.push(seg(100, "La reunión sobre la reunion anual"));
    segments.push(seg(103, "Reunión reunion reunión con equipo"));
    segments.push(seg(106, "que de la los las por para con"));
    const out = extractKeyIdeas(segments, { max: 3, min: 3 });
    const starts = out.map((k) => k.start);
    expect(starts).toContain(100);
    expect(starts).toContain(103);
    expect(starts).not.toContain(106);
  });

  it("keeps speaker null for non-diarized segments", () => {
    const out = extractKeyIdeas([seg(0, "Esto no tiene hablantes identificados todavía", { speaker: null })]);
    expect(out[0].speaker).toBeNull();
  });
});
