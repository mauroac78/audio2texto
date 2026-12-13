"""Choosing the translator per job: Hy-MT3, the installed-translator list and option validation."""

from __future__ import annotations

import pytest

from app.api.schemas import JobOptions
from app.core.config import Settings
from app.core.errors import AppError
from app.models.manager import ModelManager, load_registry
from app.pipeline.translation import HyMT3TranslationEngine, create_translation_engine
from app.services.dedup import compute_layer_keys
from app.services.jobs import validate_job_options


def _settings(tmp_path, **overrides) -> Settings:
    base = {
        "data_dir": tmp_path / "data",
        "models_dir": tmp_path / "models",
        "asr_backend": "fake",
        "diarization_backend": "fake",
        "default_whisper_model": "tiny",
        "allowed_models": "tiny",
        "argos_packages_dir": tmp_path / "no-argos",
    }
    base.update(overrides)
    return Settings(**base)


def _install_hymt3(tmp_path) -> None:
    target = tmp_path / "models" / "translation" / "hy-mt3-1.8b"
    target.mkdir(parents=True)
    (target / "config.json").write_text("{}", encoding="utf-8")
    (target / "model.safetensors").write_bytes(b"weights")


@pytest.fixture(autouse=True)
def _no_user_argos(monkeypatch, tmp_path):
    # Argos packages installed on the machine running the tests must not leak into these checks
    monkeypatch.delenv("ARGOS_PACKAGES_DIR", raising=False)
    monkeypatch.setattr("pathlib.Path.home", lambda: tmp_path / "home")


def test_hymt3_is_registered_as_a_commercial_translator_pinned_to_a_revision():
    entry = load_registry().by_alias("translation", "hymt3")
    assert entry is not None
    assert entry.id == "hy-mt3-1.8b"
    assert entry.repo_id == "tencent/Hy-MT3-1.8B"
    assert entry.license == "Apache-2.0"
    assert entry.commercial_use == "true"
    assert len(entry.revision) == 40  # the commit that was measured, not a moving branch


def test_a_cut_hymt3_download_does_not_count_as_installed(tmp_path):
    target = tmp_path / "models" / "translation" / "hy-mt3-1.8b"
    (target / ".cache" / "huggingface" / "download").mkdir(parents=True)
    (target / "config.json").write_text("{}", encoding="utf-8")
    manager = ModelManager(_settings(tmp_path, translator_backend="fake"))
    assert manager.is_cached(manager.get_translator_entry("hymt3")) is False
    assert [t["id"] for t in manager.get_capabilities()["translators"]] == ["fake"]
    (target / "model.safetensors").write_bytes(b"weights")
    assert manager.is_cached(manager.get_translator_entry("hymt3")) is True


def test_hymt3_engine_prompt_pairs_and_factory(tmp_path):
    engine = create_translation_engine("hymt3", models_dir=tmp_path, device="cpu")
    assert isinstance(engine, HyMT3TranslationEngine)
    assert engine.supports_pair("es", "en")
    assert not engine.supports_pair("es", "es")
    assert not engine.supports_pair("es", "xx")
    assert engine.available_pairs() == []  # not downloaded

    prompt = HyMT3TranslationEngine.build_prompt("Hola, ¿cómo estás?", "en")
    assert prompt.startswith("Translate the following text into English.")
    assert prompt.endswith("\n\nHola, ¿cómo estás?")

    _install_hymt3(tmp_path)
    engine = create_translation_engine("hymt3", models_dir=tmp_path / "models", device="cpu")
    pairs = {(p.source, p.target) for p in engine.available_pairs()}
    assert ("es", "en") in pairs and ("en", "es") in pairs


def test_capabilities_offer_each_installed_translator_with_the_default_first(tmp_path):
    _install_hymt3(tmp_path)
    caps = ModelManager(_settings(tmp_path, translator_backend="fake")).get_capabilities()
    assert [t["id"] for t in caps["translators"]] == ["fake", "hymt3"]
    assert caps["default_translator"] == "fake"
    union = {(p["source"], p["target"]) for p in caps["translation_pairs"]}
    # fake only knows es/en/pt/fr; Hy-MT3 adds e.g. Japanese, so the union offers it
    assert ("es", "ja") in union and ("es", "en") in union


def test_default_falls_back_to_an_installed_translator(tmp_path):
    _install_hymt3(tmp_path)
    caps = ModelManager(_settings(tmp_path, translator_backend="madlad")).get_capabilities()
    assert [t["id"] for t in caps["translators"]] == ["hymt3"]
    assert caps["default_translator"] == "hymt3"
    assert caps["translation_backend"] == "hymt3"


def test_no_translator_installed_means_no_translation(tmp_path):
    caps = ModelManager(_settings(tmp_path, translator_backend="argos")).get_capabilities()
    assert caps["translators"] == []
    assert caps["default_translator"] is None
    assert caps["translation_pairs"] == []


def test_job_options_store_the_chosen_or_default_translator(tmp_path):
    _install_hymt3(tmp_path)
    manager = ModelManager(_settings(tmp_path, translator_backend="fake"))

    chosen = validate_job_options(JobOptions(translate_to="en", translator="hymt3"), manager)
    assert chosen["translator"] == "hymt3"

    default = validate_job_options(JobOptions(translate_to="en"), manager)
    assert default["translator"] == "fake"

    untranslated = validate_job_options(JobOptions(translator="hymt3"), manager)
    assert untranslated["translator"] is None


def test_a_translator_that_is_not_installed_is_refused(tmp_path):
    manager = ModelManager(_settings(tmp_path, translator_backend="fake"))
    with pytest.raises(AppError) as exc:
        validate_job_options(JobOptions(translate_to="en", translator="hymt3"), manager)
    assert exc.value.code == "TRANSLATOR_UNAVAILABLE"
    assert exc.value.details["available"] == ["fake"]


def test_the_pair_is_checked_against_the_chosen_translator(tmp_path):
    _install_hymt3(tmp_path)
    manager = ModelManager(_settings(tmp_path, translator_backend="fake"))
    # Japanese is offered (by Hy-MT3) but the fake translator cannot do it
    with pytest.raises(AppError) as exc:
        validate_job_options(JobOptions(language="es", translate_to="ja", translator="fake"), manager)
    assert exc.value.code == "TRANSLATION_PAIR_UNSUPPORTED"
    assert exc.value.details["backend"] == "fake"

    ok = validate_job_options(JobOptions(language="es", translate_to="ja", translator="hymt3"), manager)
    assert ok["translator"] == "hymt3"


def test_reuse_keeps_translations_from_different_translators_apart(tmp_path):
    settings = _settings(tmp_path, translator_backend="argos")
    base = {"translate_to": "en", "language": "es"}
    argos = compute_layer_keys("a" * 64, {**base, "translator": "argos"}, settings)
    hymt3 = compute_layer_keys("a" * 64, {**base, "translator": "hymt3"}, settings)
    legacy = compute_layer_keys("a" * 64, base, settings)  # jobs from before the choice existed

    assert argos["asr"] == hymt3["asr"]  # the transcription itself is reused
    assert argos["translation"][0] != hymt3["translation"][0]
    assert legacy["translation"][0] == argos["translation"][0]
