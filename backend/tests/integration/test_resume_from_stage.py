"""A job stopped halfway goes on from the last stage it finished."""

from __future__ import annotations

import json
import queue
import threading
import time
from datetime import timedelta
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db.models import Job, utcnow
from app.main import create_app
from app.pipeline.result_store import read_result_json, write_result_json
from app.worker import child
from app.worker.supervisor import WorkerSupervisor
from tests.integration.test_diarization_and_translation import _make_wav_bytes


class _Killed(BaseException):
    """The process is terminated: nothing in the pipeline can catch it."""


class _SameProcess:
    """Runs the child here, so a test can see which engines it uses and stop it at a given stage."""

    class Queue(queue.Queue):
        def close(self):
            pass

    class Process:
        def __init__(self, target, args, daemon):
            self._run = lambda: target(*args)

        def start(self):
            try:
                self._run()
            except _Killed:
                pass

        def is_alive(self):
            return False

        def join(self, timeout=None):
            pass

        terminate = kill = join


@pytest.fixture()
def world(tmp_path, monkeypatch):
    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_resume_key_123456789012345678901234567",
        embedded_worker=False,
        asr_backend="fake",
        diarization_backend="fake",
        translator_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny",
    )
    monkeypatch.setattr("app.worker.supervisor.multiprocessing.get_context", lambda _m: _SameProcess)
    w = SimpleNamespace(ran=[], stop_at=None, action="pause")

    def spy(name, real):
        def wrapper(*args, **kwargs):
            w.ran.append(name)
            if w.stop_at == name:
                w.stop_at = None
                if w.action:
                    assert w.client.post(f"/api/v1/jobs/{w.job_id}/{w.action}").status_code in (200, 202)
                raise _Killed
            return real(*args, **kwargs)

        return wrapper

    monkeypatch.setattr(child, "FakeTranscriptionEngine", spy("transcribe", child.FakeTranscriptionEngine))
    monkeypatch.setattr(child, "_create_diarization_engine", spy("speakers", child._create_diarization_engine))
    monkeypatch.setattr(child, "translate_segments", spy("translate", child.translate_segments))
    monkeypatch.setattr(child.PlaybackAudio, "finish", spy("playback", child.PlaybackAudio.finish))

    app = create_app(settings)
    with TestClient(app, headers={"X-API-Key": settings.bootstrap_api_key}) as client:
        w.client, w.storage, w.Session = client, app.state.storage, app.state.session_factory
        w.sup = WorkerSupervisor(settings=settings, engine=app.state.engine)
        w.wav = _make_wav_bytes(tmp_path, duration=3)
        yield w


OPTIONS = {"model_size": "tiny", "language": "es", "enable_diarization": True, "num_speakers": 2, "translate_to": "en"}


def upload(world, **options) -> str:
    r = world.client.post(
        "/api/v1/jobs",
        files={"file": ("a.wav", world.wav, "audio/wav")},
        data={"options": json.dumps({**OPTIONS, "reuse": "force", **options})},
    )
    world.job_id = r.json()["id"]
    return world.job_id


def run(world) -> list[str]:
    world.ran.clear()
    assert world.sup.process_one() is True
    return list(world.ran)


def result(world, job_id) -> dict:
    return world.client.get(f"/api/v1/jobs/{job_id}/result").json()


def content(res: dict) -> tuple:
    return res["segments"], res["speakers"], res["full_text"], res["translated_full_text"], res["translated_to"], res["warnings"]


def test_paused_while_translating_only_the_translation_is_done_again(world):
    whole = upload(world)
    assert run(world) == ["transcribe", "speakers", "translate", "playback"]

    job_id = upload(world)
    world.stop_at = "translate"
    run(world)
    assert world.client.get(f"/api/v1/jobs/{job_id}").json()["is_paused"] is True
    world.client.post(f"/api/v1/jobs/{job_id}/resume")
    assert run(world) == ["translate", "playback"]

    job = world.client.get(f"/api/v1/jobs/{job_id}").json()
    assert (job["status"], job["has_playback"], job["speaker_count"]) == ("completed", True, 2)
    assert content(result(world, job_id)) == content(result(world, whole))
    stages = job["metrics"]["stage_seconds"]
    assert {"transcribing", "diarizing", "translating"} <= set(stages)


def test_paused_while_identifying_speakers_keeps_the_text(world):
    whole = upload(world)
    run(world)
    job_id = upload(world)
    world.stop_at = "speakers"
    run(world)
    world.client.post(f"/api/v1/jobs/{job_id}/resume")
    assert run(world) == ["speakers", "translate", "playback"]
    assert content(result(world, job_id)) == content(result(world, whole))


def test_paused_while_transcribing_starts_over(world):
    job_id = upload(world)
    world.stop_at = "transcribe"
    run(world)
    world.client.post(f"/api/v1/jobs/{job_id}/resume")
    assert run(world) == ["transcribe", "speakers", "translate", "playback"]


def test_paused_twice(world):
    job_id = upload(world)
    for stage, expected in (("speakers", ["transcribe", "speakers"]), ("translate", ["speakers", "translate"])):
        world.stop_at = stage
        assert run(world) == expected
        world.client.post(f"/api/v1/jobs/{job_id}/resume")
    assert run(world) == ["translate", "playback"]


def test_stopped_at_the_very_end_keeps_the_translation(world):
    job_id = upload(world)
    world.stop_at = "playback"
    run(world)
    world.client.post(f"/api/v1/jobs/{job_id}/resume")
    assert run(world) == ["playback"]
    res = result(world, job_id)
    assert res["translated_to"] == "en" and all(s["translated_text"] for s in res["segments"])


def test_a_stage_that_runs_again_does_not_repeat_its_warnings(world):
    job_id = upload(world, translate_to="es")  # same language: skipped with a warning
    world.stop_at = "playback"
    run(world)
    world.client.post(f"/api/v1/jobs/{job_id}/resume")
    run(world)
    codes = [w["code"] for w in result(world, job_id)["warnings"]]
    assert codes.count("TRANSLATION_SKIPPED_SAME_LANGUAGE") == 1


def test_retrying_after_the_process_died_goes_on_too(world):
    job_id = upload(world)
    world.stop_at, world.action = "translate", None
    run(world)
    assert world.client.get(f"/api/v1/jobs/{job_id}").json()["status"] == "failed"
    assert world.client.post(f"/api/v1/jobs/{job_id}/retry").status_code in (200, 202)
    assert run(world) == ["translate", "playback"]


@pytest.mark.parametrize("damage", ["broken", "other-options", "other-job", "no-metrics"])
def test_a_saved_result_that_does_not_fit_is_ignored(world, damage):
    job_id = upload(world)
    world.stop_at = "translate"
    run(world)
    path = world.storage.job_result_path(job_id)
    if damage == "broken":
        path.write_text('{"job_id": ', encoding="utf-8")
    else:
        saved = read_result_json(path)
        if damage == "other-options":
            saved.options = {**saved.options, "language": "pt"}
        elif damage == "other-job":
            saved.job_id = "x"
        else:
            saved.metrics = None
        write_result_json(path, saved)
    world.client.post(f"/api/v1/jobs/{job_id}/resume")
    assert run(world) == ["transcribe", "speakers", "translate", "playback"]


def test_a_job_that_reuses_a_transcription_also_goes_on(world):
    """Same file with other options: the text comes from the first job, the speakers are new."""
    first = upload(world, enable_diarization=False, num_speakers=None, translate_to=None)
    run(world)
    job_id = upload(world, reuse="auto")
    world.stop_at = "translate"
    assert run(world) == ["speakers", "translate"]
    world.client.post(f"/api/v1/jobs/{job_id}/resume")
    assert run(world) == ["translate"]  # the playback is copied from the first job
    res = result(world, job_id)
    assert res["reused_from"] == {"asr": first}
    assert len(res["speakers"]) == 2 and res["translated_to"] == "en"
    with world.Session() as s:
        assert s.get(Job, job_id).playback_relpath


def test_opening_an_unfinished_job_on_modal_does_not_keep_the_unfinished_copy(world, monkeypatch):
    asked = []
    monkeypatch.setattr(world.storage, "ensure_job_local", lambda job_id, **_: asked.append(job_id))
    job_id = upload(world)
    world.stop_at = "translate"
    run(world)
    for what in ("peaks", "frames", "frames/0"):
        world.client.get(f"/api/v1/jobs/{job_id}/{what}")
    assert asked == []
    world.client.post(f"/api/v1/jobs/{job_id}/resume")
    run(world)
    world.client.get(f"/api/v1/jobs/{job_id}/frames")
    assert asked == [job_id]


def _cut_off(world, job_id: str, lease_seconds: float) -> None:
    """The GPU disappeared while translating: the job still looks taken by it."""
    world.stop_at, world.action = "translate", None
    run(world)
    with world.Session() as s:
        job = s.get(Job, job_id)
        job.status, job.worker_id, job.attempts = "running", "gone", 1
        job.completed_at = job.error_code = job.error_message = None
        job.lease_expires_at = utcnow() + timedelta(seconds=lease_seconds)
        s.commit()


def test_the_next_gpu_waits_for_the_job_of_one_that_was_cut_off(world):
    job_id = upload(world)
    _cut_off(world, job_id, lease_seconds=1.5)
    world.ran.clear()
    assert world.sup.run_until_empty() == 1
    assert world.ran == ["translate", "playback"]
    job = world.client.get(f"/api/v1/jobs/{job_id}").json()
    assert job["status"] == "completed"
    assert [w["code"] for w in job["warnings"]] == ["RETRIED_AFTER_INTERRUPTION"]


def test_the_gpu_does_not_wait_forever_for_a_job_that_is_alive(world):
    job_id = upload(world)
    _cut_off(world, job_id, lease_seconds=3600)
    world.sup.settings = world.sup.settings.model_copy(update={"lease_duration_seconds": -9})
    started = time.monotonic()
    assert world.sup.run_until_empty() == 0
    assert time.monotonic() - started < 5


def test_a_second_gpu_does_not_wait_for_a_job_the_other_one_is_processing(world):
    job_id = upload(world)
    _cut_off(world, job_id, lease_seconds=60)
    world.sup.settings = world.sup.settings.model_copy(update={"heartbeat_interval_seconds": 1})
    alive = threading.Event()

    def other_gpu() -> None:
        while not alive.wait(0.3):
            world.sup.queue.renew_lease(job_id, "gone")

    other = threading.Thread(target=other_gpu)
    other.start()
    try:
        started = time.monotonic()
        assert world.sup.run_until_empty() == 0
        assert time.monotonic() - started < 10
    finally:
        alive.set()
        other.join()


def test_the_gpu_ends_at_once_when_nothing_is_being_processed(world):
    assert world.sup.queue.active_leases() == {}
    started = time.monotonic()
    assert world.sup.run_until_empty() == 0
    assert time.monotonic() - started < 2
