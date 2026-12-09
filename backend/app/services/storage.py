from __future__ import annotations

import shutil
from pathlib import Path

from app.core.config import Settings
from app.core.errors import AppError


class StorageService:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.data_dir = settings.resolved_data_dir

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

    def job_work_wav_path(self, job_id: str) -> Path:
        path = self.job_dir(job_id) / "work" / "audio_16k.wav"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def job_result_path(self, job_id: str) -> Path:
        path = self.job_dir(job_id) / "result.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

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
        work_dir = self.job_dir(job_id) / "work"
        if work_dir.exists():
            shutil.rmtree(work_dir, ignore_errors=True)

    def cleanup_input_dir(self, job_id: str) -> None:
        input_dir = self.job_dir(job_id) / "input"
        if input_dir.exists():
            shutil.rmtree(input_dir, ignore_errors=True)

    def delete_job_dir(self, job_id: str) -> None:
        jdir = self.job_dir(job_id)
        if jdir.exists():
            shutil.rmtree(jdir, ignore_errors=True)
