## Global Constraints

- **Shell:** Windows PowerShell 5.1 — never chain commands with `&&` or `||`; use `;` and check `$LASTEXITCODE`.
- **Frontend Node 24 PATH:** Prepend `(Resolve-Path backend\.venv\Scripts).Path` to `$env:PATH` before running `npm test` or `npm run build` inside `web/`.
- **Zero new external packages:** Do not add npm or Python dependencies (`wavesurfer.js`, external icon packs, etc.); use inline SVGs, HTML5 `<canvas>`, and Python stdlib `array` + `ffmpeg`.
- **Zero DB migrations:** `JobSummary` metrics must be read from existing `Job` columns (`duration_seconds`, `playback_relpath`, `metrics`).
- **Default Theme:** Light mode (`"light"`) when `localStorage.getItem("a2t_theme")` is absent; toggleable to `"dark"`.
- **Security & Git hygiene:** Preserve strict CSP (`default-src 'self'`, `media-src 'self' blob:`) and never commit `backend/.env`, `backend/data/`, `web/dist/`, `web/node_modules/`, `audios_prueba/`, `bash.exe.stackdump`, or `web/tsconfig.tsbuildinfo`.

---

### Task 1: Backend Audio Peaks (`peaks.json`), On-Demand `/peaks` Endpoint & Enriched `JobSummary`

**Files:**
- Create: `backend/app/pipeline/peaks.py`
- Modify: `backend/app/services/storage.py`
- Modify: `backend/app/worker/child.py`
- Modify: `backend/app/services/dedup.py`
- Modify: `backend/app/worker/supervisor.py`
- Modify: `backend/app/api/schemas.py`
- Modify: `backend/app/services/jobs.py`
- Modify: `backend/app/api/routes/jobs.py`
- Create: `backend/tests/unit/test_peaks.py`
- Modify: `backend/tests/integration/test_speaker_names_and_playback.py`

**Interfaces:**
- Produces:
  - `compute_audio_peaks(media_path: Path, peaks_per_second: int = 25, max_peaks: int = 18000) -> dict[str, Any]` returning `{"version": 1, "peaks_per_second": float, "duration_seconds": float, "peaks": list[float]}`
  - `write_peaks_json(path: Path, payload: dict[str, Any]) -> None` and `read_peaks_json(path: Path) -> dict[str, Any]`
  - `StorageService.job_peaks_path(job_id: str) -> Path`
  - `GET /api/v1/jobs/{job_id}/peaks` (`AudioPeaksResponse`)
  - `JobSummary` additional optional fields: `duration_seconds: float | None = None`, `has_playback: bool = False`, `word_count: int | None = None`, `speaker_count: int | None = None`, `rtf: float | None = None`, `processing_seconds: float | None = None`

- [ ] **Step 1: Write failing unit & integration tests for audio peaks and enriched `JobSummary`**

Create `backend/tests/unit/test_peaks.py`:

```python
from __future__ import annotations

import subprocess
from pathlib import Path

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
```

Extend `backend/tests/integration/test_speaker_names_and_playback.py` at the end of `test_speaker_names_metrics_and_default_playback_with_dedup`:

```python
        # 4. Audio peaks endpoint (precomputed, on-demand regeneration, and dedup copy)
        peaks_resp = client.get(f"/api/v1/jobs/{diar_job_id}/peaks", headers=headers)
        assert peaks_resp.status_code == 200
        peaks_data = peaks_resp.json()
        assert peaks_data["version"] == 1
        assert peaks_data["peaks_per_second"] > 0
        assert len(peaks_data["peaks"]) >= 10

        # Delete peaks.json on disk to simulate legacy job with playback.opus -> regenerated on demand
        peaks_file = app.state.storage.job_peaks_path(diar_job_id)
        assert peaks_file.exists()
        peaks_file.unlink()
        regen_resp = client.get(f"/api/v1/jobs/{diar_job_id}/peaks", headers=headers)
        assert regen_resp.status_code == 200
        assert peaks_file.exists()
        assert len(regen_resp.json()["peaks"]) == len(peaks_data["peaks"])

        # Deduplicated job also serves peaks
        dup_peaks = client.get(f"/api/v1/jobs/{dup_job_id}/peaks", headers=headers)
        assert dup_peaks.status_code == 200
        assert len(dup_peaks.json()["peaks"]) == len(peaks_data["peaks"])

        # 5. Enriched JobSummary in GET /api/v1/jobs includes duration and quick metrics
        jobs_list = client.get("/api/v1/jobs", headers=headers).json()["items"]
        by_id = {item["id"]: item for item in jobs_list}
        diar_summary = by_id[diar_job_id]
        assert diar_summary["has_playback"] is True
        assert diar_summary["duration_seconds"] is not None and diar_summary["duration_seconds"] > 1.0
        assert diar_summary["word_count"] >= 3
        assert diar_summary["speaker_count"] == 2
        assert diar_summary["rtf"] is not None
        assert diar_summary["processing_seconds"] is not None
```

- [ ] **Step 2: Run tests to confirm failure (RED)**

Run: `backend\.venv\Scripts\pytest.exe backend/tests/unit/test_peaks.py backend/tests/integration/test_speaker_names_and_playback.py -v`
Expected: FAIL (`ModuleNotFoundError: No module named 'app.pipeline.peaks'`).

- [ ] **Step 3: Implement `peaks.py`, storage helper, worker/dedup generation, `/peaks` endpoint, and `JobSummary` fields**

Create `backend/app/pipeline/peaks.py`:

```python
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
```

Modify `backend/app/services/storage.py` (add `job_peaks_path` right after `job_playback_path`):
```python
    def job_peaks_path(self, job_id: str) -> Path:
        path = self.job_dir(job_id) / "peaks.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path
```

Modify `backend/app/worker/child.py`:
- Import `compute_audio_peaks, write_peaks_json` from `app.pipeline.peaks`.
- Right after encoding `playback.opus` (`if payload.get("keep_playback_audio") and payload.get("playback_path") and work_wav.exists():`), if `playback_generated` is True, also compute and write `peaks.json` at `Path(payload["playback_path"]).with_name("peaks.json")` inside a `try / except Exception:` guard so peak extraction can never fail a completed transcription.

Modify `backend/app/services/dedup.py` (`copy_playback_if_available`) and `backend/app/worker/supervisor.py` (partial-reuse playback copy):
- Whenever `playback.opus` is copied from a source job to `new_job_id`, check if `src.with_name("peaks.json")` exists and copy it to `dst.with_name("peaks.json")` via `shutil.copy2`.

Modify `backend/app/api/schemas.py`:
- Add to `JobSummary`:
  ```python
    duration_seconds: float | None = None
    has_playback: bool = False
    word_count: int | None = None
    speaker_count: int | None = None
    rtf: float | None = None
    processing_seconds: float | None = None
  ```
- Note: remove the duplicate `duration_seconds: float | None = None` and `has_playback: bool = False` re-declarations from `JobDetail(JobSummary)` (or keep identical types) so `JobDetail` inherits them cleanly.
- Add `AudioPeaksResponse(BaseModel)`:
  ```python
  class AudioPeaksResponse(BaseModel):
      version: int = 1
      peaks_per_second: float
      duration_seconds: float
      peaks: list[float]
  ```

Modify `backend/app/services/jobs.py`:
- In `_extract_summary_config(job: Job)`:
  ```python
    metrics = job.metrics or {}
    stage_secs = metrics.get("stage_seconds")
    proc_sec: float | None = None
    if isinstance(stage_secs, dict) and stage_secs:
        proc_sec = round(sum(float(v) for v in stage_secs.values() if isinstance(v, (int, float))), 3)
  ```
  Include `"duration_seconds": job.duration_seconds`, `"has_playback": bool(job.playback_relpath)`, `"word_count": metrics.get("word_count")`, `"speaker_count": metrics.get("speaker_count")`, `"rtf": metrics.get("rtf")`, `"processing_seconds": proc_sec`.
- Update `job_to_detail` to avoid passing duplicate keyword arguments `duration_seconds` and `has_playback` since `**cfg` now supplies them.

Modify `backend/app/api/routes/jobs.py`:
- Import `AudioPeaksResponse` and `compute_audio_peaks, read_peaks_json, write_peaks_json`.
- Add `@router.get("/{job_id}/peaks", response_model=AudioPeaksResponse)` right after `stream_playback`:
  - Check `job = get_job_or_404(session, job_id, owner, settings)`.
  - `peaks_path = storage.job_peaks_path(job_id)`
  - If `peaks_path.is_file()`: return `AudioPeaksResponse.model_validate(read_peaks_json(peaks_path))`.
  - If not `job.playback_relpath`: raise `AppError("NOT_FOUND", f"Playback audio for job '{job_id}' is not available.", status_code=404)`.
  - `pb_path = storage.from_relpath(job.playback_relpath)`
  - If not `pb_path.is_file()`: raise `AppError("NOT_FOUND", f"Playback audio file for job '{job_id}' is missing.", status_code=404)`.
  - Compute `payload = compute_audio_peaks(pb_path, duration_hint=job.duration_seconds)`, persist `write_peaks_json(peaks_path, payload)`, and return `AudioPeaksResponse.model_validate(payload)`.

- [ ] **Step 4: Run backend tests to confirm GREEN**

Run: `backend\.venv\Scripts\pytest.exe backend/tests/unit/test_peaks.py backend/tests/integration/test_speaker_names_and_playback.py -v`
Expected: PASS (`2 passed`).

- [ ] **Step 5: Commit Task 1**

```powershell
git add backend/app/pipeline/peaks.py backend/app/services/storage.py backend/app/worker/child.py backend/app/services/dedup.py backend/app/worker/supervisor.py backend/app/api/schemas.py backend/app/services/jobs.py backend/app/api/routes/jobs.py backend/tests/unit/test_peaks.py backend/tests/integration/test_speaker_names_and_playback.py
git commit -m "feat(api,peaks): add streaming FFmpeg audio peaks endpoint and summary metrics on JobSummary"
```

---
