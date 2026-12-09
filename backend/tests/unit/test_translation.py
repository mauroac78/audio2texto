import json
import sys

import pytest

from app.api.schemas import JobOptions
from app.core.config import Settings
from app.core.errors import AppError
from app.models.manager import ModelManager, discover_argos_pairs
from app.pipeline.translation import (
    create_translation_engine,
    group_segments_for_translation,
    redistribute_translation,
    supported_iso_codes,
    to_flores200,
    to_language_name,
    to_madlad_tag,
)
from app.pipeline.translation.engines import _SubwordNmtBpe
from app.pipeline.types import Segment
from app.services.jobs import validate_job_options


def test_importing_translation_package_does_not_import_ml_libraries():
    for forbidden in (
        "argostranslate",
        "ctranslate2",
        "sentencepiece",
        "transformers",
        "torch",
        "pyannote.audio",
    ):
        assert forbidden not in sys.modules


def test_lang_codes_mappings():
    assert to_flores200("es") == "spa_Latn"
    assert to_flores200("en") == "eng_Latn"
    assert to_flores200("pt") == "por_Latn"
    assert to_madlad_tag("es") == "<2es>"
    assert to_language_name("es") == "Spanish"
    assert to_language_name("pt") == "Portuguese"
    assert "es" in supported_iso_codes("nllb")
    assert "en" in supported_iso_codes("madlad")
    with pytest.raises(ValueError):
        to_flores200("xx-unknown")


def test_group_segments_respects_speaker_pause_and_token_limits():
    segs = [
        Segment(id=0, source_segment_id=0, start=0.0, end=1.0, text="Hola,", speaker="SPEAKER_00"),
        Segment(id=1, source_segment_id=1, start=1.2, end=2.0, text="¿cómo estás?", speaker="SPEAKER_00"),
        # Speaker change: must NOT merge with seg 1 even though gap is 0.1s
        Segment(id=2, source_segment_id=2, start=2.1, end=3.0, text="Muy bien.", speaker="SPEAKER_01"),
        # Long pause >= 0.7s: must split
        Segment(id=3, source_segment_id=3, start=4.0, end=5.5, text="Seguimos luego.", speaker="SPEAKER_01"),
        # Exceeds max_tokens=6 on next segment
        Segment(
            id=4,
            source_segment_id=4,
            start=5.6,
            end=7.0,
            text="Esta oración es bastante larga para probar límite",
            speaker="SPEAKER_01",
        ),
    ]
    blocks = group_segments_for_translation(segs, max_tokens=6)
    assert len(blocks) == 4
    assert [s.id for s in blocks[0].segments] == [0, 1]
    assert blocks[0].speaker == "SPEAKER_00"
    assert blocks[0].text == "Hola, ¿cómo estás?"
    assert [s.id for s in blocks[1].segments] == [2]
    assert blocks[1].speaker == "SPEAKER_01"
    assert [s.id for s in blocks[2].segments] == [3]
    assert [s.id for s in blocks[3].segments] == [4]


def test_redistribute_translation_sentence_match_and_proportional_split():
    s0 = Segment(id=0, source_segment_id=0, start=0.0, end=1.0, text="Hola amigo.")
    s1 = Segment(id=1, source_segment_id=1, start=1.1, end=2.0, text="Todo bien.")
    assert redistribute_translation([s0], "  Hello friend. ") == ["Hello friend."]
    assert redistribute_translation([s0, s1], "Hello friend. Everything is fine.") == [
        "Hello friend.",
        "Everything is fine.",
    ]

    # Single translated sentence spanning two source segments -> proportional word split without losing words
    parts = redistribute_translation([s0, s1], "one two three four five six")
    assert len(parts) == 2
    assert " ".join(parts).split() == ["one", "two", "three", "four", "five", "six"]
    assert all(len(p) > 0 for p in parts)


def test_discover_argos_pairs_and_pivot_without_importing_argos(tmp_path):
    pkg_root = tmp_path / "packages"
    for name, src, tgt in [
        ("translate-en_es-1_0", "en", "es"),
        ("translate-es_en-1_0", "es", "en"),
        ("translate-en_pt-1_0", "en", "pt"),
    ]:
        pdir = pkg_root / name
        pdir.mkdir(parents=True)
        (pdir / "metadata.json").write_text(
            json.dumps({"from_code": src, "to_code": tgt}),
            encoding="utf-8",
        )

    pairs = discover_argos_pairs([pkg_root])
    pair_map = {(p["source"], p["target"]): p["pivot"] for p in pairs}
    assert pair_map[("en", "es")] is False
    assert pair_map[("es", "en")] is False
    assert pair_map[("en", "pt")] is False
    assert pair_map[("es", "pt")] is True  # pivots via en
    assert ("es", "es") not in pair_map
    assert "argostranslate" not in sys.modules


def test_commercial_policy_and_forced_language_option_validation(tmp_path):
    settings = Settings(
        data_dir=tmp_path,
        asr_backend="fake",
        translator_backend="fake",
        allow_noncommercial_models=False,
    )
    mm = ModelManager(settings)
    caps = mm.get_capabilities()
    assert any(p["source"] == "es" and p["target"] == "en" for p in caps["translation_pairs"])

    # Supported forced pair -> passes
    opts_ok = validate_job_options(JobOptions(language="es", translate_to="en"), mm)
    assert opts_ok["translate_to"] == "en"

    # Unsupported forced pair -> 400 TRANSLATION_PAIR_UNSUPPORTED
    with pytest.raises(AppError) as exc_info:
        validate_job_options(JobOptions(language="es", translate_to="ja"), mm)
    assert exc_info.value.code == "TRANSLATION_PAIR_UNSUPPORTED"
    assert exc_info.value.status_code == 400

    # Auto-detect (language=None) + translate_to="ja" -> allowed at API creation (validated at runtime)
    opts_auto = validate_job_options(JobOptions(language=None, translate_to="ja"), mm)
    assert opts_auto["translate_to"] == "ja"

    # Same language -> allowed at creation (skipped with warning at runtime)
    opts_same = validate_job_options(JobOptions(language="es", translate_to="es"), mm)
    assert opts_same["translate_to"] == "es"

    # Attempting to instantiate NLLB without opt-in -> NONCOMMERCIAL_MODEL_BLOCKED
    with pytest.raises(AppError) as nllb_exc:
        create_translation_engine(
            "nllb",
            models_dir=tmp_path / "models",
            device="cpu",
            compute_type="int8",
            offline=True,
            allow_noncommercial=False,
        )
    assert nllb_exc.value.code == "NONCOMMERCIAL_MODEL_BLOCKED"


def test_subword_nmt_bpe_decodes_html_entities_and_contractions(tmp_path):
    codes = tmp_path / "bpe.model"
    codes.write_text("#version: 0.2\nW h\n", encoding="utf-8")
    bpe = _SubwordNmtBpe(codes)
    out = bpe.decode_tokens(
        ["What", "&apos;s", "to", "be", "done", "?", "I", "&apos;m", "doesn", "&apos;t", "."]
    )
    assert out == "What's to be done? I'm doesn't."
