// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { SegmentItem } from "../../api/client";
import { replaceTokens, resolveDomSelection, segmentTokens, tokensInRange } from "../selection";

describe("selection helpers", () => {
  it("expands a selection to whole words", () => {
    const text = "sí claro y vos";
    expect(tokensInRange(text, 0, 2)).toEqual({ from: 0, to: 0 });
    // "aro y v": cuts two words in half
    expect(tokensInRange(text, 5, 12)).toEqual({ from: 1, to: 3 });
    expect(tokensInRange(text, 8, 9)).toBeNull(); // only a space
    expect(tokensInRange(text, 12, 5)).toEqual({ from: 1, to: 3 });
  });

  it("counts the same words the fragment shows", () => {
    const seg = {
      id: 1,
      source_segment_id: 1,
      start: 0,
      end: 1,
      speaker: null,
      text: " hola  mundo",
      translated_text: "hello world",
      flags: [],
      words: [
        { start: 0, end: 0.5, word: " hola", probability: 1 },
        { start: 0.5, end: 1, word: " mundo", probability: 1 },
      ],
    } as SegmentItem;
    expect(segmentTokens(seg, "original")).toEqual(["hola", "mundo"]);
    expect(segmentTokens(seg, "translation")).toEqual(["hello", "world"]);
    expect(replaceTokens(["a", "b", "c", "d"], { from: 1, to: 2 }, " x  y z ")).toBe("a x y z d");
    expect(replaceTokens(["a", "b", "c"], { from: 1, to: 1 }, "")).toBe("a c");
  });

  it("resolves a DOM selection to one fragment or to the parts of several", () => {
    document.body.innerHTML = `
      <div id="scope">
        <section>
          <p><span data-sel-seg="4" data-sel-layer="original"><span>sí</span> <span>claro</span> <span>y</span></span></p>
          <p><span data-sel-seg="9" data-sel-layer="translation"><span>yes</span> <span>sure</span></span></p>
        </section>
        <section>
          <p><span data-sel-seg="5" data-sel-layer="original"><span>bien</span> <span>gracias</span></span></p>
        </section>
      </div>`;
    const scope = document.getElementById("scope")!;
    const words = scope.querySelectorAll('[data-sel-seg="4"] > span');
    const sel = window.getSelection()!;
    const r = document.createRange();
    r.setStart(words[1].firstChild!, 2); // "aro"
    r.setEnd(words[2].firstChild!, 1);
    sel.removeAllRanges();
    sel.addRange(r);
    const got = resolveDomSelection(sel, scope);
    expect(got.kind).toBe("ok");
    if (got.kind === "ok") {
      expect(got.segId).toBe(4);
      expect(got.layer).toBe("original");
      expect(got.range).toEqual({ from: 1, to: 2 });
    }
    // From "claro" to "bien": crosses the translation column, which is left out
    const across = document.createRange();
    across.setStart(words[1].firstChild!, 0);
    across.setEnd(scope.querySelector('[data-sel-seg="5"] span')!.firstChild!, 2);
    sel.removeAllRanges();
    sel.addRange(across);
    const many = resolveDomSelection(sel, scope);
    expect(many.kind).toBe("many");
    if (many.kind === "many") {
      expect(many.parts).toEqual([
        { segId: 4, layer: "original", range: { from: 1, to: 2 } },
        { segId: 5, layer: "original", range: { from: 0, to: 0 } },
      ]);
    }
    sel.removeAllRanges();
    expect(resolveDomSelection(sel, scope).kind).toBe("none");
  });
});
