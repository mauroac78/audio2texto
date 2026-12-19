import sys

import pytest

from app.pipeline.alignment import NullAlignmentEngine, WhisperXAlignmentEngine
from app.pipeline.diarization import (
    PyannoteDiarizationEngine,
    SpeakerTurn,
    _extract_turns_from_output,
    assign_speakers_to_segments,
)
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


def test_assign_speakers_absorbs_micro_island_and_aligns_sentence_ending():
    turns = [
        SpeakerTurn(start=0.0, end=0.92, speaker="RAW_A"),
        SpeakerTurn(start=0.92, end=1.18, speaker="RAW_B"),
        SpeakerTurn(start=1.18, end=2.90, speaker="RAW_A"),
        SpeakerTurn(start=2.90, end=5.5, speaker="RAW_B"),
    ]
    seg = Segment(
        id=0,
        source_segment_id=0,
        start=0.0,
        end=5.5,
        text="Creo que sí claro. Vos sabés.",
        words=[
            WordTiming(start=0.1, end=0.90, word=" Creo"),
            # Micro-island inside RAW_A (<0.45s, gaps <0.35s, no terminal punct) -> absorbed into RAW_A
            WordTiming(start=0.95, end=1.15, word=" que"),
            WordTiming(start=1.20, end=2.88, word=" sí"),
            # Terminal sentence word closely following RAW_A (gap < 0.25s) while B continues at 3.15 -> aligned to A
            WordTiming(start=2.92, end=3.10, word=" claro."),
            WordTiming(start=3.15, end=3.7, word=" Vos"),
            WordTiming(start=3.8, end=4.5, word=" sabés."),
        ],
    )

    out_segments, speakers = assign_speakers_to_segments([seg], turns)
    assert len(out_segments) == 2
    assert out_segments[0].speaker == "SPEAKER_00"
    assert out_segments[0].text == "Creo que sí claro."
    assert out_segments[1].speaker == "SPEAKER_01"
    assert out_segments[1].text == "Vos sabés."
    assert [s["id"] for s in speakers] == ["SPEAKER_00", "SPEAKER_01"]


def test_assign_speakers_preserves_genuine_paused_backchannel():
    turns = [
        SpeakerTurn(start=0.0, end=1.5, speaker="RAW_A"),
        SpeakerTurn(start=2.0, end=2.3, speaker="RAW_B"),
        SpeakerTurn(start=2.8, end=4.0, speaker="RAW_A"),
    ]
    seg = Segment(
        id=0,
        source_segment_id=0,
        start=0.0,
        end=4.0,
        text="Hola. Sí. Seguimos",
        words=[
            WordTiming(start=0.2, end=1.0, word=" Hola."),
            # Genuine paused backchannel with punctuation -> NOT absorbed
            WordTiming(start=2.0, end=2.25, word=" Sí."),
            WordTiming(start=2.9, end=3.6, word=" Seguimos"),
        ],
    )
    out_segments, _ = assign_speakers_to_segments([seg], turns)
    assert [s.speaker for s in out_segments] == ["SPEAKER_00", "SPEAKER_01", "SPEAKER_00"]


def test_extract_turns_prefers_exclusive_diarization_from_pyannote4_output(tmp_path):
    class _FakeAnnotation:
        def __init__(self, items):
            self._items = items

        def itertracks(self, yield_label=False):
            class _Turn:
                def __init__(self, s, e):
                    self.start = s
                    self.end = e

            for s, e, spk in self._items:
                yield _Turn(s, e), None, spk

    class _FakeDiarizeOutput:
        def __init__(self):
            self.speaker_diarization = _FakeAnnotation([(0.0, 2.0, "S0"), (1.5, 3.0, "S1")])
            self.exclusive_speaker_diarization = _FakeAnnotation([(0.0, 1.8, "S0"), (1.8, 3.0, "S1")])

    turns = _extract_turns_from_output(_FakeDiarizeOutput())
    assert turns == [
        SpeakerTurn(start=0.0, end=1.8, speaker="S0"),
        SpeakerTurn(start=1.8, end=3.0, speaker="S1"),
    ]

    legacy_turns = _extract_turns_from_output(_FakeAnnotation([(0.0, 1.0, "A")]))
    assert legacy_turns == [SpeakerTurn(start=0.0, end=1.0, speaker="A")]

    eng = PyannoteDiarizationEngine(models_dir=tmp_path, model_alias="pyannote-community-1")
    assert eng.repo_id == "pyannote/speaker-diarization-community-1"
    (tmp_path / "diarization" / eng.model_id).mkdir(parents=True)
    (tmp_path / "diarization" / eng.model_id / "config.yaml").write_text("pipeline: {}", encoding="utf-8")
    assert eng._resolve_model_source() == str(tmp_path / "diarization" / eng.model_id)


def test_the_steps_of_pyannote_become_one_fraction_that_only_grows():
    from app.pipeline.diarization import progress_hook

    seen: list[float] = []
    hook = progress_hook(seen.append)
    # The calls pyannote.audio 4 makes, with its names and arguments
    for done in (0, 32, 64, 70):
        hook("segmentation", None, file={}, total=70, completed=done)
    hook("segmentation", object(), file={})
    hook("speaker_counting", object(), file={})
    for done in (0, 1, 2, 3):
        hook("embeddings", object(), file={}, total=3, completed=done)
    hook("embeddings", object(), file={})
    hook("discrete_diarization", object(), file={})

    assert len(seen) == 8
    assert seen == sorted(seen)
    assert (seen[0], seen[-1]) == (0.0, 0.95)
    hook("segmentation", None, total=10, completed=32)  # the last batch may go past the total
    hook("embeddings", None, total=0, completed=0)
    assert seen[8:] == [0.15]
