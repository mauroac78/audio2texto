from __future__ import annotations

import pytest

from app.core.errors import AppError
from app.pipeline.exporters import export_result
from app.pipeline.types import JobResultPayload, Segment, WordTiming
from app.services.transcript_edits import (
    apply_segment_update,
    count_edited_segments,
    create_speaker,
    delete_speaker,
    merge_speakers,
    revert_segment,
    undo_speaker_merge,
)


def _seg(seg_id: int, start: float, end: float, text: str, speaker: str | None) -> Segment:
    words = []
    tokens = text.split()
    step = (end - start) / len(tokens)
    for i, tok in enumerate(tokens):
        words.append(WordTiming(start=start + i * step, end=start + (i + 1) * step, word=f" {tok}", speaker=speaker))
    return Segment(id=seg_id, source_segment_id=seg_id, start=start, end=end, text=f" {text}", speaker=speaker, words=words)


def _result(diarized: bool = True) -> JobResultPayload:
    spk = (lambda s: s) if diarized else (lambda s: None)
    segments = [
        _seg(0, 0.0, 2.0, "hola qué tal", spk("SPEAKER_00")),
        _seg(1, 2.0, 3.0, "bien y vos", spk("SPEAKER_01")),
        _seg(2, 3.0, 5.0, "todo tranquilo", spk("SPEAKER_02")),
        _seg(3, 5.0, 6.0, "me alegro", spk("SPEAKER_01")),
    ]
    return JobResultPayload(
        job_id="job",
        detected_language="es",
        language_probability=0.99,
        duration_seconds=6.0,
        full_text=" ".join(s.text.strip() for s in segments),
        segments=segments,
        speakers=[
            {"id": "SPEAKER_00", "total_speech_seconds": 2.0},
            {"id": "SPEAKER_01", "total_speech_seconds": 2.0},
            {"id": "SPEAKER_02", "total_speech_seconds": 2.0},
        ]
        if diarized
        else [],
        speaker_names={"SPEAKER_00": "Ana", "SPEAKER_02": "Beto"} if diarized else {},
    )


def _ids(result: JobResultPayload) -> list[str]:
    return [str(e["id"]) for e in result.speakers]


def test_merge_moves_fragments_and_words_and_records_it() -> None:
    result = _result()
    moved = merge_speakers(result, "SPEAKER_02", "SPEAKER_00")
    assert moved == 1
    assert _ids(result) == ["SPEAKER_00", "SPEAKER_01"]
    seg = result.segments[2]
    assert seg.speaker == "SPEAKER_00" and {w.speaker for w in seg.words} == {"SPEAKER_00"}
    assert "SPEAKER_02" not in result.speaker_names
    assert result.speakers[0]["total_speech_seconds"] == pytest.approx(4.0)
    # A voice-level fix, not a fragment correction
    assert seg.original is None and count_edited_segments(result) == 0
    record = result.speaker_merges[0]
    assert record["from"] == "SPEAKER_02" and record["name"] == "Beto" and record["segment_ids"] == [2]
    # It survives a round trip through result.json
    again = JobResultPayload.from_dict(result.to_dict())
    assert again.speaker_merges[0]["segment_ids"] == [2]


def test_undo_merge_restores_voice_name_and_only_its_fragments() -> None:
    result = _result()
    merge_speakers(result, "SPEAKER_02", "SPEAKER_00")
    # Meanwhile the person moved one of the joined fragments elsewhere: that choice stays
    result.segments.append(_seg(4, 6.0, 7.0, "otra cosa", "SPEAKER_02"))
    result.segments[4].speaker = "SPEAKER_00"
    undo_speaker_merge(result, "SPEAKER_02")
    assert _ids(result) == ["SPEAKER_00", "SPEAKER_01", "SPEAKER_02"]
    assert result.speaker_names["SPEAKER_02"] == "Beto"
    assert result.segments[2].speaker == "SPEAKER_02"
    assert result.segments[0].speaker == "SPEAKER_00"  # never belonged to SPEAKER_02
    assert result.speaker_merges == []
    with pytest.raises(AppError):
        undo_speaker_merge(result, "SPEAKER_02")


def test_undo_follows_a_chain_of_merges() -> None:
    result = _result()
    merge_speakers(result, "SPEAKER_02", "SPEAKER_01")
    merge_speakers(result, "SPEAKER_01", "SPEAKER_00")
    assert {s.speaker for s in result.segments} == {"SPEAKER_00"}
    undo_speaker_merge(result, "SPEAKER_02")
    assert result.segments[2].speaker == "SPEAKER_02"
    assert result.segments[1].speaker == "SPEAKER_00"


def test_merge_validation() -> None:
    result = _result()
    with pytest.raises(AppError):
        merge_speakers(result, "SPEAKER_00", "SPEAKER_00")
    with pytest.raises(AppError):
        merge_speakers(result, "SPEAKER_09", "SPEAKER_00")


def test_revert_of_a_moved_fragment_stays_in_the_surviving_voice() -> None:
    result = _result()
    apply_segment_update(result, 2, {"text": "todo muy tranquilo"})
    merge_speakers(result, "SPEAKER_02", "SPEAKER_00")
    seg = revert_segment(result, 2)
    assert seg.text.strip() == "todo tranquilo"
    assert seg.speaker == "SPEAKER_00"


def test_create_speaker_numbers_after_existing_and_joined_voices() -> None:
    result = _result()
    merge_speakers(result, "SPEAKER_02", "SPEAKER_00")
    new_id = create_speaker(result, "  Carla  ")
    assert new_id == "SPEAKER_03"  # SPEAKER_02 is kept free for "Separar de nuevo"
    assert result.speaker_names[new_id] == "Carla"
    assert next(e for e in result.speakers if e["id"] == new_id)["total_speech_seconds"] == 0
    apply_segment_update(result, 1, {"speaker": new_id})
    assert result.segments[1].speaker == new_id
    with pytest.raises(AppError):
        create_speaker(result, "x" * 81)


def test_create_speaker_without_separated_voices_starts_two() -> None:
    result = _result(diarized=False)
    new_id = create_speaker(result, None)
    assert _ids(result) == ["SPEAKER_00", "SPEAKER_01"] and new_id == "SPEAKER_01"
    assert {s.speaker for s in result.segments} == {"SPEAKER_00"}
    assert result.speakers[0]["total_speech_seconds"] == pytest.approx(6.0)


def test_delete_only_empty_voices_and_exports_skip_empty_ones() -> None:
    result = _result()
    new_id = create_speaker(result, "Nadie")
    body, _ = export_result(result, "json")
    assert new_id not in body
    with pytest.raises(AppError) as err:
        delete_speaker(result, "SPEAKER_01")
    assert err.value.code == "SPEAKER_IN_USE"
    delete_speaker(result, new_id)
    assert new_id not in _ids(result) and new_id not in result.speaker_names
