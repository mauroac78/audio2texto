import pytest

from app.cli import main as cli_main
from app.core.config import Settings
from app.core.errors import AppError
from app.models.manager import ModelManager, load_registry


def test_registry_has_classified_licenses_and_commercial_defaults():
    """CI license compliance check (§10.4)."""
    registry = load_registry()
    assert len(registry.models) >= 8
    for entry in registry.models.values():
        assert entry.id
        assert entry.category in {"asr", "diarization", "translation", "alignment"}
        assert entry.revision
        assert entry.license
        assert entry.commercial_use in {"true", "false", "conditional"}

    # Default backends must never be commercial_use == "false"
    for default_id in ("whisper-small", "whisper-tiny", "whisper-base", "argos-opus"):
        assert registry.models[default_id].commercial_use != "false"


def test_noncommercial_model_blocked_by_default(tmp_path):
    settings = Settings(
        data_dir=tmp_path,
        allow_noncommercial_models=False,
        translator_backend="nllb",
    )
    manager = ModelManager(settings)
    with pytest.raises(AppError) as exc_info:
        manager.validate_startup()
    assert exc_info.value.code == "NONCOMMERCIAL_MODEL_BLOCKED"


def test_noncommercial_model_allowed_only_with_explicit_opt_in(tmp_path):
    settings = Settings(
        data_dir=tmp_path,
        allow_noncommercial_models=True,
        translator_backend="nllb",
    )
    manager = ModelManager(settings)
    manager.validate_startup()
    licenses = manager.get_license_summary()
    nllb_rows = [row for row in licenses if row["id"] == "nllb-200"]
    assert len(nllb_rows) == 1
    assert nllb_rows[0]["commercial_use"] == "false"


def test_allowed_models_restriction_and_cli_licenses_report(tmp_path, capsys, monkeypatch):
    settings = Settings(data_dir=tmp_path, allowed_models="tiny,base,small")
    manager = ModelManager(settings)
    assert manager.ensure_whisper_model_allowed("small").id == "whisper-small"

    with pytest.raises(AppError) as exc_info:
        manager.ensure_whisper_model_allowed("large-v3")
    assert exc_info.value.code == "MODEL_NOT_ALLOWED"
    assert exc_info.value.status_code == 400

    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    from app.core.config import get_settings

    get_settings.cache_clear()
    rc = cli_main(["licenses", "report"])
    assert rc == 0
    report = capsys.readouterr().out
    assert "whisper-small" in report
    assert "MIT" in report
    get_settings.cache_clear()


def test_offline_job_with_uncached_whisper_model_is_rejected_upfront(tmp_path):
    """A model that is allowed but not downloaded must fail at submit time, not deep in the worker."""
    from app.api.schemas import JobOptions
    from app.services.jobs import validate_job_options

    settings = Settings(data_dir=tmp_path, models_dir=tmp_path / "models", asr_backend="faster-whisper", hf_hub_offline=True)
    manager = ModelManager(settings)
    cached_dir = manager.cache_path_for(manager.registry.by_alias("asr", "small"))
    # Never touch the real model cache, whatever .env says
    assert tmp_path in cached_dir.parents
    cached_dir.mkdir(parents=True, exist_ok=True)
    with (cached_dir / "model.bin").open("wb") as fh:
        fh.truncate(20 * 1024 * 1024)  # sparse file with a plausible weights size

    validate_job_options(JobOptions(model_size="small"), manager)  # cached: accepted

    with pytest.raises(AppError) as exc_info:
        validate_job_options(JobOptions(model_size="base"), manager)
    assert exc_info.value.code == "MODEL_NOT_INSTALLED"
    assert exc_info.value.status_code == 400
    assert "base" in exc_info.value.message


def test_uncached_model_is_accepted_when_downloads_are_enabled(tmp_path):
    from app.api.schemas import JobOptions
    from app.services.jobs import validate_job_options

    settings = Settings(data_dir=tmp_path, models_dir=tmp_path / "models", asr_backend="faster-whisper", hf_hub_offline=False)
    validate_job_options(JobOptions(model_size="base"), ModelManager(settings))


def test_whisper_model_with_truncated_weights_is_not_considered_cached(tmp_path):
    """A damaged/partial model.bin must show as not downloaded, so jobs are rejected upfront."""
    settings = Settings(data_dir=tmp_path, models_dir=tmp_path / "models")
    manager = ModelManager(settings)
    entry = manager.registry.by_alias("asr", "small")
    model_dir = manager.cache_path_for(entry)
    assert tmp_path in model_dir.parents
    model_dir.mkdir(parents=True)
    (model_dir / "config.json").write_text("{}")

    assert manager.is_cached(entry) is False  # no weights at all

    weights = model_dir / "model.bin"
    weights.write_bytes(b"x")
    assert manager.is_cached(entry) is False  # truncated weights
    assert "small" not in manager.get_capabilities()["asr_models_cached"]

    with weights.open("r+b") as fh:
        fh.truncate(20 * 1024 * 1024)  # sparse 20 MB file, plausible weights size
    assert manager.is_cached(entry) is True


def test_diarization_models_coexist_with_commercial_community1_and_per_model_capabilities(tmp_path):
    from app.api.schemas import JobOptions
    from app.services.jobs import validate_job_options

    models_dir = tmp_path / "models"
    settings = Settings(
        data_dir=tmp_path,
        models_dir=models_dir,
        diarization_backend="pyannote",
        hf_hub_offline=True,
    )
    manager = ModelManager(settings)
    comm = manager.registry.by_alias("diarization", "pyannote-community-1")
    v31 = manager.registry.by_alias("diarization", "pyannote-3.1")
    assert comm is not None and v31 is not None
    assert comm.commercial_use == "true"

    # Cache whisper-small so ASR validation succeeds while testing diarization model checks
    (models_dir / "asr" / "whisper-small").mkdir(parents=True, exist_ok=True)
    with (models_dir / "asr" / "whisper-small" / "model.bin").open("wb") as fh:
        fh.truncate(20 * 1024 * 1024)

    # Cache ONLY pyannote-3.1 -> default falls back to cached 3.1, community-1 rejected offline
    d31 = manager.cache_path_for(v31)
    d31.mkdir(parents=True, exist_ok=True)
    (d31 / "config.yaml").write_text("pipeline: {}", encoding="utf-8")

    caps = manager.get_capabilities()
    assert "pyannote-community-1" in caps["diarization_models_available"]
    assert "pyannote-3.1" in caps["diarization_models_available"]
    assert caps["diarization_models_cached"] == ["pyannote-3.1"]
    assert caps["default_diarization_model"] == "pyannote-3.1"

    with pytest.raises(AppError) as exc_info:
        validate_job_options(
            JobOptions(model_size="small", enable_diarization=True, diarization_model="pyannote-community-1"),
            manager,
        )
    assert exc_info.value.code == "DIARIZATION_UNAVAILABLE"

    # Cache pyannote-community-1 alongside 3.1 -> both cached and community-1 becomes default
    d_comm = manager.cache_path_for(comm)
    d_comm.mkdir(parents=True, exist_ok=True)
    (d_comm / "config.yaml").write_text("pipeline: {}", encoding="utf-8")

    caps2 = manager.get_capabilities()
    assert set(caps2["diarization_models_cached"]) == {"pyannote-3.1", "pyannote-community-1"}
    assert caps2["default_diarization_model"] == "pyannote-community-1"

    opts_31 = validate_job_options(
        JobOptions(model_size="small", enable_diarization=True, diarization_model="pyannote-3.1"),
        manager,
    )
    assert opts_31["diarization_model"] == "pyannote-3.1"
    opts_comm = validate_job_options(
        JobOptions(model_size="small", enable_diarization=True, diarization_model="pyannote-community-1"),
        manager,
    )
    assert opts_comm["diarization_model"] == "pyannote-community-1"


def test_license_summary_carries_attribution_and_links(tmp_path):
    """The About dialog must show what each license requires: credit, source and license text."""
    settings = Settings(data_dir=tmp_path, models_dir=tmp_path / "models", diarization_backend="fake")
    manager = ModelManager(settings)
    for alias, category in (("small", "asr"), ("pyannote-community-1", "diarization")):
        entry = manager.registry.by_alias(category, alias)
        model_dir = manager.cache_path_for(entry)
        assert tmp_path in model_dir.parents
        model_dir.mkdir(parents=True)
        with (model_dir / ("model.bin" if category == "asr" else "config.yaml")).open("wb") as fh:
            fh.truncate(20 * 1024 * 1024)

    summary = {item["id"]: item for item in manager.get_license_summary()}

    community = summary["pyannote-speaker-diarization-community-1"]
    assert community["attribution"].startswith("pyannoteAI")
    assert community["source_url"] == "https://huggingface.co/pyannote/speaker-diarization-community-1"
    assert community["license_url"] == "https://creativecommons.org/licenses/by/4.0/"

    whisper = summary["whisper-small"]
    assert whisper["alias"] == "small"
    assert whisper["license_url"] == "https://opensource.org/license/mit"


def test_license_url_mapping_covers_registry_licenses():
    from app.models.manager import license_url_for

    assert license_url_for("MIT (gated HuggingFace terms)") == "https://opensource.org/license/mit"
    assert license_url_for("Apache-2.0") == "https://www.apache.org/licenses/LICENSE-2.0"
    assert license_url_for("CC-BY-NC-4.0") == "https://creativecommons.org/licenses/by-nc/4.0/"
    assert license_url_for("MIT / CC-BY 4.0 (OPUS-MT packages)") == "https://creativecommons.org/licenses/by/4.0/"
    assert license_url_for("Gemma Terms of Use") == "https://ai.google.dev/gemma/terms"
    assert license_url_for("Something else") is None


def test_registry_source_url_overrides_huggingface_link():
    registry = load_registry()
    assert registry.by_alias("translation", "argos").homepage == "https://github.com/argosopentech/argos-translate"
    assert registry.by_alias("asr", "small").homepage == "https://huggingface.co/Systran/faster-whisper-small"
