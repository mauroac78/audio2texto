"""The Word document: what it carries, in what order, and that it is a well formed file."""

from __future__ import annotations

import io
import xml.etree.ElementTree as ET
import zipfile

import pytest

from app.core.errors import AppError
from app.pipeline.types import JobResultPayload, Segment
from app.services.docx_export import document_title, export_docx

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _result(segments: list[Segment], **kwargs) -> JobResultPayload:
    return JobResultPayload(
        job_id="j", detected_language="es", language_probability=1.0, duration_seconds=200.0,
        full_text=" ".join(s.text for s in segments), segments=segments,
        speakers=[{"id": "SPEAKER_00"}, {"id": "SPEAKER_01"}], speaker_names={"SPEAKER_00": "Ana"}, **kwargs,
    )


def _seg(i: int, start: float, text: str, speaker: str | None = None, **kwargs) -> Segment:
    return Segment(id=i, source_segment_id=i, start=start, end=start + 3, text=text, speaker=speaker, **kwargs)


def _read(document: bytes) -> list[tuple[str | None, str]]:
    """(style, text) of each paragraph; every part has to be valid XML."""
    with zipfile.ZipFile(io.BytesIO(document)) as zf:
        assert zf.testzip() is None
        parts = {name: ET.fromstring(zf.read(name)) for name in zf.namelist()}
    styles = {s.get(f"{W}styleId") for s in parts["word/styles.xml"].iter(f"{W}style")}
    body = parts["word/document.xml"]
    assert {e.get(f"{W}val") for tag in ("pStyle", "rStyle") for e in body.iter(W + tag)} <= styles
    out = []
    for p in body.iter(f"{W}p"):
        style = p.find(f"{W}pPr/{W}pStyle")
        out.append((style.get(f"{W}val") if style is not None else None, "".join(t.text or "" for t in p.iter(f"{W}t"))))
    return out


SUMMARY = {
    "schema_version": 2,
    "brief": "b",
    "overview": "Se habló del presupuesto.",
    "points": [{"text": "Cierra en junio", "start": 65.0}, {"text": "Sin minuto", "start": None}],
    "request": "Las tareas",
    "answer": "Son dos:\n\n- [1:05] Ana manda el informe\n- Beto llama",
    "actions": [],
    "provider": "DeepSeek",
}


def test_the_summary_goes_first_and_then_who_says_what_and_when():
    result = _result([
        _seg(0, 0, "Hola & <bienvenidos>.", "SPEAKER_00"),
        _seg(1, 4, "Empezamos.", "SPEAKER_00"),
        _seg(2, 65, "Cierra en junio.", "SPEAKER_01"),
        _seg(3, 70, "Inventado", "SPEAKER_01", discarded=True),
    ])
    doc = _read(export_docx(result, "Reunión", include_speakers=True, summary=SUMMARY, summary_stale=True))
    assert doc == [
        ("Title", "Reunión"),
        ("Nota", "Duración: 3:20"),
        ("Heading1", "Resumen"),
        ("Nota", "Hecho con inteligencia artificial (DeepSeek): puede tener errores. La transcripción se corrigió después de hacerlo."),
        (None, "Se habló del presupuesto."),
        ("Heading2", "Puntos principales"),
        ("ListBullet", "1:05  Cierra en junio"),
        ("ListBullet", "Sin minuto"),
        ("Heading2", "Las tareas"),
        (None, "Son dos:"),
        ("ListBullet", "1:05 Ana manda el informe"),
        ("ListBullet", "Beto llama"),
        ("Heading1", "Transcripción"),
        ("Turno", "Ana  0:00"),
        (None, "Hola & <bienvenidos>. Empezamos."),
        ("Turno", "Voz 2  1:05"),
        (None, "Cierra en junio."),
    ]


def test_without_summary_speakers_or_allowed_characters():
    doc = _read(export_docx(_result([_seg(0, 0, "Hola\x00\x0b mundo", "SPEAKER_00")]), "a\x01b"))
    assert doc[0] == ("Title", "ab")
    assert doc[2:] == [("Heading1", "Transcripción"), ("Turno", "0:00"), (None, "Hola mundo")]


def test_one_voice_for_long_gets_a_new_minute_at_the_end_of_a_sentence():
    texts = ["Uno.", "dos", "tres", "cuatro.", "cinco"]
    doc = _read(export_docx(_result([_seg(i, i * 25.0, t) for i, t in enumerate(texts)]), "t"))
    assert doc[3:] == [("Turno", "0:00"), (None, "Uno. dos tres cuatro."), ("Turno", "1:40"), (None, "cinco")]
    endless = _read(export_docx(_result([_seg(i, i * 50.0, "sigue") for i in range(4)]), "t"))
    assert [t for style, t in endless if style == "Turno"] == ["0:00", "2:30"]


def test_the_translation_and_what_is_missing():
    result = _result([_seg(0, 0, "Hola", translated_text="Hello"), _seg(1, 5, "Chau")], translated_to="en")
    assert _read(export_docx(result, "t", variant="translated"))[2:] == [
        ("Heading1", "Transcripción traducida"), ("Turno", "0:00"), (None, "Hello"),
    ]
    with pytest.raises(AppError) as err:
        export_docx(_result([_seg(0, 0, "Hola")]), "t", variant="translated")
    assert err.value.code == "TRANSLATION_NOT_AVAILABLE"


def test_a_summary_from_before_the_requests_keeps_its_tasks():
    old = {"overview": "x", "points": [], "actions": [{"text": "Llamar", "start": 5, "owner": "Ana", "due": "lunes"}]}
    doc = _read(export_docx(_result([_seg(0, 0, "Hola")]), "t", summary=old))
    assert ("Heading2", "Tareas y acuerdos") in doc and ("ListBullet", "0:05  Llamar (Ana, lunes)") in doc


def test_the_title_is_the_file_name_without_its_extension():
    assert document_title("Acta del 3.5.wav") == "Acta del 3.5"
