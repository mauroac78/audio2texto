"""The audio to listen to is prepared while the job runs, and never costs the transcript."""

from __future__ import annotations

import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from app.pipeline import playback
from app.pipeline.media import FFmpegMediaProcessor
from app.pipeline.peaks import read_peaks_json
from tests.integration.test_resume_from_stage import result, run, upload, world  # noqa: F401


def _wav(path: Path, seconds: int) -> Path:
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i",
         f"sine=frequency=440:duration={seconds}", "-ac", "1", "-ar", "16000", str(path)],
        check=True, capture_output=True,
    )
    return path


def test_it_leaves_the_audio_and_its_peaks_in_place(tmp_path):
    work, out = tmp_path / "work", tmp_path / "job" / "playback.opus"
    work.mkdir()
    audio = playback.PlaybackAudio(_wav(work / "audio_16k.wav", 20), 20.0)
    assert audio.finish(out) is True
    info = FFmpegMediaProcessor(max_duration_seconds=60).probe_and_extract(out, tmp_path / "x.wav")
    assert info.duration_seconds == pytest.approx(20, abs=0.2)
    peaks = read_peaks_json(out.with_name("peaks.json"))
    assert peaks["duration_seconds"] == pytest.approx(20, abs=0.1)
    assert sorted(p.name for p in out.parent.iterdir()) == ["peaks.json", "playback.opus"]


def test_a_broken_audio_is_reported_and_not_raised(tmp_path):
    (tmp_path / "audio_16k.wav").write_bytes(b"this is not audio" * 1000)
    out = tmp_path / "job" / "playback.opus"
    assert playback.PlaybackAudio(tmp_path / "audio_16k.wav", 5.0).finish(out) is False
    assert playback.PlaybackAudio(tmp_path / "missing.wav", 5.0).finish(out) is False
    assert not out.exists()


def test_the_job_starts_it_before_transcribing_and_waits_at_the_end(world, monkeypatch):  # noqa: F811
    encode = playback.encode_opus
    ran_before = []

    def slow_encode(wav, out):
        ran_before.append(list(world.ran))
        time.sleep(1)
        return encode(wav, out)

    class StartsAtOnce(threading.Thread):
        def start(self):
            super().start()
            time.sleep(0.2)

    monkeypatch.setattr(playback, "encode_opus", slow_encode)
    monkeypatch.setattr(playback.threading, "Thread", StartsAtOnce)
    job_id = upload(world)
    run(world)
    assert ran_before == [[]]
    job = world.client.get(f"/api/v1/jobs/{job_id}").json()
    assert (job["status"], job["has_playback"]) == ("completed", True)
    assert world.client.get(f"/api/v1/jobs/{job_id}/peaks").json()["peaks"]


def test_without_the_audio_the_transcript_is_kept(world, monkeypatch):  # noqa: F811
    monkeypatch.setattr(playback, "encode_opus", lambda *_: False)
    job_id = upload(world)
    run(world)
    job = world.client.get(f"/api/v1/jobs/{job_id}").json()
    assert (job["status"], job["has_playback"]) == ("completed", False)
    assert [w["code"] for w in job["warnings"]] == ["PLAYBACK_FAILED"]
    assert result(world, job_id)["translated_to"] == "en"


def test_ffmpeg_ends_when_the_process_of_the_job_is_killed(tmp_path):
    """A pause kills the process: nothing may go on compressing hours of audio behind it."""
    wav = _wav(tmp_path / "audio_16k.wav", 3 * 3600)
    code = (
        "import sys, time; from pathlib import Path; from app.pipeline.playback import PlaybackAudio;"
        "PlaybackAudio(Path(sys.argv[1]), 10800.0); print('go', flush=True); time.sleep(60)"
    )
    proc = subprocess.Popen([sys.executable, "-c", code, str(wav)], stdout=subprocess.PIPE)
    opus = tmp_path / "playback.opus"
    assert proc.stdout.readline().strip() == b"go"
    deadline = time.monotonic() + 20
    while not (opus.exists() and opus.stat().st_size > 0) and time.monotonic() < deadline:
        time.sleep(0.1)
    proc.kill()
    proc.wait()
    time.sleep(3)
    size = opus.stat().st_size
    time.sleep(1.5)
    assert opus.stat().st_size == size
    opus.unlink()  # on Windows this fails while FFmpeg still has it open
