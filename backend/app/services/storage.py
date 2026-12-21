from __future__ import annotations

import shutil
from pathlib import Path

from app.core.config import Settings
from app.core.errors import AppError
from app.services.file_sync import LocalFileSync, create_file_sync, is_synced_file


class StorageService:
    def __init__(self, settings: Settings, sync: LocalFileSync | None = None) -> None:
        self.settings = settings
        self.data_dir = settings.resolved_data_dir
        self.sync = sync if sync is not None else create_file_sync(
            settings.file_sync, settings.modal_volume_name
        )
        # Jobs whose files are all here already: a finished job's files only change through us
        self._complete_jobs: set[str] = set()

    def ensure_dirs(self) -> None:
        (self.data_dir / "uploads").mkdir(parents=True, exist_ok=True)
        (self.data_dir / "jobs").mkdir(parents=True, exist_ok=True)
        self.settings.resolved_models_dir.mkdir(parents=True, exist_ok=True)

    def free_disk_bytes(self) -> int:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        return shutil.disk_usage(self.data_dir).free

    def check_free_space(self, required_file_bytes: int) -> None:
        needed = int(required_file_bytes * 1.2) + self.settings.min_free_disk_bytes
        free = self.free_disk_bytes()
        if free < needed:
            raise AppError(
                code="INSUFFICIENT_STORAGE",
                message="Not enough free disk space to accept this upload.",
                status_code=507,
                details={"free_bytes": free, "required_bytes": needed},
            )

    def to_relpath(self, path: Path) -> str:
        return path.resolve().relative_to(self.data_dir).as_posix()

    def from_relpath(self, relpath: str) -> Path:
        candidate = (self.data_dir / relpath).resolve()
        if self.data_dir not in candidate.parents and candidate != self.data_dir:
            raise ValueError(f"Path escapes DATA_DIR: {relpath}")
        return candidate

    def job_dir(self, job_id: str) -> Path:
        return self.data_dir / "jobs" / job_id

    def job_input_path(self, job_id: str, ext: str) -> Path:
        clean_ext = ext.lower() if ext.startswith(".") else f".{ext.lower()}"
        path = self.job_dir(job_id) / "input" / f"original{clean_ext}"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def job_work_dir(self, job_id: str) -> Path:
        if self.settings.work_dir is not None:
            return self.settings.work_dir.resolve() / job_id
        return self.job_dir(job_id) / "work"

    def job_work_wav_path(self, job_id: str) -> Path:
        path = self.job_work_dir(job_id) / "audio_16k.wav"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def job_result_path(self, job_id: str) -> Path:
        path = self.job_dir(job_id) / "result.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def job_summary_path(self, job_id: str) -> Path:
        return self.job_dir(job_id) / "summary.json"

    def job_playback_path(self, job_id: str) -> Path:
        path = self.job_dir(job_id) / "playback.opus"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def job_peaks_path(self, job_id: str) -> Path:
        path = self.job_dir(job_id) / "peaks.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def job_frames_dir(self, job_id: str) -> Path:
        return self.job_dir(job_id) / "frames"

    def upload_part_path(self, upload_id: str) -> Path:
        path = self.data_dir / "uploads" / f"{upload_id}.part"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def cleanup_work_dir(self, job_id: str) -> None:
        work_dir = self.job_work_dir(job_id)
        if work_dir.exists():
            shutil.rmtree(work_dir, ignore_errors=True)

    def cleanup_input_dir(self, job_id: str) -> None:
        input_dir = self.job_dir(job_id) / "input"
        if input_dir.exists():
            shutil.rmtree(input_dir, ignore_errors=True)
        if self.sync.remote:
            self.sync.remove(f"jobs/{job_id}/input")

    def delete_job_dir(self, job_id: str) -> None:
        self._complete_jobs.discard(job_id)
        jdir = self.job_dir(job_id)
        if jdir.exists():
            shutil.rmtree(jdir, ignore_errors=True)
        if self.sync.remote:
            self.sync.remove(f"jobs/{job_id}")

    # --- Files kept somewhere else as well (Modal); all of these do nothing on one shared disk ---

    def relpath_exists(self, relpath: str | None) -> bool:
        """Whether a stored file exists, here or in the shared Volume."""
        if not relpath:
            return False
        try:
            path = self.from_relpath(relpath)
        except ValueError:
            return False
        if path.exists():
            return True
        return self.sync.remote and self.sync.exists(relpath)

    def ensure_local_file(self, relpath: str) -> Path:
        """The local path of a stored file, copied here first if it is only in the Volume."""
        path = self.from_relpath(relpath)
        if self.sync.remote and not path.exists():
            self.sync.fetch(relpath, path)
        return path

    def forget_local_result(self, job_id: str) -> None:
        """The GPU is about to write this job's result.json again: read it anew once it is done."""
        if not self.sync.remote:
            return
        self._complete_jobs.discard(job_id)
        self.job_result_path(job_id).unlink(missing_ok=True)

    def ensure_job_local(self, job_id: str, include_frames: bool = False) -> None:
        """Copy the job's files (not its input) that are missing here; local copies win.

        Video frames can be hundreds: only their manifest comes, and each image when it is asked
        for (``ensure_local_file``), unless ``include_frames``. Once the job has a result.json it
        is finished, and from then on only this process changes its files, so it is not asked
        for again.
        """
        if not self.sync.remote:
            return
        if job_id in self._complete_jobs and not include_frames:
            return
        prefix = f"jobs/{job_id}/"
        for relpath in self.sync.list_files(f"jobs/{job_id}"):
            if not relpath.startswith(prefix) or relpath.startswith(f"{prefix}input/"):
                continue
            if not is_synced_file(relpath):
                continue
            if (
                not include_frames
                and relpath.startswith(f"{prefix}frames/")
                and not relpath.endswith("/frames.json")
            ):
                continue
            try:
                path = self.from_relpath(relpath)
            except ValueError:
                continue
            if not path.exists():
                self.sync.fetch(relpath, path)
        if (self.job_dir(job_id) / "result.json").is_file():
            self._complete_jobs.add(job_id)

    def publish(self, path: Path) -> None:
        """Send a file written here to the Volume, before the database points at it."""
        if not self.sync.remote or not path.is_file():
            return
        relpath = self.to_relpath(path)
        if is_synced_file(relpath):
            self.sync.publish(path, relpath)

    def publish_job(self, job_id: str) -> None:
        """Send every file of a job written here (its input, a reused result) to the Volume."""
        if not self.sync.remote:
            return
        jdir = self.job_dir(job_id)
        if not jdir.is_dir():
            return
        for path in sorted(p for p in jdir.rglob("*") if p.is_file()):
            self.publish(path)
