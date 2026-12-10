from app.core.config import Settings
from app.services.dedup import compute_layer_keys


def test_cache_keys_are_deterministic_and_sensitive_to_every_component(tmp_path):
    settings = Settings(
        data_dir=tmp_path,
        default_whisper_model="small",
        reuse_across_engine_versions=True,
        reuse_strict_compute=False,
    )
    sha = "a" * 64
    base_opts = {
        "audio_track": 0,
        "model_size": "small",
        "language": None,
        "initial_prompt": None,
        "hotwords": None,
        "enable_diarization": False,
        "num_speakers": None,
        "min_speakers": None,
        "max_speakers": None,
        "translate_to": None,
    }

    keys_a = compute_layer_keys(sha, base_opts, settings)
    keys_b = compute_layer_keys(sha, dict(base_opts), settings)
    assert keys_a["asr"][0] == keys_b["asr"][0]
    assert set(keys_a.keys()) == {"asr"}

    # Changing sha, model_size, language, audio_track, initial_prompt, or hotwords changes asr key
    for field, val in (
        ("model_size", "tiny"),
        ("language", "en"),
        ("audio_track", 1),
        ("initial_prompt", "domain"),
        ("hotwords", "Audio2text"),
    ):
        mod = dict(base_opts)
        mod[field] = val
        assert compute_layer_keys(sha, mod, settings)["asr"][0] != keys_a["asr"][0]

    assert compute_layer_keys("b" * 64, base_opts, settings)["asr"][0] != keys_a["asr"][0]

    # Diarization adds diarization key and shifts translation parent key
    diar_opts = {**base_opts, "enable_diarization": True, "num_speakers": 2, "translate_to": "es"}
    no_diar_tr = {**base_opts, "enable_diarization": False, "translate_to": "es"}
    k_diar = compute_layer_keys(sha, diar_opts, settings)
    k_nodi = compute_layer_keys(sha, no_diar_tr, settings)
    assert "diarization" in k_diar
    assert k_diar["translation"][0] != k_nodi["translation"][0]

    # Different diarization_model yields distinct diarization cache key
    k_31 = compute_layer_keys(sha, {**diar_opts, "diarization_model": "pyannote-3.1"}, settings)
    k_comm = compute_layer_keys(sha, {**diar_opts, "diarization_model": "pyannote-community-1"}, settings)
    assert k_31["diarization"][0] != k_comm["diarization"][0]

    # Strict compute flag includes device and compute_type
    strict_settings = Settings(
        data_dir=tmp_path,
        device="cuda",
        compute_type="float16",
        reuse_strict_compute=True,
    )
    assert compute_layer_keys(sha, base_opts, strict_settings)["asr"][0] != keys_a["asr"][0]
