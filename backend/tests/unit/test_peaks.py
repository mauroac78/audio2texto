from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from app.pipeline.peaks import compute_audio_peaks, read_peaks_json, write_peaks_json


def test_compute_audio_peaks_normalizes_and_persists_atomically(tmp_path: Path) -> None:
    wav_path = tmp_path / "tone_and_silence.wav"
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
            "sine=frequency=440:duration=1",
            "-af",
            "apad=pad_dur=1",
            str(wav_path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr

    data = compute_audio_peaks(wav_path, peaks_per_second=20)
    assert data["version"] == 1
    assert data["peaks_per_second"] == 20.0
    assert 1.8 <= data["duration_seconds"] <= 2.3
    peaks = data["peaks"]
    assert 35 <= len(peaks) <= 46
    assert all(0.0 <= p <= 1.0 for p in peaks)
    # First second has sine wave (high amplitude), second half is padded silence (near zero)
    assert max(peaks[:15]) >= 0.9
    assert max(peaks[-10:]) <= 0.05

    out_json = tmp_path / "peaks.json"
    write_peaks_json(out_json, data)
    assert out_json.is_file()
    assert not list(tmp_path.glob("*.tmp"))
    loaded = read_peaks_json(out_json)
    assert loaded == data


def test_compute_audio_peaks_respects_max_peaks_and_raises_on_bad_input(tmp_path: Path) -> None:
    wav_path = tmp_path / "two_sec.wav"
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
            str(wav_path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr

    capped = compute_audio_peaks(wav_path, peaks_per_second=25, max_peaks=15)
    assert len(capped["peaks"]) <= 15
    assert capped["peaks_per_second"] < 25.0

    with pytest.raises(RuntimeError, match="FFmpeg peak extraction failed"):
        compute_audio_peaks(tmp_path / "nonexistent_file.wav")
