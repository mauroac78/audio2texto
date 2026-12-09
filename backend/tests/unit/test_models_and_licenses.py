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
