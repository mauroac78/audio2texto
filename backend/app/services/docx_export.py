"""The transcript as a Word document: the summary first, then who says what and when.

A ``.docx`` is a zip with a few XML files. Titles, paragraphs and lists are all it needs here, so it
is written directly instead of adding a library to the installation.
"""

from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

from app.pipeline.exporters import ensure_variant_available, for_export
from app.pipeline.types import JobResultPayload
from app.services.summary import clock, speaker_label

DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

# One person talking for long gets a new time mark: at the end of a sentence after the first, or
# wherever it is after the second
_NEW_BLOCK_SECONDS = 60.0
_MAX_BLOCK_SECONDS = 120.0
_SENTENCE_END = re.compile(r"[.!?…]['\"»”)]*$")
_TIME_MARK = re.compile(r"(\[(?:\d{1,2}:)?\d{1,3}:\d{2}\])")
# What XML does not allow, not even escaped
_NOT_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
# For the spelling check of Word; the rest go as they are ("fr", "pt")
_LANGUAGES = {"es": "es-AR", "en": "en-US"}

_W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'


@dataclass
class _Block:
    start: float
    speaker: str | None
    parts: list[str]


def _run(text: str, style: str | None = None, lang: str | None = None) -> str:
    props = (f'<w:rStyle w:val="{style}"/>' if style else "") + (f'<w:lang w:val="{escape(lang)}"/>' if lang else "")
    body = escape(_NOT_XML.sub("", text))
    return f"<w:r>{f'<w:rPr>{props}</w:rPr>' if props else ''}<w:t xml:space=\"preserve\">{body}</w:t></w:r>"


def _paragraph(*runs: str, style: str | None = None) -> str:
    props = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
    return f"<w:p>{props}{''.join(runs)}</w:p>"


def _timed(start: float | None, text: str, style: str) -> str:
    runs = [_run(f"{clock(start)}  ", "Minuto")] if start is not None else []
    return _paragraph(*runs, _run(text), style=style)


def _summary(summary: dict[str, Any], stale: bool) -> list[str]:
    out = [_paragraph(_run("Resumen"), style="Heading1")]
    provider = summary.get("provider")
    note = f"Hecho con inteligencia artificial{f' ({provider})' if provider else ''}: puede tener errores."
    if stale:
        note += " La transcripción se corrigió después de hacerlo."
    out.append(_paragraph(_run(note), style="Nota"))
    out += [_paragraph(_run(p.strip())) for p in str(summary.get("overview") or "").split("\n") if p.strip()]
    if points := summary.get("points"):
        out.append(_paragraph(_run("Puntos principales"), style="Heading2"))
        out += [_timed(p.get("start"), str(p["text"]), "ListBullet") for p in points]
    if answer := summary.get("answer"):
        out.append(_paragraph(_run(str(summary.get("request") or "Lo que se pidió").strip()), style="Heading2"))
        out += _answer(str(answer))
    if actions := summary.get("actions"):
        out.append(_paragraph(_run("Tareas y acuerdos"), style="Heading2"))
        for a in actions:
            extra = ", ".join(x for x in (a.get("owner"), a.get("due")) if x)
            out.append(_timed(a.get("start"), f"{a['text']}{f' ({extra})' if extra else ''}", "ListBullet"))
    return out


def _answer(answer: str) -> list[str]:
    """Plain lines, "- " for the items of a list, and "[12:40]" where something is said."""
    out = []
    for raw in answer.split("\n"):
        line = raw.strip()
        if not line:
            continue
        item = re.match(r"-\s+(.*)$", line)
        runs = [
            _run(piece[1:-1], "Minuto") if _TIME_MARK.fullmatch(piece) else _run(piece)
            for piece in _TIME_MARK.split(item.group(1) if item else line)
            if piece.strip()
        ]
        out.append(_paragraph(*runs, style="ListBullet" if item else None))
    return out


def _blocks(result: JobResultPayload, variant: str, include_speakers: bool) -> list[_Block]:
    blocks: list[_Block] = []
    for seg in result.segments:
        text = " ".join(((seg.translated_text if variant == "translated" else seg.text) or "").split())
        if not text:
            continue
        speaker = seg.speaker if include_speakers else None
        if blocks and blocks[-1].speaker == speaker:
            last = blocks[-1]
            length = seg.start - last.start
            if length < _NEW_BLOCK_SECONDS or (length < _MAX_BLOCK_SECONDS and not _SENTENCE_END.search(last.parts[-1])):
                last.parts.append(text)
                continue
        blocks.append(_Block(seg.start, speaker, [text]))
    return blocks


def _transcript(result: JobResultPayload, variant: str, include_speakers: bool) -> list[str]:
    code = (result.translated_to if variant == "translated" else result.detected_language) or ""
    lang = _LANGUAGES.get(code, code) or None
    title = "Transcripción traducida" if variant == "translated" else "Transcripción"
    out = [_paragraph(_run(title), style="Heading1")]
    for block in _blocks(result, variant, include_speakers):
        who = [_run(f"{speaker_label(result, block.speaker)}  ", "Hablante")] if block.speaker else []
        out.append(_paragraph(*who, _run(clock(block.start), "Minuto"), style="Turno"))
        out.append(_paragraph(_run(" ".join(block.parts), lang=lang)))
    return out


def export_docx(
    result: JobResultPayload,
    title: str,
    variant: str = "original",
    include_speakers: bool = False,
    summary: dict[str, Any] | None = None,
    summary_stale: bool = False,
) -> bytes:
    """``summary`` is the saved one (``read_summary``), or None to leave it out."""
    result = for_export(result)
    ensure_variant_available(result, variant)
    body = [_paragraph(_run(title), style="Title")]
    if result.duration_seconds:
        body.append(_paragraph(_run(f"Duración: {clock(result.duration_seconds)}"), style="Nota"))
    if summary:
        body += _summary(summary, summary_stale)
    body += _transcript(result, variant, include_speakers)
    document = (
        f'{_XML}<w:document {_W} xmlns:r="{_R}"><w:body>{"".join(body)}'
        '<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1304" w:right="1304" w:bottom="1304" w:left="1304" w:header="709" w:footer="709" w:gutter="0"/>'
        "</w:sectPr></w:body></w:document>"
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, content in {**_FIXED_PARTS, "docProps/core.xml": _core(title)}.items():
            zf.writestr(name, content)
        zf.writestr("word/document.xml", document)
    return buffer.getvalue()


def document_title(original_filename: str) -> str:
    return Path(original_filename).stem or original_filename


def _core(title: str) -> str:
    return (
        f'{_XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        f'xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{escape(_NOT_XML.sub("", title))}</dc:title>'
        "<dc:creator>Audio2text</dc:creator></cp:coreProperties>"
    )


def _paragraph_style(id_: str, name: str, ppr: str, rpr: str, based: str = "Normal", after: str = "Normal") -> str:
    return (
        f'<w:style w:type="paragraph" w:styleId="{id_}"><w:name w:val="{name}"/><w:basedOn w:val="{based}"/>'
        f'<w:next w:val="{after}"/><w:qFormat/><w:pPr>{ppr}</w:pPr><w:rPr>{rpr}</w:rPr></w:style>'
    )


def _character_style(id_: str, rpr: str) -> str:
    return (
        f'<w:style w:type="character" w:customStyle="1" w:styleId="{id_}"><w:name w:val="{id_}"/>'
        f"<w:qFormat/><w:rPr>{rpr}</w:rPr></w:style>"
    )


_STYLES = (
    f"{_XML}<w:styles {_W}><w:docDefaults><w:rPrDefault><w:rPr>"
    '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/>'
    '<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="es-AR"/></w:rPr></w:rPrDefault>'
    '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="271" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + _paragraph_style("Title", "Title", '<w:keepNext/><w:spacing w:after="40" w:line="240" w:lineRule="auto"/>', '<w:b/><w:color w:val="1F2937"/><w:sz w:val="40"/><w:szCs w:val="40"/>')
    + _paragraph_style("Heading1", "heading 1", '<w:keepNext/><w:spacing w:before="360" w:after="100"/><w:outlineLvl w:val="0"/>', '<w:b/><w:color w:val="4338CA"/><w:sz w:val="30"/><w:szCs w:val="30"/>')
    + _paragraph_style("Heading2", "heading 2", '<w:keepNext/><w:spacing w:before="220" w:after="80"/><w:outlineLvl w:val="1"/>', '<w:b/><w:color w:val="1F2937"/><w:sz w:val="24"/><w:szCs w:val="24"/>')
    + _paragraph_style("ListBullet", "List Bullet", '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="60"/>', "", after="ListBullet")
    + _paragraph_style("Nota", "Nota", "", '<w:color w:val="5B6472"/><w:sz w:val="19"/><w:szCs w:val="19"/>')
    + _paragraph_style("Turno", "Turno", '<w:keepNext/><w:spacing w:before="160" w:after="20"/>', "")
    + _character_style("Hablante", '<w:b/><w:color w:val="1F2937"/>')
    + _character_style("Minuto", '<w:color w:val="5B6472"/><w:sz w:val="19"/><w:szCs w:val="19"/>')
    + "</w:styles>"
)

_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
_WML = "application/vnd.openxmlformats-officedocument.wordprocessingml"
_FIXED_PARTS = {
    "[Content_Types].xml": (
        f'{_XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        f'<Override PartName="/word/document.xml" ContentType="{_WML}.document.main+xml"/>'
        f'<Override PartName="/word/styles.xml" ContentType="{_WML}.styles+xml"/>'
        f'<Override PartName="/word/numbering.xml" ContentType="{_WML}.numbering+xml"/>'
        f'<Override PartName="/word/footer1.xml" ContentType="{_WML}.footer+xml"/>'
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
        "</Types>"
    ),
    "_rels/.rels": (
        f'{_XML}<Relationships xmlns="{_REL}">'
        f'<Relationship Id="rId1" Type="{_R}/officeDocument" Target="word/document.xml"/>'
        f'<Relationship Id="rId2" Type="{_REL}/metadata/core-properties" Target="docProps/core.xml"/>'
        "</Relationships>"
    ),
    "word/_rels/document.xml.rels": (
        f'{_XML}<Relationships xmlns="{_REL}">'
        f'<Relationship Id="rId1" Type="{_R}/styles" Target="styles.xml"/>'
        f'<Relationship Id="rId2" Type="{_R}/numbering" Target="numbering.xml"/>'
        f'<Relationship Id="rId3" Type="{_R}/footer" Target="footer1.xml"/>'
        "</Relationships>"
    ),
    "word/styles.xml": _STYLES,
    "word/numbering.xml": (
        f'{_XML}<w:numbering {_W}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>'
        '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/>'
        '<w:pPr><w:ind w:left="426" w:hanging="284"/></w:pPr></w:lvl></w:abstractNum>'
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
    ),
    "word/footer1.xml": (
        f'{_XML}<w:ftr {_W}><w:p><w:pPr><w:pStyle w:val="Nota"/><w:jc w:val="center"/></w:pPr>'
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
        "</w:p></w:ftr>"
    ),
}
