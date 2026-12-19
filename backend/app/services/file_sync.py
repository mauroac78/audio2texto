"""Where job files live besides DATA_DIR (parte 2, Modal).

Locally and in Docker every process shares one disk, so :class:`LocalFileSync` does nothing.
On Modal the files live in a Volume:

* the web does not mount it (a mounted Volume cannot be reloaded while someone is listening to
  an audio, and files vanish during a reload), so :class:`ModalVolumeApiSync` copies files
  between a local folder and the Volume through Modal's API;
* the GPU mounts it: :class:`ModalVolumeMountSync` reloads it before taking a job, when nothing
  is open, and commits it before a job is marked as finished.
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Any

# Never copied to the Volume: the work audio is rebuilt from the input, locks belong to one host
SKIPPED_DIRS = frozenset({"work"})
SKIPPED_SUFFIXES = (".lock", ".part", ".tmp")


def is_synced_file(relpath: str) -> bool:
    parts = relpath.split("/")
    return not (set(parts[:-1]) & SKIPPED_DIRS) and not parts[-1].endswith(SKIPPED_SUFFIXES)


class LocalFileSync:
    """All processes share DATA_DIR: nothing to copy."""

    remote = False

    def fetch(self, relpath: str, dest: Path) -> bool:
        return False

    def list_files(self, relpath: str) -> list[str]:
        return []

    def exists(self, relpath: str) -> bool:
        return False

    def publish(self, src: Path, relpath: str) -> None:
        return None

    def remove(self, relpath: str) -> None:
        return None

    def refresh(self) -> None:
        return None

    def commit(self) -> None:
        return None


class ModalVolumeApiSync(LocalFileSync):
    """The web's side: a local copy, read and written through the Volume API."""

    remote = True

    def __init__(self, volume: Any) -> None:
        self.volume = volume

    @classmethod
    def from_name(cls, name: str) -> "ModalVolumeApiSync":
        import modal

        return cls(modal.Volume.from_name(name))

    @staticmethod
    def _not_found(exc: BaseException) -> bool:
        if isinstance(exc, FileNotFoundError):
            return True
        try:
            from modal.exception import NotFoundError
        except ImportError:  # pragma: no cover - modal is only installed in the Modal images
            return False
        return isinstance(exc, NotFoundError)

    def fetch(self, relpath: str, dest: Path) -> bool:
        dest.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(dir=dest.parent, suffix=".tmp")
        try:
            with os.fdopen(fd, "wb") as fh:
                self.volume.read_file_into_fileobj(relpath, fh)
            os.replace(tmp_name, dest)
            return True
        except Exception as exc:
            Path(tmp_name).unlink(missing_ok=True)
            if self._not_found(exc):
                return False
            raise

    def list_files(self, relpath: str) -> list[str]:
        try:
            entries = self.volume.listdir(relpath, recursive=True)
        except Exception as exc:
            if self._not_found(exc):
                return []
            raise
        return [e.path.lstrip("/") for e in entries if getattr(e.type, "name", "") == "FILE"]

    def exists(self, relpath: str) -> bool:
        parent, _, name = relpath.rpartition("/")
        try:
            entries = self.volume.listdir(parent or "/")
        except Exception as exc:
            if self._not_found(exc):
                return False
            raise
        return any(e.path.rstrip("/").rpartition("/")[2] == name for e in entries)

    def publish(self, src: Path, relpath: str) -> None:
        with self.volume.batch_upload(force=True) as batch:
            batch.put_file(str(src), relpath)

    def remove(self, relpath: str) -> None:
        try:
            self.volume.remove_file(relpath, recursive=True)
        except Exception as exc:
            if not self._not_found(exc):
                raise


class ModalVolumeMountSync(LocalFileSync):
    """The GPU's side: DATA_DIR is the mounted Volume."""

    def __init__(self, volume: Any) -> None:
        self.volume = volume

    @classmethod
    def from_name(cls, name: str) -> "ModalVolumeMountSync":
        import modal

        return cls(modal.Volume.from_name(name))

    def refresh(self) -> None:
        self.volume.reload()

    def commit(self) -> None:
        self.volume.commit()


def create_file_sync(mode: str, volume_name: str) -> LocalFileSync:
    if mode == "modal-api":
        return ModalVolumeApiSync.from_name(volume_name)
    if mode == "modal-mount":
        return ModalVolumeMountSync.from_name(volume_name)
    return LocalFileSync()
