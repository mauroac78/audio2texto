from __future__ import annotations

import json
import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.worker.supervisor import WorkerSupervisor


def _make_video_bytes(tmp_path: Path) -> bytes:
    """24 s clip: red then blue (one scene cut at 12 s) with a sine audio track."""
    video = tmp_path / "cut.mp4"
    proc = subprocess.run(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "color=c=red:s=320x240:d=12:r=10",
            "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=12:r=10",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=24",
            "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
            "-map", "[v]", "-map", "2:a",
            "-c:v", "mpeg4", "-g", "10", "-c:a", "aac", "-shortest",
            str(video),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    return video.read_bytes()


def _settings(tmp_path: Path, **kw) -> Settings:
    return Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_video_frames_key_1234567890123456789",
        embedded_worker=False,
        asr_backend="fake",
        diarization_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base,small",
        **kw,
    )


def test_video_job_captures_frames_and_serves_them(tmp_path: Path) -> None:
    video_bytes = _make_video_bytes(tmp_path)
    settings = _settings(tmp_path)
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        r = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("clip.mp4", video_bytes, "video/mp4")},
            data={"options": json.dumps({"model_size": "tiny"})},
        )
        assert r.status_code == 202, r.text
        job_id = r.json()["id"]
        assert WorkerSupervisor(settings=settings, engine=app.state.engine).process_one() is True

        detail = client.get(f"/api/v1/jobs/{job_id}", headers=headers).json()
        assert detail["status"] == "completed", detail
        assert detail["media_type"] == "video"

        manifest = client.get(f"/api/v1/jobs/{job_id}/frames", headers=headers)
        assert manifest.status_code == 200
        frames = manifest.json()["frames"]
        # A tiny test clip: the 3% disk budget leaves room for the guaranteed single frame
        assert len(frames) == 1
        assert all("time" in f and "segment_id" in f for f in frames)

        img = client.get(f"/api/v1/jobs/{job_id}/frames/{frames[0]['index']}", headers=headers)
        assert img.status_code == 200
        assert img.headers["content-type"] == "image/webp"
        assert img.content[8:12] == b"WEBP"

        assert client.get(f"/api/v1/jobs/{job_id}/frames/999", headers=headers).status_code == 404
        assert client.get(f"/api/v1/jobs/{job_id}/frames", headers={}).status_code == 401


def test_audio_job_and_disabled_setting_return_empty_frame_list(tmp_path: Path) -> None:
    video_bytes = _make_video_bytes(tmp_path)
    settings = _settings(tmp_path, extract_video_frames=False)
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        r = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("clip.mp4", video_bytes, "video/mp4")},
            data={"options": json.dumps({"model_size": "tiny"})},
        )
        job_id = r.json()["id"]
        assert WorkerSupervisor(settings=settings, engine=app.state.engine).process_one() is True
        body = client.get(f"/api/v1/jobs/{job_id}/frames", headers=headers).json()
        assert body["frames"] == []
