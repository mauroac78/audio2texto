from __future__ import annotations

import io
import time
import uuid
import wave
from datetime import timedelta
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db.models import Job, utcnow
from app.main import create_app
from app.services.app_settings import set_queue_paused
from app.worker.supervisor import WorkerSupervisor


@pytest.fixture
def world(tmp_path):
    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_pause_key_1234567890123456789012345",
        embedded_worker=False,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny",
        rate_limit_enabled=False,
    )
    app = create_app(settings)
    with TestClient(app) as client:
        client.headers["X-API-Key"] = settings.bootstrap_api_key
        w = SimpleNamespace(client=client, queue=app.state.job_queue, Session=app.state.session_factory)
        w.sup = WorkerSupervisor(settings=settings, engine=app.state.engine, worker_id="w1")
        w.storage = app.state.storage
        yield w


def _add(world, minutes_ago: int = 0, **fields) -> str:
    job_id = str(uuid.uuid4())
    values = dict(
        id=job_id,
        status="queued",
        original_filename="a.wav",
        file_size_bytes=10,
        upload_source="direct",
        options={},
        reuse_mode="auto",
        created_at=utcnow() - timedelta(minutes=minutes_ago),
    )
    with world.Session() as s:
        s.add(Job(**{**values, **fields}))
        s.commit()
    return job_id


def _get(world, job_id: str) -> Job:
    with world.Session() as s:
        return s.get(Job, job_id)


def _set(world, job_id: str, **fields) -> None:
    with world.Session() as s:
        job = s.get(Job, job_id)
        for k, v in fields.items():
            setattr(job, k, v)
        s.commit()


def _post(world, job_id: str, action: str):
    return world.client.post(f"/api/v1/jobs/{job_id}/{action}")


def _upload(world) -> str:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(b"\x00\x10" * 16000)
    files = {"file": ("a.wav", buf.getvalue(), "audio/wav")}
    return world.client.post("/api/v1/jobs", files=files).json()["id"]


def test_a_paused_queued_job_is_skipped_and_keeps_its_place(world):
    first, second, third = _add(world, 30), _add(world, 20), _add(world, 10)
    r = _post(world, first, "pause")
    assert r.status_code == 200
    assert (r.json()["status"], r.json()["is_paused"]) == ("queued", True)
    assert world.client.get(f"/api/v1/jobs/{first}").json()["queue_position"] is None
    assert world.client.get(f"/api/v1/jobs/{second}").json()["queue_position"] == 1
    assert world.queue.queue_length() == 2

    assert world.queue.claim_next("w1").job_id == second
    assert _post(world, first, "resume").json()["is_paused"] is False
    assert world.queue.claim_next("w1").job_id == first  # before the third, uploaded later
    assert world.queue.claim_next("w1").job_id == third


def test_a_paused_queue_hands_out_nothing_until_it_is_resumed(world):
    job_id = _add(world)
    with world.Session() as s:
        set_queue_paused(s, True)
    assert world.queue.claim_next("w1") is None
    with world.Session() as s:
        set_queue_paused(s, False)
    assert world.queue.claim_next("w1").job_id == job_id


@pytest.mark.parametrize("status", ["completed", "failed", "cancelled", "cancelling"])
def test_jobs_that_are_not_waiting_or_running_cannot_be_paused(world, status):
    job_id = _add(world, status=status)
    for action in ("pause", "resume"):
        r = _post(world, job_id, action)
        assert (r.status_code, r.json()["error"]["code"]) == (409, "JOB_NOT_PAUSABLE")
    assert _get(world, job_id).is_paused is False


def test_pausing_a_running_job_stops_it_and_resuming_runs_it_from_the_start(world, monkeypatch):
    job_id = _upload(world)
    claim = world.sup.queue.claim_next

    def claim_then_pause(worker_id):
        claimed = claim(worker_id)
        assert _post(world, job_id, "pause").json()["status"] == "running"
        return claimed

    monkeypatch.setattr(world.sup.queue, "claim_next", claim_then_pause)
    assert world.sup.process_one() is True
    monkeypatch.undo()

    job = _get(world, job_id)
    assert (job.status, job.is_paused, job.attempts, job.progress_pct) == ("queued", True, 0, 0)
    assert (job.stage, job.worker_id, job.lease_expires_at, job.started_at) == (None, None, None, None)
    assert world.storage.from_relpath(job.input_relpath).exists()
    assert world.sup.process_one() is False

    _post(world, job_id, "resume")
    assert world.sup.process_one() is True
    assert _get(world, job_id).status == "completed"


def test_a_job_that_finishes_while_it_is_being_paused_is_completed(world, monkeypatch):
    job_id = _upload(world)
    result = world.storage.job_result_path(job_id)
    stop_requested = world.sup.queue.stop_requested

    def pause_once_the_result_is_out(jid):
        if result.exists():
            time.sleep(1.5)  # the child reports the end while the worker is looking at the request
            _post(world, jid, "pause")
        return stop_requested(jid)

    monkeypatch.setattr(world.sup.queue, "stop_requested", pause_once_the_result_is_out)
    assert world.sup.process_one() is True
    job = _get(world, job_id)
    assert (job.status, job.is_paused) == ("completed", False)


def test_cancelling_wins_over_pausing(world):
    queued = _add(world, is_paused=True)
    assert _post(world, queued, "cancel").json()["status"] == "cancelled"
    assert _get(world, queued).is_paused is False

    running = _add(world, status="running", worker_id="w1", attempts=1, is_paused=True)
    assert _post(world, running, "cancel").json()["status"] == "cancelling"
    assert world.queue.stop_requested(running) == "cancel"
    # The worker was already stopping it because of the pause
    world.queue.requeue_paused(running, "w1")
    assert _get(world, running).status == "cancelled"


def test_cancelling_a_job_the_worker_just_put_back_does_not_leave_it_stuck(world):
    """The request read it as running; by the time it writes, the worker has re-queued it."""
    from app.services.jobs import cancel_job

    job_id = _add(world, status="running", worker_id="w1", attempts=1, is_paused=True)
    with world.Session() as s:
        stale = s.get(Job, job_id)
        world.queue.requeue_paused(job_id, "w1")
        assert cancel_job(s, stale, world.storage).status == "cancelled"
    assert _get(world, job_id).status == "cancelled"


def test_resuming_before_the_worker_notices_lets_the_job_go_on(world):
    job_id = _add(world, status="running", worker_id="w1")
    _post(world, job_id, "pause")
    assert world.queue.stop_requested(job_id) == "pause"
    _post(world, job_id, "resume")
    assert world.queue.stop_requested(job_id) is None


def test_a_worker_that_dies_while_pausing_leaves_the_job_paused_not_failed(world):
    job_id = _upload(world)
    _set(
        world, job_id, status="running", worker_id="w1", attempts=2, is_paused=True,
        lease_expires_at=utcnow() - timedelta(minutes=5),
    )
    assert world.queue.reap_expired_leases(world.storage) == 1
    job = _get(world, job_id)
    assert (job.status, job.is_paused, job.attempts, job.warnings) == ("queued", True, 1, [])


@pytest.mark.parametrize("ending", ["cancel_queued", "cancel_running", "failed", "worker_lost"])
def test_a_job_waiting_for_a_duplicate_runs_when_that_one_ends_badly(world, ending):
    first = _add(world, 5)
    waiting = _add(world, 4, depends_on_job_id=first)
    if ending != "cancel_queued":
        assert world.queue.claim_next("w1").job_id == first
        assert world.queue.claim_next("w2") is None  # still waiting

    if ending == "failed":
        world.queue.fail_job(first, "INTERNAL_ERROR", "boom")
    elif ending == "worker_lost":
        _set(world, first, attempts=9, lease_expires_at=utcnow() - timedelta(minutes=1))
        world.queue.reap_expired_leases(world.storage)
        assert _get(world, first).status == "failed"
    else:
        assert world.client.post(f"/api/v1/jobs/{first}/cancel").status_code in (200, 202)
        if ending == "cancel_running":
            assert world.queue.claim_next("w2") is None  # not until it has really stopped
            world.queue.mark_cancelled(first)

    claimed = world.queue.claim_next("w1")
    assert claimed is not None and claimed.job_id == waiting
    assert _get(world, waiting).depends_on_job_id is None


def test_a_job_waits_while_its_duplicate_is_queued_or_paused(world):
    first = _add(world, 4)
    waiting = _add(world, 5, depends_on_job_id=first)  # older, so only the wait holds it back
    _set(world, first, is_paused=True)
    assert world.queue.claim_next("w1") is None
    _set(world, first, is_paused=False)
    assert world.queue.claim_next("w1").job_id == first
    assert _get(world, waiting).status == "queued"
