import sys
import wave

from app.pipeline.asr import (
    FakeTranscriptionEngine,
    TranscriptionRequest,
    flag_hallucinations,
)
from app.pipeline.types import Segment


def _make_dummy_wav(path, duration_sec: float = 2.0) -> None:
    rate = 16000
    nframes = int(rate * duration_sec)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(b"\x00\x00" * nframes)


def test_importing_asr_module_does_not_import_ml_libraries():
    for forbidden in ("torch", "ctranslate2", "faster_whisper", "pyannote.audio", "whisperx"):
        assert forbidden not in sys.modules


def test_fake_transcription_engine_satisfies_contract(tmp_path):
    wav_path = tmp_path / "sample.wav"
    _make_dummy_wav(wav_path, duration_sec=3.0)

    progress_updates: list[float] = []
    engine = FakeTranscriptionEngine(detected_language="es", language_probability=0.42)
    req = TranscriptionRequest(
        audio_path=wav_path,
        duration_seconds=3.0,
        model_size="tiny",
        language=None,
    )
    out = engine.transcribe(req, on_progress=progress_updates.append)

    assert out.detected_language == "es"
    assert out.language_probability == 0.42
    assert len(out.segments) >= 1
    assert all(seg.end >= seg.start for seg in out.segments)
    assert all(len(seg.words) >= 1 for seg in out.segments)
    assert any(w["code"] == "LOW_LANGUAGE_CONFIDENCE" for w in out.warnings)
    assert len(progress_updates) >= 1


def test_flag_hallucinations_marks_repeated_segments_without_deleting():
    segments = [
        Segment(id=0, source_segment_id=0, start=0.0, end=1.0, text="Gracias."),
        Segment(id=1, source_segment_id=1, start=1.0, end=2.0, text="Gracias."),
        Segment(id=2, source_segment_id=2, start=2.0, end=3.0, text="Gracias."),
        Segment(id=3, source_segment_id=3, start=3.0, end=4.0, text="Gracias."),
        Segment(id=4, source_segment_id=4, start=4.0, end=5.0, text="Seguimos.", avg_logprob=-1.5, no_speech_prob=0.9),
    ]
    flagged = flag_hallucinations(segments)
    assert flagged is True
    assert len(segments) == 5
    assert "possible_hallucination" in segments[3].flags
    assert "possible_hallucination" in segments[4].flags
