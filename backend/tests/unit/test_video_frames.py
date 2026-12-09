import json
import shutil
import subprocess
from types import SimpleNamespace

import pytest

from app.pipeline.frames import (
    assign_frames_to_segments,
    evenly_subsample,
    extract_video_frames,
    plan_frame_times,
)

BIG_VIDEO = 10**10  # budget never binds


def test_scene_changes_respect_min_gap_and_open_with_an_early_frame():
    times = plan_frame_times([3.0, 12.5, 14.0, 30.0], duration=40.0, video_bytes=BIG_VIDEO)
    # 1.0 opening frame; 3.0 too close; 12.5 ok; 14.0 too close to 12.5; 30.0 ok
    assert times == [1.0, 12.5, 30.0]


def test_long_static_stretches_are_filled_every_max_gap():
    times = plan_frame_times([], duration=200.0, video_bytes=BIG_VIDEO)
    assert times[0] == 1.0
    gaps = [b - a for a, b in zip(times, times[1:])]
    assert all(g <= 60.0 + 1e-6 for g in gaps)
    assert 200.0 - times[-1] <= 60.0 + 1e-6


def test_frame_count_capped_by_max_frames_and_spread_across_the_video():
    scenes = [i * 10.5 for i in range(1, 400)]  # ~4200s video with a cut every 10.5s
    times = plan_frame_times(scenes, duration=4200.0, video_bytes=BIG_VIDEO)
    assert len(times) == 120
    assert times == sorted(times)
    assert times[0] < 4200 * 0.05 and times[-1] > 4200 * 0.95  # evenly spread, not front-loaded


def test_frame_count_capped_by_three_percent_of_video_size():
    scenes = [i * 11.0 for i in range(1, 100)]
    # 3% of 5 MB = 150 KB -> 3 frames at ~50 KB each
    times = plan_frame_times(scenes, duration=1100.0, video_bytes=5_000_000)
    assert len(times) == 3


def test_evenly_subsample_keeps_order_and_size():
    picked = evenly_subsample([float(i) for i in range(100)], 4, duration=100.0)
    assert len(picked) == 4 and picked == sorted(picked)
    assert picked[0] < 25 <= picked[1] < 50 <= picked[2] < 75 <= picked[3]


def test_frames_are_assigned_to_the_segment_being_spoken():
    segs = [
        SimpleNamespace(id=0, start=0.0, end=5.0, speaker="SPEAKER_00", text=" Hola "),
        SimpleNamespace(id=1, start=8.0, end=12.0, speaker="SPEAKER_01", text="Chau"),
    ]
    out = assign_frames_to_segments([1.0, 6.5, 9.0, 20.0], segs)
    assert [o["segment_id"] for o in out] == [0, 0, 1, 1]  # gaps map to the previous segment
    assert out[0]["speaker"] == "SPEAKER_00" and out[0]["text"] == "Hola"
    assert assign_frames_to_segments([1.0], [])[0]["segment_id"] is None


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
def test_extract_video_frames_end_to_end(tmp_path):
    video = tmp_path / "cuts.mp4"
    subprocess.run(
        [
            "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "color=c=red:s=320x240:d=12:r=10",
            "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=12:r=10",
            "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]",
            "-c:v", "mpeg4", "-g", "10", "-y", str(video),
        ],
        check=True,
        timeout=60,
    )
    segs = [SimpleNamespace(id=7, start=0.0, end=24.0, speaker=None, text="todo")]
    frames_dir = tmp_path / "frames"
    manifest = extract_video_frames(
        video, frames_dir, duration=24.0, video_bytes=BIG_VIDEO, segments=segs
    )

    assert len(manifest["frames"]) >= 2  # opening frame + the red->blue cut
    on_disk = json.loads((frames_dir / "frames.json").read_text(encoding="utf-8"))
    assert on_disk == manifest
    for fr in manifest["frames"]:
        img = frames_dir / fr["file"]
        assert img.is_file() and img.stat().st_size == fr["bytes"] > 0
        assert img.read_bytes()[8:12] == b"WEBP"
        assert fr["segment_id"] == 7
    assert manifest["total_bytes"] == sum(f["bytes"] for f in manifest["frames"])
