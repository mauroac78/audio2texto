from __future__ import annotations

from pathlib import Path

import pytest

from app.core.errors import AppError
from app.pipeline.exporters import export_result
from app.pipeline.result_store import read_result_json, write_result_json
from app.pipeline.types import JobResultPayload, Segment, WordTiming
from app.services.transcript_edits import (
    apply_segment_update,
    locked_result,
    retime_words,
    revert_segment,
)


def _words(pairs: list[tuple[str, float, float]], speaker: str) -> list[WordTiming]:
    return [WordTiming(start=s, end=e, word=f" {w}", probability=0.4, speaker=speaker) for w, s, e in pairs]


def _result() -> JobResultPayload:
    s0 = Segment(
        id=0,
        source_segment_id=0,
        start=0.0,
        end=2.0,
        text=" hola mundo cruel",
        speaker="SPEAKER_00",
        translated_text="hello cruel world",
        flags=["possible_hallucination"],
        words=_words([("hola", 0.0, 0.5), ("mundo", 0.6, 1.2), ("cruel", 1.3, 2.0)], "SPEAKER_00"),
    )
    s1 = Segment(
        id=1,
        source_segment_id=1,
        start=2.5,
        end=4.0,
        text=" segunda frase",
        speaker="SPEAKER_01",
        translated_text="second sentence",
        words=_words([("segunda", 2.5, 3.2), ("frase", 3.3, 4.0)], "SPEAKER_01"),
    )
    return JobResultPayload(
        job_id="job",
        detected_language="es",
        language_probability=0.99,
        duration_seconds=4.0,
        full_text="hola mundo cruel segunda frase",
        segments=[s0, s1],
        translated_to="en",
        translated_full_text="hello cruel world second sentence",
        speakers=[
            {"id": "SPEAKER_00", "total_speech_seconds": 2.0},
            {"id": "SPEAKER_01", "total_speech_seconds": 1.5},
        ],
    )


def test_same_word_count_keeps_every_timing() -> None:
    seg = _result().segments[0]
    words = retime_words(seg, "hola mundo cruel.")
    assert [(w.start, w.end) for w in words] == [(0.0, 0.5), (0.6, 1.2), (1.3, 2.0)]
    assert [w.word for w in words] == [" hola", " mundo", " cruel."]
    # untouched words keep their confidence, corrected ones become certain
    assert [w.probability for w in words] == [0.4, 0.4, 1.0]


def test_different_word_count_spreads_words_over_the_segment() -> None:
    seg = _result().segments[0]
    words = retime_words(seg, "hola a todo el mundo")
    assert len(words) == 5
    assert words[0].start == 0.0
    assert words[-1].end == 2.0
    assert all(a.end <= b.start + 1e-9 for a, b in zip(words, words[1:]))


def test_text_edit_keeps_original_marks_reviewed_and_rebuilds_full_text() -> None:
    result = _result()
    seg = apply_segment_update(result, 0, {"text": "  hola   mundo bello "})
    assert seg.text.strip() == "hola mundo bello"
    assert seg.original is not None and seg.original["text"] == " hola mundo cruel"
    assert seg.edited_at
    assert "possible_hallucination" not in seg.flags and "reviewed" in seg.flags
    assert result.full_text == "hola mundo bello segunda frase"
    # a second edit never overwrites what the pipeline produced
    apply_segment_update(result, 0, {"text": "otra cosa"})
    assert seg.original["text"] == " hola mundo cruel"


def test_translation_edit_rebuilds_translated_full_text() -> None:
    result = _result()
    apply_segment_update(result, 1, {"translated_text": "the second sentence"})
    assert result.translated_full_text == "hello cruel world the second sentence"


def test_speaker_change_moves_words_and_speech_totals() -> None:
    result = _result()
    seg = apply_segment_update(result, 1, {"speaker": "SPEAKER_00"})
    assert seg.speaker == "SPEAKER_00"
    assert {w.speaker for w in seg.words} == {"SPEAKER_00"}
    totals = {s["id"]: s["total_speech_seconds"] for s in result.speakers}
    assert totals == {"SPEAKER_00": 3.5, "SPEAKER_01": 0.0}


def test_validation_errors() -> None:
    result = _result()
    for changes in ({"text": "   "}, {"speaker": "SPEAKER_99"}, {"text": "x" * 2001}):
        with pytest.raises(AppError) as exc:
            apply_segment_update(result, 0, changes)
        assert exc.value.status_code == 422
    with pytest.raises(AppError) as missing:
        apply_segment_update(result, 42, {"text": "hola"})
    assert missing.value.status_code == 404
    result.translated_to = None
    for s in result.segments:
        s.translated_text = None
    with pytest.raises(AppError) as no_tr:
        apply_segment_update(result, 0, {"translated_text": "hi"})
    assert no_tr.value.code == "TRANSLATION_NOT_AVAILABLE"


def test_reviewed_only_clears_the_flag_without_editing() -> None:
    result = _result()
    seg = apply_segment_update(result, 0, {"reviewed": True})
    assert seg.flags == ["reviewed"]
    assert seg.original is None and seg.edited_at is None
    assert result.full_text == "hola mundo cruel segunda frase"


def test_reviewed_can_be_undone_and_only_review_marks_come_back() -> None:
    result = _result()
    before = list(result.segments[0].flags)
    apply_segment_update(result, 0, {"reviewed": True})
    seg = apply_segment_update(
        result, 0, {"reviewed": False, "restore_flags": [*before, "made_up", "reviewed"]}
    )
    assert seg.flags == before
    assert seg.original is None and seg.edited_at is None


def test_discarded_segments_leave_text_totals_and_exports() -> None:
    result = _result()
    apply_segment_update(result, 0, {"discarded": True})
    assert result.full_text == "segunda frase"
    assert {s["id"]: s["total_speech_seconds"] for s in result.speakers}["SPEAKER_00"] == 0.0
    srt, _ = export_result(result, "srt")
    assert "hola" not in srt and "segunda" in srt
    txt, _ = export_result(result, "txt", include_speakers=True)
    assert "hola" not in txt


def test_revert_restores_everything() -> None:
    result = _result()
    apply_segment_update(result, 0, {"text": "algo distinto aquí ahora", "speaker": "SPEAKER_01", "discarded": True})
    seg = revert_segment(result, 0)
    assert seg.text == " hola mundo cruel"
    assert seg.speaker == "SPEAKER_00"
    assert seg.flags == ["possible_hallucination"]
    assert [w.word for w in seg.words] == [" hola", " mundo", " cruel"]
    assert seg.original is None and seg.edited_at is None and not seg.discarded
    assert result.full_text == "hola mundo cruel segunda frase"
    with pytest.raises(AppError):
        revert_segment(result, 0)


def test_locked_result_bumps_revision_and_rejects_stale_writers(tmp_path: Path) -> None:
    path = tmp_path / "result.json"
    write_result_json(path, _result())
    with locked_result(path, 0) as result:
        apply_segment_update(result, 0, {"text": "hola"})
    stored = read_result_json(path)
    assert stored.revision == 1
    assert stored.segments[0].original is not None
    with pytest.raises(AppError) as conflict:
        with locked_result(path, 0):
            pass
    assert conflict.value.status_code == 409 and conflict.value.code == "RESULT_CONFLICT"
    # a failed change leaves the file untouched
    with pytest.raises(AppError):
        with locked_result(path, 1) as result:
            apply_segment_update(result, 0, {"text": " "})
    assert read_result_json(path).revision == 1
