"""Arma el informe HTML local de la comparación de traductores (incluye texto de transcripciones reales)."""

from __future__ import annotations

import html
import json
import sys
from pathlib import Path

OUT = Path(__file__).parent / "out"
ORDER = ["argos", "madlad", "hymt3-1.8b", "hymt3-7b", "translategemma-4b"]
LABEL = {
    "argos": "Argos (OPUS-MT) · actual",
    "madlad": "MADLAD-400 3B",
    "hymt3-1.8b": "Hy-MT3 1.8B",
    "hymt3-7b": "Hy-MT3 7B",
    "translategemma-4b": "TranslateGemma 4B",
}
LICENSE = {
    "argos": "MIT / CC-BY 4.0",
    "madlad": "Apache 2.0",
    "hymt3-1.8b": "Apache 2.0",
    "hymt3-7b": "Apache 2.0",
    "translategemma-4b": "Gemma (condicional)",
}
NEWS = ["noticias en→es", "noticias es→en"]
EXAMPLES = 6


def esc(s: str) -> str:
    return html.escape(s or "")


def main() -> None:
    sets = json.loads((OUT / "sets.json").read_text(encoding="utf-8"))
    scores = json.loads((OUT / "scores.json").read_text(encoding="utf-8"))
    runs = {
        n: json.loads((OUT / f"{n}.json").read_text(encoding="utf-8"))
        for n in ORDER
        if (OUT / f"{n}.json").exists()
    }
    names = list(runs)

    def best(set_name: str, metric: str) -> float:
        vals = [scores.get(n, {}).get(set_name, {}).get(metric) for n in names]
        vals = [v for v in vals if v is not None]
        return max(vals) if vals else 0.0

    rows = []
    for n in names:
        r = runs[n]
        cells = [f"<th scope='row'>{esc(LABEL[n])}<small>{esc(LICENSE[n])}</small></th>"]
        for s in NEWS:
            sc = scores.get(n, {}).get(s, {})
            for m in ("COMET", "chrF"):
                v = sc.get(m)
                top = " class='top'" if v is not None and v == best(s, m) else ""
                cells.append(f"<td{top}>{'' if v is None else f'{v:.1f}'}</td>")
        words = sum(len(t.split()) for k in r["sets"] for t in sets[k]["texts"])
        secs = sum(v["seconds"] for v in r["sets"].values())
        cells.append(f"<td>{words / secs:.0f}</td>")
        cells.append(f"<td>{r['gpu_mb'] / 1024:.1f} GB</td>" if r["gpu_mb"] > 200 else "<td>CPU</td>")
        cells.append(f"<td class='note'>{esc(r.get('note', ''))}</td>")
        rows.append("<tr>" + "".join(cells) + "</tr>")

    def side_by_side(set_name: str, limit: int | None = None, with_ref: bool = False) -> str:
        s = sets[set_name]
        items = list(range(len(s["texts"])))[:limit]
        parts = []
        for i in items:
            trs = [f"<tr class='src'><th scope='row'>Original</th><td>{esc(s['texts'][i])}</td></tr>"]
            if with_ref:
                trs.append(f"<tr class='ref'><th scope='row'>Referencia humana</th><td>{esc(s['refs'][i])}</td></tr>")
            for n in names:
                trs.append(
                    f"<tr><th scope='row'>{esc(LABEL[n])}</th><td>{esc(runs[n]['sets'][set_name]['outputs'][i])}</td></tr>"
                )
            parts.append(f"<table class='pair'><caption>Fragmento {i + 1}</caption>{''.join(trs)}</table>")
        return "".join(parts)

    transcripts = [k for k in sets if k.startswith("transcripción")]
    doc = f"""<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Comparación de traductores · Audio2text</title>
<style>
:root {{ color-scheme: light dark; --fg:#1d1d1f; --muted:#5f6368; --line:#d9d9de; --bg:#fff; --soft:#f4f4f6; --accent:#0a6b4f; }}
@media (prefers-color-scheme: dark) {{ :root {{ --fg:#ececf0; --muted:#a3a3ad; --line:#3a3a42; --bg:#16161a; --soft:#202027; --accent:#5fd3a8; }} }}
body {{ font: 15px/1.55 system-ui, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg); margin: 0; }}
main {{ max-width: 1100px; margin: 0 auto; padding: 32px 24px 64px; }}
h1 {{ font-size: 26px; margin: 0 0 4px; }} h2 {{ font-size: 19px; margin: 40px 0 8px; }} h3 {{ font-size: 16px; margin: 28px 0 8px; }}
p, li {{ max-width: 75ch; }} .lead {{ color: var(--muted); margin-top: 0; }}
table {{ border-collapse: collapse; width: 100%; }} th, td {{ text-align: left; vertical-align: top; padding: 8px 10px; border-bottom: 1px solid var(--line); }}
.scores td {{ font-variant-numeric: tabular-nums; text-align: right; }} .scores td.note {{ text-align: left; color: var(--muted); font-size: 13px; }}
.scores th small {{ display: block; font-weight: 400; color: var(--muted); font-size: 12px; }}
.scores thead th {{ font-size: 13px; color: var(--muted); font-weight: 600; }} .top {{ color: var(--accent); font-weight: 700; }}
.pair {{ margin: 0 0 18px; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }}
.pair caption {{ text-align: left; font-size: 13px; color: var(--muted); padding: 0 0 4px; }}
.pair th {{ width: 190px; font-weight: 600; font-size: 13px; color: var(--muted); }}
.pair tr.src td, .pair tr.ref td {{ background: var(--soft); }} .pair tr:last-child th, .pair tr:last-child td {{ border-bottom: 0; }}
.wrap {{ overflow-x: auto; }}
</style></head><body><main>
<h1>Comparación de traductores</h1>
<p class="lead">Prueba hecha en tu GPU (RTX 5080 Laptop, 16 GB), en un contenedor aparte: la instalación de Audio2text no se tocó.</p>

<h2>Puntajes</h2>
<p><strong>COMET</strong> (0–100) es la métrica que mejor sigue el juicio humano; <strong>chrF</strong> mide coincidencia de caracteres con la referencia.
Se midieron 200 oraciones de noticias por dirección (NTREX-128, traducidas por profesionales). En el sentido es→en el texto en español es a su vez una traducción, así que esa dirección es más fácil para todos.
Palabras/s cuenta todos los textos; la memoria es la que ocupó la GPU durante la prueba.</p>
<div class="wrap"><table class="scores">
<thead><tr><th>Traductor</th><th>COMET en→es</th><th>chrF en→es</th><th>COMET es→en</th><th>chrF es→en</th><th>Palabras/s</th><th>Memoria</th><th>Cómo corrió</th></tr></thead>
<tbody>{''.join(rows)}</tbody></table></div>

<h2>Tus transcripciones, lado a lado</h2>
<p>Los primeros {len(sets[transcripts[0]]['texts'])} bloques de dos transcripciones tuyas, tal como la app los arma para traducir. No hay traducción de referencia: acá juzgás vos.</p>
{''.join(f"<h3>{esc(k)}</h3>{side_by_side(k)}" for k in transcripts)}

<h2>Ejemplos de noticias, con la referencia</h2>
{''.join(f"<h3>{esc(k)}</h3>{side_by_side(k, EXAMPLES, with_ref=True)}" for k in NEWS)}
</main></body></html>"""
    target = OUT / "comparacion-traductores.html"
    target.write_text(doc, encoding="utf-8")
    print(target)


if __name__ == "__main__":
    sys.exit(main())
