import subprocess
from datetime import datetime, timedelta, timezone

from app.core.config import Settings
from app.db.models import Job
from app.db.session import create_db_engine, create_session_factory, init_db
from app.pipeline.result_store import read_result_json
from app.queue.sqlite_queue import SQLiteJobQueue
from app.services.storage import StorageService
from app.worker.lock import WorkerLock
from app.worker.supervisor import WorkerSupervisor


def _make_wav(path) -> None:
    proc = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr


def test_sqlite_queue_atomic_claim_and_reaper(tmp_path):
    settings = Settings(data_dir=tmp_path, job_max_attempts=2)
    engine = create_db_engine(settings.resolved_database_url)
    init_db(engine)
    Session = create_session_factory(engine)
    storage = StorageService(settings)
    storage.ensure_dirs()
    queue = SQLiteJobQueue(engine, lease_duration_seconds=30, max_attempts=2)

    # Create job with existing input file
    input_path = storage.job_input_path("job-q1", ".wav")
    input_path.write_bytes(b"RIFF....WAVE")
    with Session() as session:
        session.add(
            Job(
                id="job-q1",
                status="queued",
                original_filename="clip.wav",
                file_size_bytes=12,
                upload_source="direct",
                options={"model_size": "tiny"},
                reuse_mode="auto",
                input_relpath=storage.to_relpath(input_path),
            )
        )
        session.commit()

    claimed1 = queue.claim_next("worker-A")
    assert claimed1 is not None
    assert claimed1.job_id == "job-q1"
    assert claimed1.attempts == 1
    assert queue.claim_next("worker-B") is None

    # Simulate lease expiration -> first reap re-queues (attempts=1 < 2)
    past = datetime.now(timezone.utc) - timedelta(seconds=120)
    with Session() as session:
        j = session.get(Job, "job-q1")
        j.lease_expires_at = past
        session.commit()

    reaped = queue.reap_expired_leases(storage)
    assert reaped == 1
    with Session() as session:
        j = session.get(Job, "job-q1")
        assert j.status == "queued"
        assert j.stage is None
        assert any(w["code"] == "RETRIED_AFTER_INTERRUPTION" for w in j.warnings)

    # Second claim + second lease expiration -> failed WORKER_INTERRUPTED (attempts=2 == max)
    claimed2 = queue.claim_next("worker-B")
    assert claimed2 is not None and claimed2.attempts == 2
    with Session() as session:
        j = session.get(Job, "job-q1")
        j.lease_expires_at = past
        session.commit()

    queue.reap_expired_leases(storage)
    with Session() as session:
        j = session.get(Job, "job-q1")
        assert j.status == "failed"
        assert j.error_code == "WORKER_INTERRUPTED"
    engine.dispose()


def test_worker_lock_prevents_duplicate_supervisors(tmp_path):
    lock_file = tmp_path / "worker.lock"
    lock1 = WorkerLock(lock_file)
    lock2 = WorkerLock(lock_file)
    assert lock1.acquire() is True
    assert lock2.acquire() is False
    lock1.release()
    assert lock2.acquire() is True
    lock2.release()


def test_supervisor_runs_job_in_spawned_child_and_cleans_media(tmp_path):
    settings = Settings(
        data_dir=tmp_path,
        asr_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base,small",
        keep_original_media=False,
    )
    engine = create_db_engine(settings.resolved_database_url)
    init_db(engine)
    Session = create_session_factory(engine)
    storage = StorageService(settings)
    storage.ensure_dirs()

    wav_path = storage.job_input_path("job-spawn-1", ".wav")
    _make_wav(wav_path)

    with Session() as session:
        session.add(
            Job(
                id="job-spawn-1",
                status="queued",
                original_filename="tone.wav",
                file_size_bytes=wav_path.stat().st_size,
                upload_source="direct",
                options={"language": None, "model_size": "tiny", "audio_track": 0},
                reuse_mode="auto",
                input_relpath=storage.to_relpath(wav_path),
            )
        )
        session.commit()

    supervisor = WorkerSupervisor(settings=settings, engine=engine)
    processed = supervisor.process_one()
    assert processed is True

    with Session() as session:
        job = session.get(Job, "job-spawn-1")
        assert job.status == "completed"
        assert job.progress_pct == 100
        assert job.detected_language == "es"
        assert job.result_relpath is not None
        assert job.metrics is not None
        assert "extracting_audio" in job.metrics["stage_seconds"]
        assert "transcribing" in job.metrics["stage_seconds"]
        assert "rtf" in job.metrics

        res = read_result_json(storage.from_relpath(job.result_relpath))
        assert "Audio2text" in res.full_text
        assert not (storage.job_dir("job-spawn-1") / "work").exists()
        assert not (storage.job_dir("job-spawn-1") / "input").exists()
    engine.dispose()
