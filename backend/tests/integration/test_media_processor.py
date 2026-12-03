import subprocess
from pathlib import Path

import pytest

from app.core.config import Settings
from app.core.errors import AppError
from app.pipeline.media import FFmpegMediaProcessor
from app.services.storage import StorageService


def _run_ffmpeg(args: list[str]) -> None:
    proc = subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *args],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"ffmpeg failed: {proc.stderr}"


def test_extracts_16khz_mono_wav_and_reports_duration(tmp_path):
    src = tmp_path / "tone.wav"
    out = tmp_path / "out_16k.wav"
    _run_ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-ar", "44100", "-ac", "2", str(src)])

    processor = FFmpegMediaProcessor(max_duration_seconds=3600)
    info = processor.probe_and_extract(src, out)

    assert out.exists()
    assert info.media_type == "audio"
    assert info.audio_tracks == 1
    assert 1.8 <= info.duration_seconds <= 2.2
    assert info.warnings == []


def test_webm_without_container_duration_falls_back_to_wav_size(tmp_path):
    src = tmp_path / "nodur.webm"
    out = tmp_path / "out_16k.wav"
    _run_ffmpeg(
        [
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2",
            "-c:a",
            "libopus",
            "-f",
            "webm",
            "-live",
            "1",
            str(src),
        ]
    )

    processor = FFmpegMediaProcessor(max_duration_seconds=3600)
    info = processor.probe_and_extract(src, out)

    assert out.exists()
    assert 1.8 <= info.duration_seconds <= 2.3


def test_rejects_hls_playlist_disguised_as_mp4(tmp_path):
    fake_mp4 = tmp_path / "playlist.mp4"
    fake_mp4.write_text(
        "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\nhttp://127.0.0.1/secret.ts\n#EXT-X-ENDLIST\n",
        encoding="utf-8",
    )
    processor = FFmpegMediaProcessor(max_duration_seconds=3600)
    with pytest.raises(AppError) as exc_info:
        processor.probe_and_extract(fake_mp4, tmp_path / "out.wav")
    assert exc_info.value.code in {"UNSUPPORTED_CONTAINER", "INVALID_MEDIA"}


def test_rejects_video_without_audio_track(tmp_path):
    silent_video = tmp_path / "silent.mp4"
    _run_ffmpeg(["-f", "lavfi", "-i", "color=c=black:s=160x120:d=1", "-c:v", "mpeg4", str(silent_video)])

    processor = FFmpegMediaProcessor(max_duration_seconds=3600)
    with pytest.raises(AppError) as exc_info:
        processor.probe_and_extract(silent_video, tmp_path / "out.wav")
    assert exc_info.value.code == "NO_AUDIO_TRACK"


def test_multiple_audio_tracks_emits_warning(tmp_path):
    multi = tmp_path / "multi.mkv"
    _run_ffmpeg(
        [
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=660:duration=1",
            "-map",
            "0:a",
            "-map",
            "1:a",
            "-c:a",
            "pcm_s16le",
            str(multi),
        ]
    )
    processor = FFmpegMediaProcessor(max_duration_seconds=3600)
    info = processor.probe_and_extract(multi, tmp_path / "out.wav", audio_track=1)
    assert info.audio_tracks == 2
    assert any(w["code"] == "MULTIPLE_AUDIO_TRACKS" for w in info.warnings)


def test_storage_free_space_check_raises_507(tmp_path):
    settings = Settings(data_dir=tmp_path, min_free_disk_bytes=10**18)
    storage = StorageService(settings)
    with pytest.raises(AppError) as exc_info:
        storage.check_free_space(1024)
    assert exc_info.value.code == "INSUFFICIENT_STORAGE"
    assert exc_info.value.status_code == 507
