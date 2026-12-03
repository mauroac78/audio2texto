import pytest

from app.bench.metrics import (
    compute_cer,
    compute_chrf,
    compute_der,
    compute_wer,
    parse_rttm,
)
from app.bench.normalize import normalize_text
from app.bench.resources import ResourceMonitor
from app.pipeline.diarization import SpeakerTurn


def test_normalize_text_for_wer():
    assert normalize_text("Hola, ¡Mundo!  123.") == "hola mundo 123"
    assert normalize_text("It's   fine; REALLY?") == "it's fine really"
    assert normalize_text("  Árbol\n\tgrande... ") == "árbol grande"


def test_compute_wer_and_cer():
    assert compute_wer("Hola mundo técnico hoy", "Hola, mundo técnico hoy.") == pytest.approx(0.0)
    # 1 substitution out of 4 words = 0.25
    assert compute_wer("uno dos tres cuatro", "uno dos cinco cuatro") == pytest.approx(0.25)
    assert compute_cer("hola", "hola") == pytest.approx(0.0)
    assert 0.0 < compute_cer("casa", "caza") <= 0.26
    assert compute_wer("", "") == 0.0
    assert compute_wer("", "algo") == 1.0


def test_parse_rttm_and_compute_der_permutation_invariant():
    rttm = "\n".join(
        [
            "SPEAKER file1 1 0.00 2.00 <NA> <NA> spkA <NA> <NA>",
            "SPEAKER file1 1 2.00 2.00 <NA> <NA> spkB <NA> <NA>",
        ]
    )
    ref_turns = parse_rttm(rttm)
    assert len(ref_turns) == 2
    assert ref_turns[0].speaker == "spkA"

    # Permuted labels SPEAKER_00 <-> spkA, SPEAKER_01 <-> spkB -> DER == 0.0
    hyp_perfect = [
        SpeakerTurn(start=0.0, end=2.0, speaker="SPEAKER_00"),
        SpeakerTurn(start=2.0, end=4.0, speaker="SPEAKER_01"),
    ]
    assert compute_der(ref_turns, hyp_perfect) == pytest.approx(0.0, abs=0.02)

    # Completely swapped speakers across the 4s file -> DER near 1.0 (modulo collar)
    hyp_wrong = [
        SpeakerTurn(start=0.0, end=4.0, speaker="SPEAKER_00"),
    ]
    der_half = compute_der(ref_turns, hyp_wrong, collar=0.0)
    assert 0.45 <= der_half <= 0.55


def test_compute_chrf():
    assert compute_chrf("Hello world, how are you?", "Hello world, how are you?") == pytest.approx(
        100.0, abs=0.01
    )
    assert compute_chrf("Hello world, how are you?", "zzzz qqqq xxxx") < 20.0


def test_resource_monitor_samples_ram():
    with ResourceMonitor(interval_seconds=0.01) as mon:
        buf = bytearray(1024 * 1024)
        buf[0] = 1
    assert mon.peak_ram_mb > 0.0
    assert mon.peak_vram_mb is None or mon.peak_vram_mb >= 0.0
