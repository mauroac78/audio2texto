"""The audio people listen to (Opus) and its waveform, prepared while the GPU works.

Compressing hours of audio takes minutes of CPU. Done at the end, the GPU sat waiting for it.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Any

from app.core.logging import get_logger
from app.pipeline.peaks import compute_audio_peaks, write_peaks_json

logger = get_logger("app.pipeline.playback")


def encode_opus(wav_path: Path, output_opus: Path) -> bool:
    """Compress the WAV, which goes through a pipe: if this process is stopped, FFmpeg ends too."""
    output_opus.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.Popen(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-f", "wav", "-i", "pipe:0",
            "-c:a", "libopus", "-b:a", "32k",
            str(output_opus),
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    assert proc.stdin is not None
    try:
        with wav_path.open("rb") as wav:
            shutil.copyfileobj(wav, proc.stdin, 1024 * 1024)
        proc.stdin.close()
    except OSError:  # FFmpeg ended before reading everything
        proc.kill()
        proc.wait()
        return False
    return proc.wait() == 0 and output_opus.exists() and output_opus.stat().st_size > 0


class PlaybackAudio:
    """Starts preparing the audio at once; ``finish`` waits for it and puts it in its place."""

    def __init__(self, wav_path: Path, duration_seconds: float) -> None:
        self._opus = wav_path.with_name("playback.opus")
        self._wav = wav_path
        self._duration = duration_seconds
        self._ok = False
        self._peaks: dict[str, Any] | None = None
        # A daemon: it must not keep alive the process of a job that failed
        self._thread = threading.Thread(target=self._prepare, name="playback", daemon=True)
        self._thread.start()

    def _prepare(self) -> None:
        try:
            if not encode_opus(self._wav, self._opus):
                return
            self._ok = True
            self._peaks = compute_audio_peaks(self._wav, duration_hint=self._duration)
        except Exception:  # noqa: BLE001 - the transcript is worth more than its audio
            logger.exception("Could not prepare the playback audio", extra={"event": "PLAYBACK_FAILED"})

    def finish(self, playback_path: Path) -> bool:
        """Whether the audio is ready at ``playback_path``; without peaks, the API computes them."""
        self._thread.join(timeout=max(300.0, self._duration))
        if self._thread.is_alive() or not self._ok:
            return False
        try:
            playback_path.parent.mkdir(parents=True, exist_ok=True)
            # The work folder may be on another disk: copy beside it, then rename
            tmp = playback_path.with_suffix(".opus.tmp")
            shutil.copyfile(self._opus, tmp)
            os.replace(tmp, playback_path)
            if self._peaks is not None:
                write_peaks_json(playback_path.with_name("peaks.json"), self._peaks)
        except OSError:
            logger.exception("Could not save the playback audio", extra={"event": "PLAYBACK_FAILED"})
            return playback_path.exists()
        return True
