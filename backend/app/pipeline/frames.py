"""Scene-change keyframe capture for video jobs.

Frames are a visual index of what was on screen while each segment was spoken. They are stored as
small WebP files plus a frames.json manifest that maps every frame to its transcript segment, so
the UI can show them next to the text and downstream tools (e.g. AI summaries) can consume them.

Disk budget: whichever comes first of `budget_ratio` (3%) of the source video size or `max_frames`.
"""
from __future__ import annotations

import json
import math
import os
import re
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Sequence

MIN_GAP_SECONDS = 10.0
MAX_GAP_SECONDS = 60.0
MAX_FRAMES = 120
BUDGET_RATIO = 0.03
EST_FRAME_BYTES = 50_000
SCENE_THRESHOLD = 0.3
FRAME_WIDTH = 640
WEBP_QUALITY = 75
PARALLEL_CAPTURES = 4

_PTS_RE = re.compile(r"pts_time:\s*([0-9]+(?:\.[0-9]+)?)")


def evenly_subsample(times: Sequence[float], count: int, duration: float) -> list[float]:
    """Pick `count` of the given times so they are spread evenly over [0, duration]."""
    ordered = sorted(times)
    if count <= 0:
        return []
    if len(ordered) <= count:
        return ordered
    used: set[int] = set()
    for k in range(count):
        target = duration * (k + 0.5) / count
        best = min(
            (i for i in range(len(ordered)) if i not in used),
            key=lambda i: abs(ordered[i] - target),
        )
        used.add(best)
    return [ordered[i] for i in sorted(used)]


def plan_frame_times(
    scene_times: Sequence[float],
    duration: float,
    video_bytes: int,
    *,
    min_gap: float = MIN_GAP_SECONDS,
    max_gap: float = MAX_GAP_SECONDS,
    max_frames: int = MAX_FRAMES,
    budget_ratio: float = BUDGET_RATIO,
    est_frame_bytes: int = EST_FRAME_BYTES,
) -> list[float]:
    if duration <= 0:
        return []
    first = round(min(1.0, duration / 2), 3)
    picked = [first]
    for t in sorted({round(float(t), 3) for t in scene_times if 0 <= t < duration}):
        if t - picked[-1] >= min_gap:
            picked.append(t)

    # A long static shot still gets a reference image every max_gap seconds
    filled: list[float] = []
    bounds = picked + [duration]
    for i, t in enumerate(picked):
        filled.append(t)
        gap = bounds[i + 1] - t
        if gap > max_gap:
            extra = math.ceil(gap / max_gap) - 1
            step = gap / (extra + 1)
            filled.extend(round(t + step * k, 3) for k in range(1, extra + 1))

    cap = max(1, min(max_frames, int(budget_ratio * video_bytes // max(1, est_frame_bytes))))
    return evenly_subsample(filled, cap, duration)


def assign_frames_to_segments(times: Sequence[float], segments: Sequence[Any]) -> list[dict[str, Any]]:
    """Map each time to the segment being spoken (or the last one that started before it)."""
    ordered = sorted(segments, key=lambda s: float(s.start))
    out: list[dict[str, Any]] = []
    for t in times:
        match = None
        for seg in ordered:
            if float(seg.start) <= t:
                match = seg
                if t < float(seg.end):
                    break
            else:
                break
        if match is None and ordered:
            match = ordered[0]
        out.append(
            {
                "time": round(float(t), 3),
                "segment_id": getattr(match, "id", None) if match is not None else None,
                "speaker": getattr(match, "speaker", None) if match is not None else None,
                "text": (getattr(match, "text", "") or "").strip() if match is not None else None,
            }
        )
    return out


def detect_scene_times(video: Path, duration: float, threshold: float = SCENE_THRESHOLD) -> list[float]:
    """Scene-cut timestamps, scanning keyframes only (fast; encoders place keyframes on cuts)."""
    proc = subprocess.run(
        [
            "ffmpeg", "-nostdin", "-hide_banner",
            "-skip_frame", "nokey",
            "-i", str(video),
            "-an", "-sn",
            "-vf", f"scale=320:-2,select='gt(scene,{threshold})',showinfo",
            "-f", "null", "-",
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        timeout=max(120.0, duration * 0.5),
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"FFmpeg scene detection failed (code {proc.returncode}): "
            + proc.stderr.decode("utf-8", errors="replace")[-400:]
        )
    text = proc.stderr.decode("utf-8", errors="replace")
    return [float(m.group(1)) for m in _PTS_RE.finditer(text)]


def _extract_one(video: Path, t: float, out: Path) -> bool:
    proc = subprocess.run(
        [
            "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-ss", f"{t:.3f}", "-i", str(video),
            "-frames:v", "1",
            "-vf", f"scale='min({FRAME_WIDTH},iw)':-2",
            "-c:v", "libwebp", "-quality", str(WEBP_QUALITY),
            "-y", str(out),
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=60,
        check=False,
    )
    return proc.returncode == 0 and out.is_file() and out.stat().st_size > 0


def write_frames_manifest(frames_dir: Path, manifest: dict[str, Any]) -> None:
    path = frames_dir / "frames.json"
    tmp = path.with_suffix(".json.tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        fh.write(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n")
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def read_frames_manifest(frames_dir: Path) -> dict[str, Any] | None:
    path = frames_dir / "frames.json"
    if not path.is_file():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def extract_video_frames(
    video: Path,
    frames_dir: Path,
    *,
    duration: float,
    video_bytes: int,
    segments: Sequence[Any],
) -> dict[str, Any]:
    if frames_dir.exists():
        shutil.rmtree(frames_dir, ignore_errors=True)
    frames_dir.mkdir(parents=True, exist_ok=True)

    times = plan_frame_times(detect_scene_times(video, duration), duration, video_bytes)

    outs = [frames_dir / f"frame_{i:04d}.webp" for i in range(len(times))]
    with ThreadPoolExecutor(max_workers=PARALLEL_CAPTURES) as pool:
        done = list(pool.map(lambda job: _extract_one(video, *job), zip(times, outs)))
    extracted: list[tuple[float, Path, int]] = [
        (t, out, out.stat().st_size) for t, out, ok in zip(times, outs, done) if ok
    ]

    # Real sizes vary: drop frames evenly if the actual total exceeds the byte budget
    budget = int(BUDGET_RATIO * video_bytes)
    total = sum(size for _, _, size in extracted)
    if extracted and total > budget:
        keep_n = max(1, int(budget // (total / len(extracted))))
        keep_times = set(evenly_subsample([t for t, _, _ in extracted], keep_n, duration))
        for t, path, _ in extracted:
            if t not in keep_times:
                path.unlink(missing_ok=True)
        extracted = [e for e in extracted if e[0] in keep_times]

    frames: list[dict[str, Any]] = []
    for idx, ((t, path, size), info) in enumerate(
        zip(extracted, assign_frames_to_segments([e[0] for e in extracted], segments))
    ):
        final = frames_dir / f"frame_{idx:04d}.webp"
        if path != final:
            os.replace(path, final)
        frames.append({"index": idx, "file": final.name, "bytes": size, **info})

    manifest = {
        "version": 1,
        "strategy": "scene_change",
        "settings": {
            "min_gap_seconds": MIN_GAP_SECONDS,
            "max_gap_seconds": MAX_GAP_SECONDS,
            "max_frames": MAX_FRAMES,
            "budget_ratio": BUDGET_RATIO,
            "width": FRAME_WIDTH,
            "format": "webp",
        },
        "duration_seconds": round(float(duration), 3),
        "total_bytes": sum(f["bytes"] for f in frames),
        "frames": frames,
    }
    write_frames_manifest(frames_dir, manifest)
    return manifest
