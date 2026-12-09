# Audio2text UI Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign the Audio2text web application with a custom SVG brand logo, Light-first theme with Dark Mode toggle, collapsible left sidebar, full-width row-based Jobs Administrator dashboard with inline config/metrics, and a Transcript Editor featuring per-speaker colored karaoke highlighting, customizable speaker names, centered playback transport, and a multi-track per-speaker `<canvas>` audio histogram timeline backed by `peaks.json`.

**Architecture:** Additive backend extensions compute normalized amplitude peaks via streaming 8 kHz mono `ffmpeg` PCM (`peaks.json`, generated in the worker child and on demand at `GET /api/v1/jobs/{id}/peaks` for legacy jobs) and expose summary metrics directly in `JobSummary` without database schema changes. The React 18 + Tailwind frontend enables `darkMode: "class"` (defaulting to `"light"`), centralizes per-speaker color tokens and timeline geometry in pure unit-tested modules, and splits the UI into three focused views (`JobsDashboardView`, `TranscriptEditorView` with `SpeakerDrawer` + `ExportMenu` + `MultiTrackTimeline`, and `UploadPanel`) framed by `Sidebar` and `BrandLogo`.

**Tech Stack:** Python 3.11, FastAPI, Pydantic v2, FFmpeg (`s16le` streaming via stdlib `array`), React 18, TypeScript 5.6, Tailwind CSS 3.4 (`darkMode: "class"`), `@tanstack/react-virtual`, HTML5 `<canvas>`, Vitest, Pytest.

**Spec:** `docs/superpowers/specs/2026-12-09-ui-redesign-design.md`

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

### Task 2: Frontend Theme System, Speaker Color Palette, Multi-Track Timeline Math & API Client

**Files:**
- Modify: `web/tailwind.config.js`
- Modify: `web/index.html`
- Modify: `web/src/api/client.ts`
- Create: `web/src/lib/theme.ts`
- Create: `web/src/lib/speakerColors.ts`
- Create: `web/src/lib/timeline.ts`
- Create: `web/src/lib/__tests__/theme.test.ts`
- Create: `web/src/lib/__tests__/speakerColors.test.ts`
- Create: `web/src/lib/__tests__/timeline.test.ts`

**Interfaces:**
- Consumes: `GET /api/v1/jobs/{job_id}/peaks`, enriched `JobSummary` from Task 1.
- Produces:
  - `AudioPeaksPayload`, `Audio2TextClient.getJobPeaks(jobId: string): Promise<AudioPeaksPayload>`, enriched `JobSummary` TypeScript interface.
  - `ThemeMode = "light" | "dark"`, `getInitialTheme()`, `applyTheme(mode: ThemeMode)`, `toggleThemeMode(current: ThemeMode): ThemeMode`.
  - `SpeakerPalette`, `getSpeakerPalette(speakerId: string | null): SpeakerPalette`.
  - `TimelineTrack`, `chooseRulerStepSeconds(pxPerSecond: number): number`, `timeToPx(sec: number, pxPerSec: number): number`, `pxToTime(px: number, pxPerSec: number, duration: number): number`, `slicePeaksForInterval(peaks: number[], peaksPerSecond: number, startSec: number, endSec: number, targetBars: number): number[]`, `buildTimelineTracks(segments: SegmentItem[], speakers: SpeakerInfo[], speakerNames?: Record<string, string>): TimelineTrack[]`.

- [ ] **Step 1: Write failing Vitest unit tests for theme, speaker palettes, and timeline math**

Create `web/src/lib/__tests__/theme.test.ts`:
```ts
import { beforeEach, describe, expect, it } from "vitest";
import { applyTheme, getInitialTheme, THEME_STORAGE_KEY, toggleThemeMode } from "../theme";

describe("theme helpers", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove("dark");
  });

  it("defaults to light mode when no preference is stored", () => {
    expect(getInitialTheme()).toBe("light");
  });

  it("applies and toggles dark class on documentElement and persists choice", () => {
    applyTheme("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(getInitialTheme()).toBe("dark");

    const next = toggleThemeMode("dark");
    expect(next).toBe("light");
    applyTheme(next);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });
});
```

Create `web/src/lib/__tests__/speakerColors.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { getSpeakerPalette } from "../speakerColors";

describe("getSpeakerPalette", () => {
  it("assigns distinct deterministic palettes to SPEAKER_00, SPEAKER_01, SPEAKER_02", () => {
    const p0 = getSpeakerPalette("SPEAKER_00");
    const p1 = getSpeakerPalette("SPEAKER_01");
    const p2 = getSpeakerPalette("SPEAKER_02");
    expect(p0.borderHex).not.toBe(p1.borderHex);
    expect(p1.borderHex).not.toBe(p2.borderHex);
    expect(getSpeakerPalette("SPEAKER_00").key).toBe(p0.key);
  });

  it("returns neutral indigo palette when speakerId is null", () => {
    const neutral = getSpeakerPalette(null);
    expect(neutral.key).toBe("indigo");
    expect(neutral.activeWordClass).toContain("bg-indigo-");
  });
});
```

Create `web/src/lib/__tests__/timeline.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import {
  buildTimelineTracks,
  chooseRulerStepSeconds,
  pxToTime,
  slicePeaksForInterval,
  timeToPx,
} from "../timeline";

describe("timeline geometry & peak slicing", () => {
  it("converts between seconds and pixels and clamps pxToTime to [0, duration]", () => {
    expect(timeToPx(10, 40)).toBe(400);
    expect(pxToTime(200, 40, 60)).toBe(5);
    expect(pxToTime(-50, 40, 60)).toBe(0);
    expect(pxToTime(9999, 40, 60)).toBe(60);
  });

  it("picks human-readable ruler tick intervals according to zoom level", () => {
    expect(chooseRulerStepSeconds(150)).toBe(1);
    expect(chooseRulerStepSeconds(30)).toBe(5);
    expect(chooseRulerStepSeconds(3)).toBe(30);
  });

  it("slices and downsamples peaks accurately for a time interval", () => {
    const peaks = [0.1, 0.2, 0.8, 0.9, 0.4, 0.3, 0.05, 0.05, 0.6, 0.7];
    // 2 peaks/sec -> [1.0s, 3.0s] spans indices 2..6 -> [0.8, 0.9, 0.4, 0.3]
    const bars = slicePeaksForInterval(peaks, 2, 1.0, 3.0, 2);
    expect(bars).toEqual([0.9, 0.4]);
  });

  it("builds one track per diarized speaker or a single Audio track when undiarized", () => {
    const diarTracks = buildTimelineTracks(
      [
        { id: 0, source_segment_id: 0, start: 0, end: 2, speaker: "SPEAKER_00", text: "Hola", translated_text: null, flags: [] },
        { id: 1, source_segment_id: 1, start: 2, end: 5, speaker: "SPEAKER_01", text: "Buenas", translated_text: null, flags: [] },
      ],
      [
        { id: "SPEAKER_00", total_speech_seconds: 2 },
        { id: "SPEAKER_01", total_speech_seconds: 3 },
      ],
      { SPEAKER_00: "Ana" }
    );
    expect(diarTracks).toHaveLength(2);
    expect(diarTracks[0].label).toBe("Ana");
    expect(diarTracks[0].segments).toHaveLength(1);
    expect(diarTracks[1].label).toBe("SPEAKER_01");

    const monoTracks = buildTimelineTracks(
      [{ id: 0, source_segment_id: 0, start: 0, end: 4, speaker: null, text: "Texto", translated_text: null, flags: [] }],
      []
    );
    expect(monoTracks).toHaveLength(1);
    expect(monoTracks[0].id).toBe("__audio__");
    expect(monoTracks[0].label).toBe("Audio");
  });
});
```

- [ ] **Step 2: Run Vitest to confirm failure (RED)**

Run: `$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npm test; $rc=$LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }`
Expected: FAIL (`Cannot find module '../theme'`, `'../speakerColors'`, `'../timeline'`).

- [ ] **Step 3: Configure Tailwind `darkMode: 'class'`, update `index.html` & `client.ts`, and implement `theme.ts`, `speakerColors.ts`, `timeline.ts`**

Update `web/tailwind.config.js`:
```js
/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {},
  },
  plugins: [],
};
```

Update `web/index.html` body class:
```html
  <body class="bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 antialiased selection:bg-indigo-200 dark:selection:bg-indigo-500/40">
```

Update `web/src/api/client.ts`:
- Add optional fields to `JobSummary`:
  ```ts
  duration_seconds?: number | null;
  has_playback?: boolean;
  word_count?: number | null;
  speaker_count?: number | null;
  rtf?: number | null;
  processing_seconds?: number | null;
  ```
- Add `AudioPeaksPayload`:
  ```ts
  export interface AudioPeaksPayload {
    version: number;
    peaks_per_second: number;
    duration_seconds: number;
    peaks: number[];
  }
  ```
- Add method on `Audio2TextClient`:
  ```ts
  getJobPeaks(jobId: string): Promise<AudioPeaksPayload> {
    return this.request(`/jobs/${jobId}/peaks`);
  }
  ```

Create `web/src/lib/theme.ts`:
```ts
export type ThemeMode = "light" | "dark";

export const THEME_STORAGE_KEY = "a2t_theme";

export function getInitialTheme(): ThemeMode {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "dark" || stored === "light") {
      return stored;
    }
  } catch {
    // Ignore storage read errors
  }
  return "light";
}

export function applyTheme(mode: ThemeMode): void {
  const root = document.documentElement;
  if (mode === "dark") {
    root.classList.add("dark");
  } else {
    root.classList.remove("dark");
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore storage write errors
  }
}

export function toggleThemeMode(current: ThemeMode): ThemeMode {
  return current === "light" ? "dark" : "light";
}
```

Create `web/src/lib/speakerColors.ts`:
```ts
export interface SpeakerPalette {
  key: string;
  borderHex: string;
  barPlayedHex: string;
  barUpcomingHex: string;
  capsuleBgLightHex: string;
  capsuleBgDarkHex: string;
  dotClass: string;
  textClass: string;
  badgeClass: string;
  spokenWordClass: string;
  activeWordClass: string;
}

const PALETTES: SpeakerPalette[] = [
  {
    key: "rose",
    borderHex: "#F43F5E",
    barPlayedHex: "#E11D48",
    barUpcomingHex: "#FDA4AF",
    capsuleBgLightHex: "rgba(255, 228, 230, 0.72)",
    capsuleBgDarkHex: "rgba(244, 63, 94, 0.16)",
    dotClass: "bg-rose-500",
    textClass: "text-rose-600 dark:text-rose-300",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-200 dark:border-rose-500/30",
    spokenWordClass: "rounded-sm bg-rose-100/90 text-slate-900 dark:bg-rose-500/25 dark:text-rose-100",
    activeWordClass: "inline-block rounded bg-rose-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-rose-400 dark:text-slate-950",
  },
  {
    key: "indigo",
    borderHex: "#6366F1",
    barPlayedHex: "#4F46E5",
    barUpcomingHex: "#A5B4FC",
    capsuleBgLightHex: "rgba(224, 231, 255, 0.75)",
    capsuleBgDarkHex: "rgba(99, 102, 241, 0.18)",
    dotClass: "bg-indigo-500",
    textClass: "text-indigo-600 dark:text-indigo-300",
    badgeClass: "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-200 dark:border-indigo-500/30",
    spokenWordClass: "rounded-sm bg-indigo-100/90 text-slate-900 dark:bg-indigo-500/25 dark:text-indigo-100",
    activeWordClass: "inline-block rounded bg-indigo-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-indigo-400 dark:text-slate-950",
  },
  {
    key: "emerald",
    borderHex: "#10B981",
    barPlayedHex: "#059669",
    barUpcomingHex: "#6EE7B7",
    capsuleBgLightHex: "rgba(209, 250, 229, 0.75)",
    capsuleBgDarkHex: "rgba(16, 185, 129, 0.16)",
    dotClass: "bg-emerald-500",
    textClass: "text-emerald-600 dark:text-emerald-300",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-200 dark:border-emerald-500/30",
    spokenWordClass: "rounded-sm bg-emerald-100/90 text-slate-900 dark:bg-emerald-500/25 dark:text-emerald-100",
    activeWordClass: "inline-block rounded bg-emerald-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-emerald-400 dark:text-slate-950",
  },
  {
    key: "amber",
    borderHex: "#F59E0B",
    barPlayedHex: "#D97706",
    barUpcomingHex: "#FCD34D",
    capsuleBgLightHex: "rgba(254, 243, 199, 0.78)",
    capsuleBgDarkHex: "rgba(245, 158, 11, 0.16)",
    dotClass: "bg-amber-500",
    textClass: "text-amber-600 dark:text-amber-300",
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-200 dark:border-amber-500/30",
    spokenWordClass: "rounded-sm bg-amber-100/95 text-slate-900 dark:bg-amber-500/25 dark:text-amber-100",
    activeWordClass: "inline-block rounded bg-amber-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-amber-400 dark:text-slate-950",
  },
  {
    key: "violet",
    borderHex: "#8B5CF6",
    barPlayedHex: "#7C3AED",
    barUpcomingHex: "#C4B5FD",
    capsuleBgLightHex: "rgba(237, 233, 254, 0.78)",
    capsuleBgDarkHex: "rgba(139, 92, 246, 0.18)",
    dotClass: "bg-violet-500",
    textClass: "text-violet-600 dark:text-violet-300",
    badgeClass: "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/15 dark:text-violet-200 dark:border-violet-500/30",
    spokenWordClass: "rounded-sm bg-violet-100/90 text-slate-900 dark:bg-violet-500/25 dark:text-violet-100",
    activeWordClass: "inline-block rounded bg-violet-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-violet-400 dark:text-slate-950",
  },
  {
    key: "cyan",
    borderHex: "#06B6D4",
    barPlayedHex: "#0891B2",
    barUpcomingHex: "#67E8F9",
    capsuleBgLightHex: "rgba(207, 250, 254, 0.78)",
    capsuleBgDarkHex: "rgba(6, 182, 212, 0.16)",
    dotClass: "bg-cyan-500",
    textClass: "text-cyan-600 dark:text-cyan-300",
    badgeClass: "bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-500/15 dark:text-cyan-200 dark:border-cyan-500/30",
    spokenWordClass: "rounded-sm bg-cyan-100/90 text-slate-900 dark:bg-cyan-500/25 dark:text-cyan-100",
    activeWordClass: "inline-block rounded bg-cyan-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-cyan-400 dark:text-slate-950",
  },
];

export function getSpeakerPalette(speakerId: string | null | undefined): SpeakerPalette {
  if (!speakerId) {
    return PALETTES[1]; // Neutral indigo when non-diarized
  }
  const match = speakerId.match(/(\d+)$/);
  let idx = 0;
  if (match) {
    idx = Number(match[1]);
  } else {
    for (let i = 0; i < speakerId.length; i += 1) {
      idx = (idx * 31 + speakerId.charCodeAt(i)) >>> 0;
    }
  }
  return PALETTES[idx % PALETTES.length];
}
```

Create `web/src/lib/timeline.ts`:
```ts
import { SegmentItem, SpeakerInfo } from "../api/client";
import { getSpeakerPalette, SpeakerPalette } from "./speakerColors";

export interface TimelineTrack {
  id: string;
  speakerId: string | null;
  label: string;
  speechSeconds: number;
  palette: SpeakerPalette;
  segments: SegmentItem[];
}

export function timeToPx(seconds: number, pxPerSecond: number): number {
  return Math.max(0, seconds * pxPerSecond);
}

export function pxToTime(px: number, pxPerSecond: number, durationSeconds: number): number {
  if (pxPerSecond <= 0 || durationSeconds <= 0) return 0;
  return Math.max(0, Math.min(durationSeconds, px / pxPerSecond));
}

export function chooseRulerStepSeconds(pxPerSecond: number): number {
  const candidates = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const minSpacingPx = 75;
  for (const step of candidates) {
    if (step * pxPerSecond >= minSpacingPx) {
      return step;
    }
  }
  return 600;
}

export function slicePeaksForInterval(
  peaks: number[],
  peaksPerSecond: number,
  startSec: number,
  endSec: number,
  targetBars: number
): number[] {
  const count = Math.max(1, Math.floor(targetBars));
  if (peaks.length === 0 || peaksPerSecond <= 0 || endSec <= startSec) {
    return new Array<number>(count).fill(0.35);
  }
  const startIdx = Math.max(0, Math.floor(startSec * peaksPerSecond));
  const endIdx = Math.min(peaks.length, Math.max(startIdx + 1, Math.ceil(endSec * peaksPerSecond)));
  const slice = peaks.slice(startIdx, endIdx);
  if (slice.length === 0) {
    return new Array<number>(count).fill(0.25);
  }

  const out: number[] = [];
  for (let b = 0; b < count; b += 1) {
    const from = Math.floor((b * slice.length) / count);
    const to = Math.max(from + 1, Math.floor(((b + 1) * slice.length) / count));
    let maxVal = 0;
    for (let j = from; j < to && j < slice.length; j += 1) {
      if (slice[j] > maxVal) maxVal = slice[j];
    }
    out.push(Math.round(maxVal * 1000) / 1000);
  }
  return out;
}

export function buildTimelineTracks(
  segments: SegmentItem[],
  speakers: SpeakerInfo[],
  speakerNames?: Record<string, string>
): TimelineTrack[] {
  const segBySpeaker = new Map<string, SegmentItem[]>();
  for (const seg of segments) {
    if (!seg.speaker) continue;
    const list = segBySpeaker.get(seg.speaker) || [];
    list.push(seg);
    segBySpeaker.set(seg.speaker, list);
  }

  const speakerIds = speakers.length > 0
    ? speakers.map((s) => s.id)
    : Array.from(segBySpeaker.keys());

  if (speakerIds.length === 0) {
    const totalDur = segments.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0);
    return [
      {
        id: "__audio__",
        speakerId: null,
        label: "Audio",
        speechSeconds: totalDur,
        palette: getSpeakerPalette(null),
        segments,
      },
    ];
  }

  return speakerIds.map((spkId) => {
    const meta = speakers.find((s) => s.id === spkId);
    const spkSegs = segBySpeaker.get(spkId) || [];
    const custom = speakerNames?.[spkId]?.trim() || meta?.name?.trim();
    const speechSeconds =
      meta?.total_speech_seconds ??
      spkSegs.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0);
    return {
      id: spkId,
      speakerId: spkId,
      label: custom || spkId,
      speechSeconds,
      palette: getSpeakerPalette(spkId),
      segments: spkSegs,
    };
  });
}
```

- [ ] **Step 4: Run Vitest to confirm GREEN**

Run: `$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npm test; $rc=$LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }`
Expected: PASS (`7 test files passed`).

- [ ] **Step 5: Commit Task 2**

```powershell
git add web/tailwind.config.js web/index.html web/src/api/client.ts web/src/lib/theme.ts web/src/lib/speakerColors.ts web/src/lib/timeline.ts web/src/lib/__tests__/theme.test.ts web/src/lib/__tests__/speakerColors.test.ts web/src/lib/__tests__/timeline.test.ts
git commit -m "feat(web): add light/dark theme helpers, speaker palettes, timeline math, and peaks API client"
```

---

### Task 3: Brand Logo, Left Sidebar, LoginView & Light/Dark Adaptation of UploadPanel & MetricsModal

**Files:**
- Create: `web/src/components/BrandLogo.tsx`
- Create: `web/src/components/Sidebar.tsx`
- Modify: `web/src/components/LoginView.tsx`
- Modify: `web/src/components/UploadPanel.tsx`
- Modify: `web/src/components/MetricsModal.tsx`

**Interfaces:**
- Consumes: `ThemeMode` from `web/src/lib/theme.ts`, `getSpeakerPalette` from `web/src/lib/speakerColors.ts`, `SystemStatus` from `web/src/api/client.ts`.
- Produces:
  - `BrandLogo` (`{ compact?: boolean; subtitle?: string | null }`)
  - `AppView = "jobs" | "editor" | "upload"`
  - `Sidebar` (`{ activeView: AppView; onNavigate: (v: AppView) => void; collapsed: boolean; onToggleCollapse: () => void; hasSelectedJob: boolean; activeJobsCount: number; totalJobsCount: number; theme: ThemeMode; onToggleTheme: () => void; systemStatus: SystemStatus | null; onOpenLicenses: () => void; onLogout: () => void }`)
  - Light/Dark-themed `LoginView` (`{ onLogin: (key: string, label: string) => void; theme: ThemeMode; onToggleTheme: () => void }`), `UploadPanel`, and `MetricsModal`.

- [ ] **Step 1: Create `BrandLogo.tsx` and `Sidebar.tsx`**

Create `web/src/components/BrandLogo.tsx` with the SVG Audio2text soundwave→text mark in an indigo-to-violet rounded square (`36×36 px`), rendering wordmark **Audio2text** and optional hardware subtitle when `!compact`.

Create `web/src/components/Sidebar.tsx`:
- Top header with `<BrandLogo compact={collapsed} subtitle={systemStatus ? `${systemStatus.device} · ${systemStatus.compute_type}` : null} />` and collapse/expand button.
- Prominent **`+ Nueva transcripción`** card button (`border border-slate-200 bg-white shadow-sm hover:border-indigo-400 dark:border-slate-800 dark:bg-slate-900`, matching Reference Image 2's `Datasets +` card).
- Navigation items:
  - **`Editor`** (disabled with tooltip if `!hasSelectedJob`; active state `bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200`).
  - **`Jobs`** (displays pill badge with `activeJobsCount > 0 ? activeJobsCount : totalJobsCount`, plus pulsing indigo dot when `activeJobsCount > 0`).
- Bottom utilities:
  - Theme toggle (**`Modo oscuro`** / **`Modo claro`** with Sun/Moon SVG).
  - **`Licencias y servidor`** button.
  - **`Cerrar sesión`** button.

- [ ] **Step 2: Adapt `LoginView.tsx`, `UploadPanel.tsx`, and `MetricsModal.tsx` to Light-first + Dark Mode**

Update `web/src/components/LoginView.tsx`:
- Add `theme` and `onToggleTheme` props, render `BrandLogo` at top-left of the login card and a top-right Sun/Moon theme toggle button, and apply clean Light/Dark classes (`bg-slate-50 dark:bg-slate-950`, card `bg-white border-slate-200 shadow-xl dark:bg-slate-900 dark:border-slate-800`, primary button `bg-slate-900 text-white hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500`).

Update `web/src/components/UploadPanel.tsx` and `web/src/components/MetricsModal.tsx`:
- Replace dark-only surface/border/text classes with paired Light-default + `dark:` classes (`bg-white border-slate-200 text-slate-900 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-100`, inputs `bg-white border-slate-300 text-slate-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-100`).
- In `MetricsModal.tsx`, display each speaker's colored dot using `getSpeakerPalette(spk.id).dotClass`.

- [ ] **Step 3: Verify TypeScript compilation check**

Run: `$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npx tsc --noEmit; $rc=$LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }`
Expected: Note if `App.tsx` needs the new `LoginView` props (`theme`, `onToggleTheme`), pass temporary defaults or verify in Task 5; better yet, make `theme?: ThemeMode` and `onToggleTheme?: () => void` optional on `LoginViewProps` so `npx tsc --noEmit` passes 100% cleanly right now in Task 3!

- [ ] **Step 4: Commit Task 3**

```powershell
git add web/src/components/BrandLogo.tsx web/src/components/Sidebar.tsx web/src/components/LoginView.tsx web/src/components/UploadPanel.tsx web/src/components/MetricsModal.tsx
git commit -m "feat(ui): add BrandLogo, collapsible Sidebar, and light/dark theming for Login, Upload, and Metrics"
```

---

### Task 4: Jobs Administrator Dashboard (`JobsDashboardView.tsx` — Reference Image 2)

**Files:**
- Create: `web/src/components/JobsDashboardView.tsx`

**Interfaces:**
- Consumes: `Audio2TextClient`, `JobSummary` from `web/src/api/client.ts`.
- Produces:
  - `JobsDashboardView` (`{ client: Audio2TextClient; selectedJobId: string | null; onOpenJobInEditor: (jobId: string) => void; onOpenMetrics: (jobId: string) => void; onNewTranscription: () => void; onCountsChange?: (counts: { total: number; active: number }) => void; refreshSignal: number }`)

- [ ] **Step 1: Implement `JobsDashboardView.tsx` matching Reference Image 2**

Build `web/src/components/JobsDashboardView.tsx`:
- Top header:
  - Title **`Jobs`** + muted subtitle `— viendo ${jobs.length} de ${total} trabajos`
  - Right actions: **`Actualizar`** button + **`+ Nueva transcripción`** primary button (`bg-slate-900 text-white dark:bg-indigo-600`).
- Filter bar (**`Opciones de filtro`**):
  - Search input (`Buscar por nombre de archivo...`)
  - Status pills: `Todos`, `En curso` (filters active), `Completados`, `Fallidos`, `Cancelados`.
- Column header row (`hidden lg:grid lg:grid-cols-12` uppercase tracking-wider `text-[11px] font-semibold text-indigo-600/80 dark:text-indigo-300/80`):
  - `ARCHIVO` (3 cols) · `CONFIGURACIÓN` (3 cols) · `MÉTRICAS` (2 cols) · `CREADO` (1 col) · `ESTADO / PROGRESO` (2 cols) · `ACCIONES` (1 col).
- Full-width floating row cards (`rounded-xl border border-slate-200/90 bg-white px-4 py-3.5 shadow-sm transition hover:border-indigo-400 hover:shadow-md dark:border-slate-800 dark:bg-slate-900/90 dark:hover:border-indigo-500/60`):
  - Clicking anywhere on the row calls `onOpenJobInEditor(job.id)`.
  - Column 1 (Archivo): `▶` play/open icon + bold filename + media type (`audio`/`video`) + formatted `duration_seconds` (`04:19`).
  - Column 2 (Configuración): compact chips for `modelo: ${job.model_size}`, `idioma: ${job.detected_language || job.requested_language || "auto"}`, `${job.device}·${job.compute_type}`, `hablantes` (if `enable_diarization`), `→ ${job.translate_to}` (if `translate_to`).
  - Column 3 (Métricas): `${job.word_count.toLocaleString()} pal.` (when present), `${job.speaker_count} habl.` (when `> 0`), and `${job.processing_seconds.toFixed(1)}s · RTF ${job.rtf}` (when present; shows current `stage` while running).
  - Column 4 (Creado): formatted date & time.
  - Column 5 (Estado + Progreso): status label (`Completado`, `Procesando`, `En cola`, `Fallido`, `Cancelado`) + horizontal rounded progress bar (`h-2 rounded-full bg-slate-100 dark:bg-slate-800` with `bg-indigo-500` fill, `bg-rose-500` on failed) + `${job.progress_pct}%` right-aligned (matching Reference Image 2).
  - Column 6 (Acciones, `e.stopPropagation()`): `Métricas` button (on completed), `Cancelar` (on active), `Reintentar` (on failed/cancelled), `Eliminar` (on terminal).
- Preserves automatic 2s background polling (`10s` when `document.hidden`) whenever active jobs exist and notifies parent via `onCountsChange`.

- [ ] **Step 2: Verify TypeScript compilation**

Run: `$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npx tsc --noEmit; $rc=$LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }`
Expected: PASS (0 errors).

- [ ] **Step 3: Commit Task 4**

```powershell
git add web/src/components/JobsDashboardView.tsx
git commit -m "feat(ui): add full-width row JobsDashboardView with config badges, metrics, and progress bars"
```

---

### Task 5: Transcript Editor (Speaker Drawer, Colored Karaoke, Export Menu, Multi-Track Canvas Timeline) & App Shell Wiring

**Files:**
- Create: `web/src/components/SpeakerDrawer.tsx`
- Create: `web/src/components/ExportMenu.tsx`
- Create: `web/src/components/MultiTrackTimeline.tsx`
- Create: `web/src/components/TranscriptEditorView.tsx`
- Modify: `web/src/App.tsx`
- Remove obsolete components superseded by the redesign: `web/src/components/JobList.tsx`, `web/src/components/JobDetailView.tsx`, `web/src/components/AudioPlayer.tsx`

**Interfaces:**
- Consumes: `getSpeakerPalette` (`speakerColors.ts`), `buildTimelineTracks`, `chooseRulerStepSeconds`, `pxToTime`, `slicePeaksForInterval`, `timeToPx` (`timeline.ts`), `computeContainerScrollTarget`, `findActiveKaraokePosition`, `getWordKaraokeState` (`karaoke.ts`), `resolveSpeakerDisplayName` (`metrics.ts`), `AudioPeaksPayload` & `Audio2TextClient` (`client.ts`).
- Produces: Complete redesigned SPA built into `web/dist`.

- [ ] **Step 1: Create `SpeakerDrawer.tsx` and `ExportMenu.tsx`**

Create `web/src/components/SpeakerDrawer.tsx`:
- Collapsible left drawer (`w-72 shrink-0 border-r border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/60`) inside the Editor.
- **Search section:** instant search input filtering/highlighting transcript matches with clear button.
- **Speakers section:** lists each speaker in `result.speakers` with their colored circle (`getSpeakerPalette(spk.id).dotClass`), speech time (`formatTs(spk.total_speech_seconds)`), and text input (`maxLength={80}`, `placeholder="Ej: Entrevistador, Ana..."`, supporting `focusedSpeakerId` auto-focus when the user clicks a speaker's name directly in the transcript or timeline!). **`Guardar nombres`** button persists via `client.updateSpeakerNames(jobId, draft)` and updates `result` immediately. If the job has no diarized speakers, displays a helpful note.

Create `web/src/components/ExportMenu.tsx`:
- High-contrast **`Exportar ▾`** primary button (`bg-slate-900 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200`, matching Reference Image 1's top-right `Export` button).
- Opens a clean popover menu with:
  - Variant toggle (`Original` / `Traducido`, when translation exists)
  - Checkbox `Incluir nombres de hablantes` (when speakers exist)
  - Format download buttons (`.TXT`, `.SRT`, `.VTT`, `.JSON` highlighting `preferredExportFormat`)
  - **`Copiar texto al portapapeles`** button with `"¡Copiado!"` feedback.

- [ ] **Step 2: Create `MultiTrackTimeline.tsx` (Transport Bar + Multi-Speaker `<canvas>` Histogram)**

Create `web/src/components/MultiTrackTimeline.tsx`:
- Hidden `<audio ref={audioRef} src={playbackUrl} preload="auto" />` with 60fps `requestAnimationFrame` clock sync while playing and imperative `seekRequest` handling.
- **Centered Transport Bar** (matching Reference Image 1):
  - Left: **`Seguir texto`** toggle pill.
  - Center: playback speed (`0.75x..2.0x`), skip back (`⏮ 5s`), circular Play/Pause button (`h-9 w-9 rounded-full bg-slate-900 text-white dark:bg-white dark:text-slate-950`), skip forward (`5s ⏭`), and monospace timecode (`0:37 / 4:19`).
  - Right: timeline zoom control (`-`, `<input type="range" min={1} max={8} step={0.5} />`, `+`).
- **Multi-Track Histogram Timeline**:
  - Computes `tracks = buildTimelineTracks(segments, speakers, speakerNames)`.
  - Sticky left track headers (`w-36 shrink-0`): top ruler spacer (`24px`), followed by one `44px` row per track showing speaker color dot, custom speaker name (clicking triggers `onRequestRenameSpeaker(track.speakerId)`), and total speech duration.
  - Scrollable right `<canvas>` container (`overflow-x-auto`, synced to playhead when `autoFollow && isPlaying` and playhead crosses `80%` of viewport width):
    - Top `24px` time ruler with tick marks (`chooseRulerStepSeconds(pxPerSec)`).
    - One `44px` horizontal lane per speaker track: draws rounded speech capsules `[seg.start, seg.end]` filled with `palette.capsuleBgLightHex` / `palette.capsuleBgDarkHex`, `1px` border `palette.borderHex`, clipped snippet of `seg.text` at top of wide capsules, and vertical amplitude histogram bars from `slicePeaksForInterval(...)` painted in `palette.barPlayedHex` for bars `<= currentTime` and `palette.barUpcomingHex` for bars `> currentTime`.
    - Continuous vertical playhead line across ruler + all tracks with dark rounded time pill (`0:37`) at the top (matching Reference Image 1).
    - Pointer `onMouseDown` + drag scrubbing seeks immediately to `pxToTime(...)`.

- [ ] **Step 3: Create `TranscriptEditorView.tsx` and wire `App.tsx` (removing obsolete files)**

Create `web/src/components/TranscriptEditorView.tsx`:
- Loads `JobDetail`, `JobResult` (`include_words=true`), `playbackUrl` (`fetchPlaybackBlob`), and `peaks` (`getJobPeaks`, ignoring 404 gracefully). Polls active jobs every 2s until completed.
- **Top Bar:** button to return to `Jobs`, filename, language/confidence badge, view tabs (`Documento` / `Segmentos` / `Traducción`), `Hablantes` drawer toggle button, `Métricas` button, and `<ExportMenu />`.
- **Center Editorial View (`Documento`, default):**
  - Groups consecutive segments by speaker.
  - Left speaker header on each paragraph block: colored circle (`palette.dotClass`), clickable **Speaker Name** (opens `SpeakerDrawer` focused on that speaker so renaming takes one click!), and clickable timestamp (`00:37`).
  - **Per-speaker colored karaoke:** inside the active segment, spoken words get `palette.spokenWordClass` (soft pastel marker fill matching Reference Image 1) and the exact active word gets `palette.activeWordClass` (stronger accent fill of that same speaker's color); clicking any word seeks and plays from `word.start`.
  - Uses `computeContainerScrollTarget` safe-zone auto-scroll (`15%–72%`) in both `Documento` and virtualized `Segmentos` views.
- Wire `web/src/App.tsx`:
  - Manage `theme` (`getInitialTheme` + `applyTheme`), `activeView: AppView` (`"jobs"` default), `sidebarCollapsed`, `selectedJobId`, `metricsJobId` (allowing `MetricsModal` to open from either `JobsDashboardView` or `TranscriptEditorView`!), and licenses modal.
- Delete superseded files `web/src/components/JobList.tsx`, `web/src/components/JobDetailView.tsx`, and `web/src/components/AudioPlayer.tsx` so zero dead code remains.

- [ ] **Step 4: Run Vitest, full TypeScript + Vite production build, and full backend pytest suite**

Run:
1. `$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npm test; $rc=$LASTEXITCODE; if ($rc -ne 0) { Pop-Location; exit $rc }; npm run build; $rc=$LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }`
2. `backend\.venv\Scripts\pytest.exe backend/tests -v`
3. `backend\.venv\Scripts\pytest.exe backend/tests/integration/test_real_whisper_smoke.py -m slow -v`

Expected: All Vitest tests PASS, `tsc -b && vite build` succeeds cleanly into `web/dist`, and all pytest suites PASS.

- [ ] **Step 5: Commit Task 5**

```powershell
git add -A web/src
git commit -m "feat(ui): implement TranscriptEditorView with speaker-colored karaoke, multitrack canvas waveform, and new app shell"
```
