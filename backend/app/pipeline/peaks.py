from __future__ import annotations

import array
import json
import math
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

_SAMPLE_RATE = 8000


def compute_audio_peaks(
    media_path: Path,
    peaks_per_second: int = 25,
    max_peaks: int = 18000,
    duration_hint: float | None = None,
) -> dict[str, Any]:
    """Extract normalized [0..1] amplitude peaks by streaming 8 kHz s16le PCM from FFmpeg."""
    eff_pps = float(max(1, peaks_per_second))
    if duration_hint and duration_hint > 0 and (duration_hint * eff_pps) > max_peaks:
        eff_pps = max(1.0, round(max_peaks / duration_hint, 2))

    samples_per_window = max(1, int(round(_SAMPLE_RATE / eff_pps)))
    actual_pps = round(_SAMPLE_RATE / samples_per_window, 4)

    proc = subprocess.Popen(
        [
            "ffmpeg",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(media_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(_SAMPLE_RATE),
            "-f",
            "s16le",
            "-",
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    raw_maxima: list[int] = []
    cur_max = 0
    cur_count = 0
    total_samples = 0
    leftover = b""

    try:
        assert proc.stdout is not None
        while True:
            chunk = proc.stdout.read(65536)
            if not chunk:
                break
            buf = leftover + chunk
            usable_len = len(buf) - (len(buf) % 2)
            leftover = buf[usable_len:]
            if usable_len == 0:
                continue

            samples = array.array("h")
            samples.frombytes(buf[:usable_len])
            if sys.byteorder != "little":
                samples.byteswap()

            total_samples += len(samples)
            idx = 0
            n = len(samples)
            while idx < n:
                need = samples_per_window - cur_count
                take = min(need, n - idx)
                window_slice = samples[idx : idx + take]
                if window_slice:
                    hi = max(window_slice)
                    lo = -min(window_slice)
                    peak_val = hi if hi >= lo else lo
                    if peak_val > cur_max:
                        cur_max = peak_val
                cur_count += take
                idx += take
                if cur_count >= samples_per_window:
                    raw_maxima.append(cur_max)
                    cur_max = 0
                    cur_count = 0

        if cur_count > 0:
            raw_maxima.append(cur_max)

        stderr_bytes = proc.stderr.read() if proc.stderr else b""
        rc = proc.wait(timeout=120)
    finally:
        if proc.stdout:
            proc.stdout.close()
        if proc.stderr:
            proc.stderr.close()

    if rc != 0:
        err_msg = stderr_bytes.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg peak extraction failed (code {rc}): {err_msg}")

    if len(raw_maxima) > max_peaks:
        stride = math.ceil(len(raw_maxima) / max_peaks)
        raw_maxima = [
            max(raw_maxima[i : i + stride]) for i in range(0, len(raw_maxima), stride)
        ]
        actual_pps = round(actual_pps / stride, 4)

    global_peak = max(raw_maxima, default=0)
    scale = float(global_peak) if global_peak > 0 else 1.0
    normalized = [round(min(1.0, v / scale), 3) for v in raw_maxima]
    duration_seconds = round(total_samples / _SAMPLE_RATE, 3)

    return {
        "version": 1,
        "peaks_per_second": actual_pps,
        "duration_seconds": duration_seconds,
        "peaks": normalized,
    }


def write_peaks_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(".json.tmp")
    serialized = json.dumps(payload, separators=(",", ":")) + "\n"
    with tmp_path.open("w", encoding="utf-8") as fh:
        fh.write(serialized)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp_path, path)


def read_peaks_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))
