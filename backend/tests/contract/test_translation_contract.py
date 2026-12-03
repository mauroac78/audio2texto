from app.pipeline.translation import FakeTranslationEngine, translate_segments
from app.pipeline.types import Segment, WordTiming


def test_fake_translation_engine_satisfies_contract():
    engine = FakeTranslationEngine()
    pairs = engine.available_pairs()
    assert len(pairs) >= 4
    assert engine.supports_pair("es", "en") is True
    assert engine.supports_pair("es", "ja") is False

    out_texts = engine.translate_texts(["Hola mundo.", "Adiós."], source_lang="es", target_lang="en")
    assert len(out_texts) == 2
    assert out_texts[0].startswith("[en]")


def test_translate_segments_preserves_timestamps_speaker_and_metadata():
    engine = FakeTranslationEngine()
    segs = [
        Segment(
            id=0,
            source_segment_id=0,
            start=0.5,
            end=2.1,
            speaker="SPEAKER_00",
            text="Hola a todos.",
            words=[WordTiming(start=0.5, end=1.0, word="Hola", speaker="SPEAKER_00")],
        ),
        Segment(
            id=1,
            source_segment_id=1,
            start=3.2,
            end=5.0,
            speaker="SPEAKER_01",
            text="Bienvenidos al proyecto.",
        ),
    ]

    translated_segs, full_translated = translate_segments(
        engine=engine,
        segments=segs,
        source_lang="es",
        target_lang="en",
        max_tokens=256,
    )
    assert len(translated_segs) == 2
    assert translated_segs[0].start == 0.5
    assert translated_segs[0].end == 2.1
    assert translated_segs[0].speaker == "SPEAKER_00"
    assert translated_segs[0].text == "Hola a todos."
    assert translated_segs[0].translated_text is not None and "[en]" in translated_segs[0].translated_text
    assert translated_segs[1].speaker == "SPEAKER_01"
    assert translated_segs[1].translated_text is not None
    assert full_translated == f"{translated_segs[0].translated_text} {translated_segs[1].translated_text}"
