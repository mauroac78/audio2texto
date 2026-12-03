from __future__ import annotations

import json
import shutil
import subprocess
import wave
from pathlib import Path
from typing import Protocol

from app.core.errors import AppError
from app.pipeline.types import MediaInfo

ALLOWED_DEMUXERS: frozenset[str] = frozenset(
    {
        "mov",
        "mp4",
        "m4a",
        "matroska",
        "webm",
        "mp3",
        "wav",
        "ogg",
        "flac",
        "aac",
        "asf",
        "avi",
        "aiff",
        "opus",
    }
)
FORBIDDEN_DEMUXERS: frozenset[str] = frozenset(
    {"hls", "applehttp", "concat", "tee", "rtsp", "rtp", "sdp", "http", "https", "ftp"}
)


class MediaProcessor(Protocol):
    def probe_and_extract(
        self, input_path: Path, output_wav: Path, audio_track: int = 0
    ) -> MediaInfo: ...


def get_ffmpeg_version() -> str | None:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return None
    try:
        proc = subprocess.run(
            [ffmpeg_bin, "-version"], capture_output=True, text=True, timeout=10, check=False
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout.splitlines()[0].strip()
    except Exception:
        return None
    return None


def _wav_duration_seconds(wav_path: Path) -> float:
    with wave.open(str(wav_path), "rb") as wf:
        frames = wf.getnframes()
        rate = wf.getframerate()
        if rate > 0 and frames > 0:
            return frames / float(rate)
    # Fallback formula for raw 16kHz mono s16le (32000 bytes/sec) minus 44-byte header
    size = max(0, wav_path.stat().st_size - 44)
    return size / 32000.0


class FFmpegMediaProcessor:
    def __init__(
        self,
        max_duration_seconds: int = 28_800,
        probe_timeout_seconds: int = 30,
    ) -> None:
        self.max_duration_seconds = max_duration_seconds
        self.probe_timeout_seconds = probe_timeout_seconds

    def _probe(self, input_path: Path) -> dict:
        cmd = [
            "ffprobe",
            "-hide_banner",
            "-protocol_whitelist",
            "file,pipe",
            "-v",
            "error",
            "-show_format",
            "-show_streams",
            "-print_format",
            "json",
            str(input_path),
        ]
        try:
            proc = subprocess.run(
                cmd,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=self.probe_timeout_seconds,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise AppError(
                "MEDIA_PROBE_TIMEOUT",
                "Timed out probing media file.",
                status_code=400,
            ) from exc

        if proc.returncode != 0 or not proc.stdout.strip():
            raise AppError(
                "INVALID_MEDIA",
                "Unable to inspect media file with ffprobe.",
                status_code=400,
                details={"stderr": (proc.stderr or "")[:400]},
            )
        try:
            return json.loads(proc.stdout)
        except json.JSONDecodeError as exc:
            raise AppError("INVALID_MEDIA", "Malformed ffprobe output.", status_code=400) from exc

    def probe_and_extract(
        self, input_path: Path, output_wav: Path, audio_track: int = 0
    ) -> MediaInfo:
        probe = self._probe(input_path)
        fmt = probe.get("format") or {}
        format_name = str(fmt.get("format_name") or "").lower()
        tokens = {t.strip() for t in format_name.split(",") if t.strip()}

        if not tokens or (tokens & FORBIDDEN_DEMUXERS) or not (tokens & ALLOWED_DEMUXERS):
            raise AppError(
                "UNSUPPORTED_CONTAINER",
                f"Media container '{format_name}' is not allowed.",
                status_code=400,
                details={"format_name": format_name},
            )

        streams = probe.get("streams") or []
        audio_streams = [s for s in streams if s.get("codec_type") == "audio"]
        video_streams = [s for s in streams if s.get("codec_type") == "video"]

        if not audio_streams:
            raise AppError(
                "NO_AUDIO_TRACK",
                "Media file does not contain any audio track.",
                status_code=400,
            )

        if audio_track < 0 or audio_track >= len(audio_streams):
            raise AppError(
                "INVALID_MEDIA",
                f"Requested audio_track {audio_track} out of range (found {len(audio_streams)}).",
                status_code=400,
            )

        warnings: list[dict[str, str]] = []
        if len(audio_streams) > 1:
            warnings.append(
                {
                    "code": "MULTIPLE_AUDIO_TRACKS",
                    "message": (
                        f"File has {len(audio_streams)} audio tracks; extracted track {audio_track}."
                    ),
                }
            )

        raw_duration = fmt.get("duration")
        probed_duration: float | None = None
        if raw_duration is not None and str(raw_duration) != "N/A":
            try:
                val = float(raw_duration)
                if val > 0:
                    probed_duration = val
            except ValueError:
                probed_duration = None

        if probed_duration is not None and probed_duration > self.max_duration_seconds:
            raise AppError(
                "MEDIA_TOO_LONG",
                f"Media duration ({probed_duration:.1f}s) exceeds limit ({self.max_duration_seconds}s).",
                status_code=400,
            )

        output_wav.parent.mkdir(parents=True, exist_ok=True)
        extract_timeout = int((probed_duration or 600.0) * 0.5 + 120)
        cmd = [
            "ffmpeg",
            "-y",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
            str(input_path),
            "-map",
            f"0:a:{audio_track}",
            "-vn",
            "-acodec",
            "pcm_s16le",
            "-ar",
            "16000",
            "-ac",
            "1",
            str(output_wav),
        ]
        try:
            proc = subprocess.run(
                cmd,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=extract_timeout,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise AppError("INTERNAL_ERROR", "FFmpeg extraction timed out.", status_code=500) from exc

        if proc.returncode != 0 or not output_wav.exists() or output_wav.stat().st_size <= 44:
            raise AppError(
                "INVALID_MEDIA",
                "Failed to extract 16 kHz mono WAV audio.",
                status_code=400,
                details={"stderr": (proc.stderr or "")[:400]},
            )

        wav_duration = _wav_duration_seconds(output_wav)
        if probed_duration is None or abs(probed_duration - wav_duration) > max(5.0, wav_duration * 0.1):
            final_duration = wav_duration
        else:
            final_duration = probed_duration

        if final_duration > self.max_duration_seconds:
            output_wav.unlink(missing_ok=True)
            raise AppError(
                "MEDIA_TOO_LONG",
                f"Media duration ({final_duration:.1f}s) exceeds limit ({self.max_duration_seconds}s).",
                status_code=400,
            )

        media_type = "video" if video_streams else "audio"
        return MediaInfo(
            media_type=media_type,
            duration_seconds=final_duration,
            audio_tracks=len(audio_streams),
            format_name=format_name,
            warnings=warnings,
        )
