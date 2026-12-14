from __future__ import annotations

import pytest

from app.core.errors import AppError
from app.pipeline.exporters import export_result
from app.pipeline.types import JobResultPayload, Segment, WordTiming
from app.services.transcript_edits import (
    TRANSLATION_CHECK_FLAG,
    TRANSLATION_PENDING_FLAG,
    apply_segment_update,
    count_edited_segments,
    retime_words,
    revert_segment_group,
    split_segment,
)


def _words(tokens: list[str], start: float, step: float, speaker: str | None) -> list[WordTiming]:
    return [
        WordTiming(start=start + i * step, end=start + i * step + step * 0.8, word=f" {t}", probability=0.5, speaker=speaker)
        for i, t in enumerate(tokens)
    ]


def _result(with_words: bool = True) -> JobResultPayload:
    tokens = "sí claro y vos qué pensás de eso".split()
    seg0 = Segment(
        id=0,
        source_segment_id=0,
        start=0.0,
        end=8.0,
        text=" " + " ".join(tokens),
        speaker="SPEAKER_00",
        translated_text="yes of course and what do you think about it",
        flags=["possible_hallucination"],
        words=_words(tokens, 0.0, 1.0, "SPEAKER_00") if with_words else [],
    )
    seg1 = Segment(
        id=1,
        source_segment_id=1,
        start=9.0,
        end=10.0,
        text=" bueno",
        speaker="SPEAKER_01",
        translated_text="well",
        words=_words(["bueno"], 9.0, 1.0, "SPEAKER_01") if with_words else [],
    )
    return JobResultPayload(
        job_id="job",
        detected_language="es",
        language_probability=1.0,
        duration_seconds=10.0,
        full_text="",
        segments=[seg0, seg1],
        translated_to="en",
        translated_full_text="",
        speakers=[
            {"id": "SPEAKER_00", "total_speech_seconds": 8.0},
            {"id": "SPEAKER_01", "total_speech_seconds": 1.0},
        ],
    )


def test_retime_keeps_the_timings_of_untouched_words() -> None:
    seg = _result().segments[0]
    before = [(w.start, w.end) for w in seg.words]
    # "qué pensás" -> "qué opinás vos": one word replaced, one added
    words = retime_words(seg, "sí claro y vos qué opinás vos de eso")
    assert [w.word.strip() for w in words] == "sí claro y vos qué opinás vos de eso".split()
    assert [(w.start, w.end) for w in words[:5]] == before[:5]
    assert [(w.start, w.end) for w in words[-2:]] == before[-2:]
    # The new words share exactly the time the replaced one took
    assert words[5].start == before[5][0] and words[6].end == pytest.approx(before[5][1])
    assert words[5].probability == 1.0 and words[0].probability == 0.5


def test_retime_handles_deleted_and_inserted_words() -> None:
    seg = _result().segments[0]
    deleted = retime_words(seg, "sí claro vos qué pensás de eso")
    assert [w.word.strip() for w in deleted] == "sí claro vos qué pensás de eso".split()
    assert deleted[2].start == seg.words[3].start
    inserted = retime_words(seg, "sí claro y vos che qué pensás de eso")
    assert [w.word.strip() for w in inserted][4] == "che"
    assert inserted[0].start == seg.words[0].start and inserted[-1].end == seg.words[-1].end
    assert inserted[4].start >= seg.words[3].start


def test_split_in_three_cuts_at_word_timings() -> None:
    result = _result()
    parts = split_segment(result, 0, 3, 7, "SPEAKER_01")  # "vos qué pensás de eso"
    assert [p.text.strip() for p in parts] == ["sí claro y", "vos qué pensás de eso"]
    result = _result()
    parts = split_segment(result, 0, 3, 5, "SPEAKER_01")  # "vos qué pensás"
    assert [p.text.strip() for p in parts] == ["sí claro y", "vos qué pensás", "de eso"]
    assert [p.speaker for p in parts] == ["SPEAKER_00", "SPEAKER_01", "SPEAKER_00"]
    assert parts[0].id == 0 and {parts[1].id, parts[2].id} == {2, 3}
    assert parts[0].start == 0.0 and parts[-1].end == 8.0
    assert parts[1].start == 3.0 and parts[1].end == pytest.approx(5.8)
    assert {w.speaker for w in parts[1].words} == {"SPEAKER_01"}
    assert all(p.split_of == 0 and p.original is not None for p in parts)
    assert [s.id for s in result.segments] == [0, parts[1].id, parts[2].id, 1]
    # One correction in the jobs list, not three
    assert count_edited_segments(result) == 1
    # Speech time moved to the other voice
    totals = {e["id"]: e["total_speech_seconds"] for e in result.speakers}
    assert totals["SPEAKER_01"] == pytest.approx(0.8 + 2.8)


def test_split_keeps_the_translation_on_the_longest_part() -> None:
    result = _result()
    parts = split_segment(result, 0, 3, 5, "SPEAKER_01")
    # 3, 3 and 2 words: on a tie the first longest part keeps it
    assert parts[0].translated_text == "yes of course and what do you think about it"
    assert parts[1].translated_text == "" and parts[2].translated_text == ""
    result = _result()
    parts = split_segment(result, 0, 0, 1, "SPEAKER_01")  # "sí claro" | rest (6 words)
    assert parts[1].translated_text == "yes of course and what do you think about it"
    assert parts[0].translated_text == "" and TRANSLATION_PENDING_FLAG in parts[0].flags
    assert "possible_hallucination" not in parts[0].flags
    # Translating the part by hand clears the reminder
    apply_segment_update(result, parts[0].id, {"translated_text": "yes, sure"})
    assert TRANSLATION_PENDING_FLAG not in parts[0].flags
    body, _ = export_result(result, "txt", variant="translated")
    assert "yes, sure" in body


def test_the_part_that_keeps_the_translation_goes_to_review() -> None:
    result = _result()
    parts = split_segment(result, 0, 0, 1, "SPEAKER_01")
    # It still holds the translation of the words that moved, so it is listed for review
    assert TRANSLATION_CHECK_FLAG in parts[1].flags
    assert TRANSLATION_CHECK_FLAG not in parts[0].flags
    # Fixing its translation clears it
    apply_segment_update(result, parts[1].id, {"translated_text": "and what do you think about it"})
    assert TRANSLATION_CHECK_FLAG not in parts[1].flags
    # "Está bien" clears it too
    result = _result()
    parts = split_segment(result, 0, 0, 1, "SPEAKER_01")
    apply_segment_update(result, parts[1].id, {"reviewed": True})
    assert TRANSLATION_CHECK_FLAG not in parts[1].flags
    # Splitting a part again does not pile up stale reminders
    parts = split_segment(result, parts[1].id, 0, 0, "SPEAKER_00")
    assert all(p.flags.count(TRANSLATION_CHECK_FLAG) <= 1 for p in parts)


def test_revert_any_part_rejoins_the_original_fragment() -> None:
    result = _result()
    parts = split_segment(result, 0, 3, 5, "SPEAKER_01")
    apply_segment_update(result, parts[2].id, {"text": "de esto"})
    # Splitting a part again stays in the same group
    more = split_segment(result, parts[0].id, 0, 0, "SPEAKER_01")
    assert all(p.split_of == 0 for p in more)
    restored, removed = revert_segment_group(result, parts[1].id)
    assert restored.id == 0 and restored.split_of is None and restored.original is None
    assert restored.text.strip() == "sí claro y vos qué pensás de eso"
    assert restored.speaker == "SPEAKER_00" and restored.flags == ["possible_hallucination"]
    assert (restored.start, restored.end) == (0.0, 8.0) and len(restored.words) == 8
    assert sorted(removed) == sorted({s for s in [parts[1].id, parts[2].id, more[-1].id] if s != 0})
    assert [s.id for s in result.segments] == [0, 1]
    assert count_edited_segments(result) == 0


def test_split_whole_fragment_only_changes_the_speaker() -> None:
    result = _result()
    parts = split_segment(result, 1, 0, 0, "SPEAKER_00")
    assert len(parts) == 1 and parts[0].speaker == "SPEAKER_00" and parts[0].split_of is None


def test_split_without_word_timings_cuts_in_proportion() -> None:
    result = _result(with_words=False)
    parts = split_segment(result, 0, 2, 3, "SPEAKER_01")  # "y vos"
    assert [p.text.strip() for p in parts] == ["sí claro", "y vos", "qué pensás de eso"]
    assert parts[0].start == 0.0 and parts[-1].end == 8.0
    assert 0.0 < parts[1].start < parts[1].end < 8.0
    assert all(p.words == [] for p in parts)


def test_split_validation() -> None:
    result = _result()
    with pytest.raises(AppError):
        split_segment(result, 0, 5, 3, "SPEAKER_01")
    with pytest.raises(AppError):
        split_segment(result, 0, 0, 99, "SPEAKER_01")
    with pytest.raises(AppError):
        split_segment(result, 0, 0, 1, "SPEAKER_09")
    with pytest.raises(AppError):
        split_segment(result, 42, 0, 0, "SPEAKER_01")
