"""Waking the GPU on Modal whenever a job may be ready (parte 2, paso 3)."""

from __future__ import annotations

import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db.models import Job
from app.main import create_app
from app.services.dispatcher import (
    JobDispatcher,
    ModalJobDispatcher,
    create_job_dispatcher,
    may_make_a_job_ready,
    start_gpus,
)
from app.worker.supervisor import WorkerSupervisor

API_KEY = "a2t_dispatch_key_1234567890123456789012345"


class CountingDispatcher(JobDispatcher):
    def __init__(self) -> None:
        self.calls = 0

    def notify(self) -> None:
        self.calls += 1


@pytest.mark.parametrize(
    "method,path,status,expected",
    [
        ("POST", "/api/v1/jobs", 202, True),
        ("POST", "/api/v1/jobs/from-existing", 200, True),
        ("POST", "/api/v1/jobs/abc/retry", 202, True),
        ("POST", "/api/v1/jobs/abc/translate", 202, True),
        ("POST", "/api/v1/jobs/abc/translate", 409, False),
        ("POST", "/api/v1/jobs/abc/resume", 200, True),
        ("POST", "/api/v1/jobs/abc/cancel", 200, True),
        ("POST", "/api/v1/uploads/abc/complete", 202, True),
        ("POST", "/api/v1/admin/queue/resume", 200, True),
        ("POST", "/api/v1/jobs", 409, False),
        # Completed at once with the result of an equal file: there is nothing to process
        ("POST", "/api/v1/jobs", 201, False),
        ("POST", "/api/v1/jobs/from-existing", 201, False),
        ("POST", "/api/v1/uploads/abc/complete", 201, False),
        ("POST", "/api/v1/jobs/abc/pause", 200, False),
        ("POST", "/api/v1/admin/queue/pause", 200, False),
        ("POST", "/api/v1/uploads", 201, False),
        ("PATCH", "/api/v1/uploads/abc", 200, False),
        ("PATCH", "/api/v1/jobs/abc/favorite", 200, False),
        ("GET", "/api/v1/jobs", 200, False),
        ("POST", "/api/v1/jobs/abc/speakers/merge", 200, False),
    ],
)
def test_which_requests_may_make_a_job_ready(method, path, status, expected):
    assert may_make_a_job_ready(method, path, status) is expected


def _wav(tmp_path: Path) -> bytes:
    wav = tmp_path / "s.wav"
    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
         "-i", "sine=frequency=440:duration=1", str(wav)],
        check=True, capture_output=True,
    )
    return wav.read_bytes()


def test_the_app_notifies_after_a_new_job_and_a_resume_but_not_after_a_pause(tmp_path):
    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key=API_KEY,
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny",
    )
    app = create_app(settings)
    headers = {"X-API-Key": API_KEY}
    with TestClient(app) as client:
        assert type(app.state.dispatcher) is JobDispatcher  # locally the worker polls
        counting = CountingDispatcher()
        app.state.dispatcher = counting

        job = client.post(
            "/api/v1/jobs", headers=headers, files={"file": ("a.wav", _wav(tmp_path), "audio/wav")}
        ).json()
        assert counting.calls == 1

        assert client.post(f"/api/v1/jobs/{job['id']}/pause", headers=headers).status_code == 200
        assert counting.calls == 1
        assert client.post(f"/api/v1/jobs/{job['id']}/resume", headers=headers).status_code == 200
        assert counting.calls == 2

        # A refused request wakes nothing
        assert client.post("/api/v1/jobs/nope/retry", headers=headers).status_code == 404
        assert counting.calls == 2


def test_a_file_already_processed_does_not_wake_the_gpu(tmp_path):
    settings = Settings(
        data_dir=tmp_path / "data", bootstrap_api_key=API_KEY, embedded_worker=False,
        asr_backend="fake", default_whisper_model="tiny", allowed_models="tiny",
    )
    app = create_app(settings)
    with TestClient(app, headers={"X-API-Key": API_KEY}) as client:
        app.state.dispatcher = counting = CountingDispatcher()
        files = {"file": ("a.wav", _wav(tmp_path), "audio/wav")}
        assert client.post("/api/v1/jobs", files=files).status_code == 202
        assert WorkerSupervisor(settings=settings, engine=app.state.engine).run_until_empty() == 1
        again = client.post("/api/v1/jobs", files=files)
        assert (again.status_code, again.json()["status"]) == (201, "completed")
        assert counting.calls == 1


class FakeFunction:
    def __init__(self, backlog: int = 0, fail: bool = False) -> None:
        self.backlog = backlog
        self.fail = fail
        self.spawned = 0
        self.done = threading.Event()

    def get_current_stats(self):
        if self.fail:
            self.done.set()
            raise RuntimeError("Modal is unreachable")
        if self.backlog > 0:
            self.done.set()
        return SimpleNamespace(backlog=self.backlog, num_total_runners=1)

    def spawn(self):
        self.spawned += 1
        self.done.set()


def _dispatch(fn: FakeFunction, ready: int = 1, max_gpus: int = 1) -> None:
    dispatcher = ModalJobDispatcher("audio2text", "process_queue", lambda: ready, max_gpus)
    dispatcher._function = fn
    dispatcher.notify()
    assert fn.done.wait(5)
    time.sleep(0.05)


def test_modal_dispatcher_starts_the_gpu_unless_a_call_is_already_waiting():
    idle = FakeFunction(backlog=0)
    _dispatch(idle)
    assert idle.spawned == 1

    waiting = FakeFunction(backlog=1)
    _dispatch(waiting)
    assert waiting.spawned == 0


@pytest.mark.parametrize(
    "ready,backlog,expected",
    [
        (1, 0, 1),  # one job, or a second one while the first is being processed
        (2, 0, 2),  # two at once
        (2, 1, 1),  # the second arrived before the GPU of the first had started
        (2, 2, 0),
        (5, 0, 2),  # never more than the limit
        (5, 2, 0),
        (0, 0, 0),  # somebody already took it, or the processing is paused
    ],
)
def test_one_gpu_for_each_job_that_is_ready_up_to_the_limit(ready, backlog, expected):
    fn = FakeFunction(backlog=backlog)
    assert start_gpus(fn, ready, max_gpus=2) == expected
    assert fn.spawned == expected


def test_jobs_that_cannot_start_do_not_count_as_ready(tmp_path):
    settings = Settings(
        data_dir=tmp_path / "data", bootstrap_api_key=API_KEY, embedded_worker=False,
        asr_backend="fake", default_whisper_model="tiny", allowed_models="tiny",
    )
    app = create_app(settings)
    with TestClient(app, headers={"X-API-Key": API_KEY}) as client:
        queue = app.state.job_queue
        wav = _wav(tmp_path)
        ids = [
            client.post("/api/v1/jobs", files={"file": (f"{n}.wav", wav + bytes(n + 1), "audio/wav")}).json()["id"]
            for n in range(3)
        ]
        assert queue.ready_length() == 3
        client.post(f"/api/v1/jobs/{ids[0]}/pause")
        with app.state.session_factory() as s:  # the same file as another one: it waits for its result
            s.get(Job, ids[1]).depends_on_job_id = ids[2]
            s.commit()
        assert queue.ready_length() == 1
        client.post("/api/v1/admin/queue/pause")
        assert queue.ready_length() == 0


def test_two_gpus_share_the_queue_without_repeating_a_job(tmp_path):
    settings = Settings(
        data_dir=tmp_path / "data", bootstrap_api_key=API_KEY, embedded_worker=False,
        asr_backend="fake", default_whisper_model="tiny", allowed_models="tiny",
    )
    app = create_app(settings)
    with TestClient(app, headers={"X-API-Key": API_KEY}) as client:
        wav = _wav(tmp_path)
        for n in range(2):
            client.post("/api/v1/jobs", files={"file": (f"{n}.wav", wav + bytes(n + 1), "audio/wav")})
        gpus = [WorkerSupervisor(settings=settings, engine=app.state.engine) for _ in range(2)]
        with ThreadPoolExecutor(2) as pool:
            done = list(pool.map(lambda gpu: gpu.run_until_empty(), gpus))
        assert done == [1, 1]
        jobs = client.get("/api/v1/jobs").json()["items"]
        assert [j["status"] for j in jobs] == ["completed", "completed"]


def test_modal_dispatcher_never_fails_the_request():
    broken = FakeFunction(fail=True)
    _dispatch(broken)  # the error is logged; the periodic check starts the GPU later
    assert broken.spawned == 0


def test_dispatcher_by_setting():
    assert type(create_job_dispatcher("none", "a", "b", lambda: 0)) is JobDispatcher
    assert isinstance(create_job_dispatcher("modal", "a", "b", lambda: 0), ModalJobDispatcher)
