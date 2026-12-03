import wave

import pytest

from app.pipeline.diarization import FakeDiarizationEngine, SpeakerTurn


def _make_dummy_wav(path, duration_sec: float = 4.0) -> None:
    rate = 16000
    nframes = int(rate * duration_sec)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(b"\x00\x00" * nframes)


@pytest.mark.parametrize("num_speakers,expected_unique", [(None, 2), (3, 3)])
def test_fake_diarization_engine_satisfies_contract(tmp_path, num_speakers, expected_unique):
    wav_path = tmp_path / "conv.wav"
    _make_dummy_wav(wav_path, duration_sec=6.0)

    engine = FakeDiarizationEngine()
    turns = engine.diarize(wav_path, num_speakers=num_speakers, device="cpu")

    assert len(turns) >= expected_unique
    assert all(isinstance(t, SpeakerTurn) for t in turns)
    assert all(0.0 <= t.start < t.end <= 6.01 for t in turns)
    unique_speakers = {t.speaker for t in turns}
    assert len(unique_speakers) == expected_unique


def test_fake_diarization_respects_min_and_max_speakers(tmp_path):
    wav_path = tmp_path / "conv2.wav"
    _make_dummy_wav(wav_path, duration_sec=4.0)

    engine = FakeDiarizationEngine()
    turns = engine.diarize(wav_path, min_speakers=3, max_speakers=4, device="cpu")
    unique = {t.speaker for t in turns}
    assert 3 <= len(unique) <= 4
