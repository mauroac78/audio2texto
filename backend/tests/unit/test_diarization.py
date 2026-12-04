import sys

import pytest

from app.pipeline.alignment import NullAlignmentEngine, WhisperXAlignmentEngine
from app.pipeline.diarization import SpeakerTurn, assign_speakers_to_segments
from app.pipeline.types import Segment, WordTiming


def test_importing_diarization_and_alignment_does_not_import_ml_libraries():
    for forbidden in ("torch", "pyannote.audio", "whisperx", "ctranslate2", "faster_whisper"):
        assert forbidden not in sys.modules


def test_assign_speakers_overlap_and_nearest_fallback_and_normalization():
    # Raw speaker "SPEAKER_B" appears first chronologically, so it must become SPEAKER_00.
    turns = [
        SpeakerTurn(start=0.0, end=2.0, speaker="SPEAKER_B"),
        SpeakerTurn(start=2.5, end=5.0, speaker="SPEAKER_A"),
    ]
    segments = [
        Segment(
            id=10,
            source_segment_id=10,
            start=0.0,
            end=4.0,
            text="Hola todos bienvenidos ahora",
            avg_logprob=-0.2,
            no_speech_prob=0.01,
            flags=[],
            words=[
                WordTiming(start=0.1, end=0.8, word=" Hola", probability=0.95),
                # Spans boundary, mostly in SPEAKER_B (0.8..2.0 vs 2.5..2.0=0) -> SPEAKER_B
                WordTiming(start=1.2, end=1.9, word=" todos", probability=0.92),
                # In gap [2.0, 2.5], midpoint 2.2: distance to [0,2]=0.2 vs [2.5,5]=0.3 -> nearest turn is SPEAKER_B
                WordTiming(start=2.1, end=2.2, word=" pues", probability=0.88),
                # Overlaps SPEAKER_A [2.5, 5.0]
                WordTiming(start=2.6, end=3.3, word=" bienvenidos", probability=0.96),
                WordTiming(start=3.4, end=4.0, word=" ahora", probability=0.94),
            ],
        )
    ]

    out_segments, speakers = assign_speakers_to_segments(segments, turns)

    # Re-segmented at speaker change between "pues" (SPEAKER_00) and "bienvenidos" (SPEAKER_01)
    assert len(out_segments) == 2

    s0, s1 = out_segments
    assert s0.id == 0
    assert s0.source_segment_id == 10
    assert s0.speaker == "SPEAKER_00"
    assert s0.text == "Hola todos pues"
    assert s0.start == pytest.approx(0.1)
    assert s0.end == pytest.approx(2.2)
    assert [w.speaker for w in s0.words] == ["SPEAKER_00", "SPEAKER_00", "SPEAKER_00"]
    assert s0.avg_logprob == pytest.approx(-0.2)

    assert s1.id == 1
    assert s1.source_segment_id == 10
    assert s1.speaker == "SPEAKER_01"
    assert s1.text == "bienvenidos ahora"
    assert s1.start == pytest.approx(2.6)
    assert s1.end == pytest.approx(4.0)
    assert [w.speaker for w in s1.words] == ["SPEAKER_01", "SPEAKER_01"]

    assert speakers == [
        {"id": "SPEAKER_00", "total_speech_seconds": pytest.approx(2.1, abs=1e-3)},
        {"id": "SPEAKER_01", "total_speech_seconds": pytest.approx(1.4, abs=1e-3)},
    ]


def test_assign_speakers_handles_segment_without_words():
    turns = [
        SpeakerTurn(start=0.0, end=3.0, speaker="spk_z"),
        SpeakerTurn(start=3.0, end=6.0, speaker="spk_a"),
    ]
    segments = [
        Segment(id=0, source_segment_id=0, start=0.2, end=2.5, text="First turn.", words=[]),
        Segment(id=1, source_segment_id=1, start=3.2, end=5.7, text="Second turn.", words=[]),
    ]

    out_segments, speakers = assign_speakers_to_segments(segments, turns)
    assert [s.speaker for s in out_segments] == ["SPEAKER_00", "SPEAKER_01"]
    assert speakers == [
        {"id": "SPEAKER_00", "total_speech_seconds": pytest.approx(2.3, abs=1e-3)},
        {"id": "SPEAKER_01", "total_speech_seconds": pytest.approx(2.5, abs=1e-3)},
    ]


def test_assign_speakers_empty_turns_preserves_segments():
    segments = [
        Segment(id=0, source_segment_id=0, start=0.0, end=1.5, text="Solo texto."),
    ]
    out_segments, speakers = assign_speakers_to_segments(segments, [])
    assert speakers == []
    assert len(out_segments) == 1
    assert out_segments[0].text == "Solo texto."
    assert out_segments[0].speaker is None


def test_aligners_fail_gracefully_without_crashing(tmp_path):
    seg = Segment(id=0, source_segment_id=0, start=0.0, end=1.0, text="Hola")
    null_aligner = NullAlignmentEngine()
    aligned, warnings = null_aligner.align(tmp_path / "missing.wav", [seg], "es")
    assert len(aligned) == 1
    assert warnings == []

    wx_aligner = WhisperXAlignmentEngine()
    aligned2, warnings2 = wx_aligner.align(tmp_path / "missing.wav", [seg], "es")
    assert len(aligned2) == 1
    assert any(w["code"] == "ALIGNMENT_UNAVAILABLE" for w in warnings2)
