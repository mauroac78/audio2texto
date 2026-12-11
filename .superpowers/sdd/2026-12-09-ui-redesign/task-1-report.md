# Task 1 Report: Backend Audio Peaks (`peaks.json`), On-Demand `/peaks` Endpoint & Enriched `JobSummary`

## Status
**DONE**

## Summary of Changes
1. **Streaming 8 kHz FFmpeg Audio Amplitude Peaks (`backend/app/pipeline/peaks.py`)**:
   - Implemented `compute_audio_peaks(media_path, peaks_per_second=25, max_peaks=18000, duration_hint=None)` streaming 8 kHz mono `s16le` PCM from FFmpeg via stdlib `array("h")` without new external dependencies, capping/downsampling long media to `max_peaks`, normalizing amplitude maxima to `[0.0..1.0]`, and closing subprocess pipes deterministically.
   - Implemented atomic `write_peaks_json` (`fsync` + `os.replace` via `.json.tmp`) and `read_peaks_json`.
2. **Storage & Worker Precomputation (`backend/app/services/storage.py`, `backend/app/worker/child.py`)**:
   - Added `StorageService.job_peaks_path(job_id) -> Path` (`jobs/{job_id}/peaks.json`).
   - Updated `run_job_in_child` to compute `peaks.json` immediately from the generated `playback.opus` file (inside a non-fatal `try / except Exception:` guard so peak extraction can never fail a completed job, and ensuring 1:1 sample-count parity with on-demand regeneration from `playback.opus`).
3. **Deduplication & Layer-Reuse Propagation (`backend/app/services/dedup.py`, `backend/app/worker/supervisor.py`, `backend/app/services/jobs.py`)**:
   - Updated `copy_playback_if_available` and partial-layer reuse in `WorkerSupervisor._execute_claimed_job` to copy `peaks.json` alongside `playback.opus`.
   - Also ensured `create_job_from_existing` (`POST /api/v1/jobs/from-existing`) copies `playback.opus` + `peaks.json` when `keep_playback_audio` is enabled.
4. **On-Demand `/peaks` Endpoint & Enriched `JobSummary` (`backend/app/api/schemas.py`, `backend/app/services/jobs.py`, `backend/app/api/routes/jobs.py`)**:
   - Added `AudioPeaksResponse` and `GET /api/v1/jobs/{job_id}/peaks` serving cached `peaks.json`, regenerating and caching `peaks.json` on demand when `playback.opus` exists (legacy jobs), and returning `404 NOT_FOUND` when playback audio is unavailable or missing.
   - Enriched `JobSummary` with optional `duration_seconds`, `has_playback`, `word_count`, `speaker_count`, `rtf`, and `processing_seconds` computed from existing `Job` columns (`duration_seconds`, `playback_relpath`, `metrics`) with zero DB schema migrations, and removed duplicate field redeclarations from `JobDetail(JobSummary)`.

## TDD Evidence

### RED Phase (Before Production Code)
1. Created `backend/tests/unit/test_peaks.py` and extended `backend/tests/integration/test_speaker_names_and_playback.py`.
2. Ran `backend\.venv\Scripts\pytest.exe backend/tests/unit/test_peaks.py backend/tests/integration/test_speaker_names_and_playback.py -v`:
   - Failed during collection of `test_peaks.py` with:
     `ModuleNotFoundError: No module named 'app.pipeline.peaks'`
3. Ran `backend\.venv\Scripts\pytest.exe backend/tests/integration/test_speaker_names_and_playback.py -v`:
   - Failed at `GET /api/v1/jobs/{diar_job_id}/peaks` with:
     `AssertionError: assert 404 == 200`

### GREEN Phase (After Implementation)
1. Ran `backend\.venv\Scripts\pytest.exe backend/tests/unit/test_peaks.py backend/tests/integration/test_speaker_names_and_playback.py -v`:
   - `3 passed in 3.29s` (covering normalization, atomic persistence without leftover `.tmp` files, `max_peaks` downsampling, FFmpeg failure `RuntimeError`, precomputed `/peaks`, legacy on-demand regeneration after unlinking `peaks.json`, deduplicated job `/peaks`, `404 NOT_FOUND` when playback is missing, and enriched `JobSummary` metrics).
2. Ran full fast backend test suite `backend\.venv\Scripts\pytest.exe backend/tests -v`:
   - `84 passed, 1 deselected in 27.64s` (zero regressions).

## Files Changed
- Created: `backend/app/pipeline/peaks.py`
- Modified: `backend/app/services/storage.py`
- Modified: `backend/app/worker/child.py`
- Modified: `backend/app/services/dedup.py`
- Modified: `backend/app/worker/supervisor.py`
- Modified: `backend/app/api/schemas.py`
- Modified: `backend/app/services/jobs.py`
- Modified: `backend/app/api/routes/jobs.py`
- Created: `backend/tests/unit/test_peaks.py`
- Modified: `backend/tests/integration/test_speaker_names_and_playback.py`

## Commit
- `f29de33` — `feat(api,peaks): add streaming FFmpeg audio peaks endpoint and summary metrics on JobSummary`

## Self-Review Notes
- Verified `git diff --cached --name-status` before commit: only the 10 Task 1 files were staged; untracked workspace files (`audios_prueba/`, `bash.exe.stackdump`, `web/tsconfig.tsbuildinfo`) remain untouched and uncommitted.
- Verified zero new external Python or npm dependencies and zero database migrations.
- Verified subprocess pipe cleanup (`finally` closing `stdout`/`stderr`) in `compute_audio_peaks` on Windows.
- Verified `child.py` extracts peaks from the encoded `playback.opus` so precomputed `peaks.json` and on-demand regenerated `peaks.json` produce identical peak counts and values without Opus frame-padding drift.
