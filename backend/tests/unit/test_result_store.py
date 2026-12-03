import json

from app.pipeline.result_store import read_result_json, write_result_json
from app.pipeline.types import JobResultPayload, Segment, WordTiming


def test_atomic_result_json_roundtrip_leaves_no_tmp_files(tmp_path):
    target = tmp_path / "jobs" / "job-1" / "result.json"
    payload = JobResultPayload(
        job_id="job-1",
        detected_language="es",
        language_probability=0.95,
        duration_seconds=3.2,
        full_text="Hola mundo",
        segments=[
            Segment(
                id=0,
                source_segment_id=0,
                start=0.0,
                end=3.2,
                text="Hola mundo",
                words=[
                    WordTiming(0.0, 1.5, "Hola", 0.99),
                    WordTiming(1.6, 3.2, "mundo", 0.98),
                ],
            )
        ],
    )
    write_result_json(target, payload)

    assert target.exists()
    assert not list(target.parent.glob("*.tmp"))
    raw = json.loads(target.read_text(encoding="utf-8"))
    assert raw["schema_version"] == 1
    assert len(raw["segments"][0]["words"]) == 2

    loaded = read_result_json(target)
    assert loaded.job_id == "job-1"
    assert loaded.full_text == "Hola mundo"
    assert loaded.segments[0].words[1].word == "mundo"
    assert loaded.options is None
    assert loaded.engine is None
    assert loaded.metrics is None


def test_result_json_persists_options_engine_metrics_and_strips_private_keys(tmp_path):
    target = tmp_path / "jobs" / "job-2" / "result.json"
    payload = JobResultPayload(
        job_id="job-2",
        detected_language="en",
        language_probability=0.99,
        duration_seconds=5.0,
        full_text="Hello world",
        segments=[],
        options={"model_size": "small", "language": None, "_reused_asr_from": "internal-id"},
        engine={"asr": "faster-whisper 1.2.1", "model": "small", "device": "cpu", "compute_type": "int8"},
        metrics={"stage_seconds": {"transcribing": 1.2}, "rtf": 0.24},
    )
    write_result_json(target, payload)
    raw = json.loads(target.read_text(encoding="utf-8"))
    assert raw["options"] == {"model_size": "small", "language": None}
    assert "_reused_asr_from" not in raw["options"]
    assert raw["engine"]["model"] == "small"
    assert raw["metrics"]["rtf"] == 0.24

    loaded = read_result_json(target)
    assert loaded.options == {"model_size": "small", "language": None}
    assert loaded.engine == payload.engine
    assert loaded.metrics == payload.metrics
