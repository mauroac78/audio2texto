"""The web and the GPU on Modal: two disks joined by a Volume (parte 2, pasos 1 y 2).

The web keeps a local copy and talks to the Volume through its API; the GPU mounts it,
reloads it before each job and commits it before the job is marked completed. Here both
sides run in this process, each with its own DATA_DIR, joined by an in-memory Volume.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

import app.services.storage as storage_module
from app.core.config import Settings
from app.db.models import Job
from app.db.session import create_session_factory
from app.main import create_app
from app.services.file_sync import LocalFileSync, is_synced_file
from app.services.storage import StorageService
from app.services.summary import source_hash, transcript_for_summary
from app.worker.supervisor import WorkerSupervisor

API_KEY = "a2t_modal_sync_key_123456789012345678901234"


class FakeVolume:
    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}
        self.calls: list[str] = []


class FakeApiSync(LocalFileSync):
    """Like ModalVolumeApiSync, on a FakeVolume. `on_publish` lets a test look at the database."""

    remote = True

    def __init__(self, volume: FakeVolume) -> None:
        self.volume = volume
        self.on_publish = None

    def fetch(self, relpath: str, dest: Path) -> bool:
        self.volume.calls.append(f"fetch {relpath}")
        if relpath not in self.volume.files:
            return False
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(self.volume.files[relpath])
        return True

    def list_files(self, relpath: str) -> list[str]:
        self.volume.calls.append(f"list {relpath}")
        prefix = relpath.rstrip("/") + "/"
        return [p for p in self.volume.files if p.startswith(prefix)]

    def exists(self, relpath: str) -> bool:
        prefix = relpath.rstrip("/") + "/"
        return relpath in self.volume.files or any(p.startswith(prefix) for p in self.volume.files)

    def publish(self, src: Path, relpath: str) -> None:
        if self.on_publish is not None:
            self.on_publish(relpath)
        self.volume.calls.append(f"publish {relpath}")
        self.volume.files[relpath] = src.read_bytes()

    def remove(self, relpath: str) -> None:
        self.volume.calls.append(f"remove {relpath}")
        prefix = relpath.rstrip("/") + "/"
        for p in [p for p in self.volume.files if p == relpath or p.startswith(prefix)]:
            del self.volume.files[p]


class FakeMountSync(LocalFileSync):
    """Like a mounted Volume: reload() brings the Volume here, commit() sends back what changed."""

    def __init__(self, volume: FakeVolume, root: Path) -> None:
        self.volume = volume
        self.root = root
        self.snapshot: dict[str, bytes] = {}

    def _local(self) -> dict[str, bytes]:
        if not self.root.exists():
            return {}
        out = {}
        for path in self.root.rglob("*"):
            rel = path.relative_to(self.root).as_posix()
            if path.is_file() and rel.startswith("jobs/") and is_synced_file(rel):
                out[rel] = path.read_bytes()
        return out

    def refresh(self) -> None:
        self.volume.calls.append("reload")
        jobs = self.root / "jobs"
        if jobs.exists():
            shutil.rmtree(jobs)
        for rel, data in self.volume.files.items():
            dest = self.root / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
        self.snapshot = dict(self.volume.files)

    def commit(self) -> None:
        self.volume.calls.append("commit")
        local = self._local()
        for rel, data in local.items():
            if self.snapshot.get(rel) != data:
                self.volume.files[rel] = data
        for rel in self.snapshot:
            if rel not in local:
                self.volume.files.pop(rel, None)
        self.snapshot = dict(self.volume.files)


def _wav(tmp_path: Path) -> bytes:
    wav = tmp_path / "sample.wav"
    proc = subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
         "-i", "sine=frequency=440:duration=2", str(wav)],
        capture_output=True, text=True, check=False,
    )
    assert proc.returncode == 0, proc.stderr
    return wav.read_bytes()


@pytest.fixture()
def modal_pair(tmp_path, monkeypatch):
    volume = FakeVolume()
    api_sync = FakeApiSync(volume)
    web_dir, gpu_dir = tmp_path / "web", tmp_path / "gpu"
    mount_sync = FakeMountSync(volume, gpu_dir.resolve())

    def fake_create(mode: str, volume_name: str) -> LocalFileSync:
        return {"modal-api": api_sync, "modal-mount": mount_sync}.get(mode, LocalFileSync())

    monkeypatch.setattr(storage_module, "create_file_sync", fake_create)
    common = dict(
        database_url=f"sqlite:///{(tmp_path / 'app.db').as_posix()}",
        bootstrap_api_key=API_KEY,
        embedded_worker=False,
        asr_backend="fake",
        diarization_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base",
        min_free_disk_bytes=0,
    )
    web_settings = Settings(data_dir=web_dir, file_sync="modal-api", **common)
    gpu_settings = Settings(
        data_dir=gpu_dir, file_sync="modal-mount", work_dir=tmp_path / "gpu-work", **common
    )
    return volume, api_sync, web_settings, gpu_settings


def _upload(client: TestClient, data: bytes, name: str = "audio.wav") -> dict:
    r = client.post(
        "/api/v1/jobs",
        headers={"X-API-Key": API_KEY},
        files={"file": (name, data, "audio/wav")},
        data={"options": '{"model_size": "tiny", "enable_diarization": true}'},
    )
    assert r.status_code in (200, 201, 202), r.text
    return r.json()


def test_a_job_goes_from_the_web_to_the_gpu_and_back_through_the_volume(tmp_path, modal_pair):
    volume, api_sync, web_settings, gpu_settings = modal_pair
    app = create_app(web_settings)
    headers = {"X-API-Key": API_KEY}

    with TestClient(app) as client:
        # The input reaches the Volume before the database lists the job
        seen_jobs_at_publish: list[int] = []

        def check_db(relpath: str) -> None:
            with create_session_factory(app.state.engine)() as s:
                seen_jobs_at_publish.append(len(s.scalars(select(Job)).all()))

        api_sync.on_publish = check_db
        job = _upload(client, _wav(tmp_path))
        api_sync.on_publish = None
        job_id = job["id"]
        assert seen_jobs_at_publish == [0]
        assert any(p.startswith(f"jobs/{job_id}/input/") for p in volume.files)

        # The GPU, on its own disk: reloads, processes, commits before "completed"
        gpu = WorkerSupervisor(settings=gpu_settings, engine=app.state.engine)
        assert gpu.run_until_empty() == 1
        assert gpu.run_until_empty() == 0
        assert f"jobs/{job_id}/result.json" in volume.files
        assert f"jobs/{job_id}/playback.opus" in volume.files
        # The work audio stayed on the GPU's own disk and never reached the Volume
        assert not any("/work/" in p or p.endswith(".wav") and "/input/" not in p for p in volume.files)
        # Without KEEP_ORIGINAL_MEDIA the input is gone from the Volume too
        assert not any(p.startswith(f"jobs/{job_id}/input/") for p in volume.files)

        # The web has none of it until someone asks
        web_job_dir = web_settings.resolved_data_dir / "jobs" / job_id
        assert not (web_job_dir / "result.json").exists()
        result = client.get(f"/api/v1/jobs/{job_id}/result", headers=headers)
        assert result.status_code == 200, result.text
        assert (web_job_dir / "result.json").exists()

        # Seeking in the audio: served from the local copy, the Volume is not asked again
        calls_before = len(volume.calls)
        pb = client.get(f"/api/v1/jobs/{job_id}/playback", headers={**headers, "Range": "bytes=0-99"})
        assert pb.status_code == 206
        assert volume.calls[calls_before:] == []

        # An edit is saved in the Volume too, so a new web container sees it
        revision = result.json()["revision"]
        speaker = result.json()["segments"][0]["speaker"]
        rename = client.patch(
            f"/api/v1/jobs/{job_id}/speakers",
            headers=headers,
            json={"base_revision": revision, "speaker_names": {speaker: "Ana"}},
        )
        assert rename.status_code == 200, rename.text
        assert b"Ana" in volume.files[f"jobs/{job_id}/result.json"]

        # Peaks made by the web go to the Volume
        assert client.get(f"/api/v1/jobs/{job_id}/peaks", headers=headers).status_code == 200
        assert f"jobs/{job_id}/peaks.json" in volume.files

    # A new web container (empty disk) still finds the edited transcript
    shutil.rmtree(web_settings.resolved_data_dir / "jobs")
    app2 = create_app(web_settings)
    with TestClient(app2) as client:
        again = client.get(f"/api/v1/jobs/{job_id}/result", headers=headers)
        assert again.status_code == 200
        assert "Ana" in again.text

        # Deleting the job deletes its files in the Volume
        assert client.delete(f"/api/v1/jobs/{job_id}", headers=headers).status_code in (200, 204)
        assert not any(p.startswith(f"jobs/{job_id}/") for p in volume.files)


def test_a_summary_outlives_the_web_container_that_wrote_it(tmp_path, modal_pair, monkeypatch):
    volume, _, web_settings, gpu_settings = modal_pair
    written: list[str] = []

    def fake_summary(settings: Settings, result, request: str) -> dict:
        transcript = transcript_for_summary(result)
        written.append(transcript)
        return {
            "schema_version": 2, "brief": "b", "overview": "De qué se habló", "points": [], "request": request, "provider": "DeepSeek",
            "model": "m", "created_at": "2026-12-19T00:00:00+00:00", "source_hash": source_hash(transcript),
        }

    monkeypatch.setattr("app.api.routes.jobs.generate_summary", fake_summary)
    headers = {"X-API-Key": API_KEY}
    app = create_app(web_settings)
    with TestClient(app) as client:
        job_id = _upload(client, _wav(tmp_path))["id"]
        WorkerSupervisor(settings=gpu_settings, engine=app.state.engine).run_until_empty()
        made = client.post(f"/api/v1/jobs/{job_id}/summary", headers=headers, json={})
        assert made.status_code == 200, made.text
        assert f"jobs/{job_id}/summary.json" in volume.files

    shutil.rmtree(web_settings.resolved_data_dir / "jobs")
    with TestClient(create_app(web_settings)) as client:
        assert client.get(f"/api/v1/jobs/{job_id}/summary", headers=headers).json() == made.json()
        assert client.post(f"/api/v1/jobs/{job_id}/summary", headers=headers, json={}).json() == made.json()
    assert len(written) == 1  # the new container did not pay for it again


def test_a_reused_result_is_built_from_the_volume_and_published(tmp_path, modal_pair):
    volume, _, web_settings, gpu_settings = modal_pair
    app = create_app(web_settings)
    data = _wav(tmp_path)
    with TestClient(app) as client:
        first = _upload(client, data, "first.wav")
        WorkerSupervisor(settings=gpu_settings, engine=app.state.engine).run_until_empty()
        # The web has never seen the first job's files
        assert not (web_settings.resolved_data_dir / "jobs" / first["id"] / "result.json").exists()

        second = _upload(client, data, "second.wav")
        assert second["id"] != first["id"]
        assert second["status"] == "completed"
        assert f"jobs/{second['id']}/result.json" in volume.files
        assert f"jobs/{second['id']}/playback.opus" in volume.files


def test_retry_finds_the_input_in_the_volume(tmp_path, modal_pair):
    volume, _, web_settings, _ = modal_pair
    storage = StorageService(web_settings)
    volume.files["jobs/j1/input/original.wav"] = b"RIFF"
    assert storage.relpath_exists("jobs/j1/input/original.wav")
    assert not storage.relpath_exists("jobs/j1/input/other.wav")
    assert not storage.relpath_exists(None)


def test_publish_skips_locks_and_work_files(tmp_path, modal_pair):
    volume, _, web_settings, _ = modal_pair
    storage = StorageService(web_settings)
    jdir = storage.job_dir("j2")
    (jdir / "work").mkdir(parents=True)
    (jdir / "work" / "audio_16k.wav").write_bytes(b"x")
    (jdir / "result.lock").write_bytes(b"")
    (jdir / "result.json").write_text("{}")
    storage.publish_job("j2")
    assert sorted(volume.files) == ["jobs/j2/result.json"]


def test_on_one_shared_disk_nothing_is_copied(tmp_path):
    storage = StorageService(Settings(data_dir=tmp_path / "data"))
    assert type(storage.sync) is LocalFileSync
    storage.publish_job("x")
    storage.ensure_job_local("x")
    assert storage.job_work_wav_path("x") == storage.job_dir("x") / "work" / "audio_16k.wav"


def test_video_frames_come_one_by_one_unless_a_copy_needs_them_all(tmp_path, modal_pair):
    volume, _, web_settings, _ = modal_pair
    storage = StorageService(web_settings)
    for rel in ("result.json", "playback.opus", "frames/frames.json", "frames/f1.webp", "frames/f2.webp"):
        volume.files[f"jobs/j3/{rel}"] = b"x"
    jdir = storage.job_dir("j3")

    storage.ensure_job_local("j3")
    assert (jdir / "result.json").is_file() and (jdir / "frames" / "frames.json").is_file()
    assert not (jdir / "frames" / "f1.webp").exists()

    storage.ensure_local_file("jobs/j3/frames/f1.webp")
    assert (jdir / "frames" / "f1.webp").is_file()
    assert not (jdir / "frames" / "f2.webp").exists()

    storage.ensure_job_local("j3", include_frames=True)
    assert (jdir / "frames" / "f2.webp").is_file()
