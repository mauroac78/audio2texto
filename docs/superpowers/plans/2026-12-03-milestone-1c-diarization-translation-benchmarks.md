# Audio2text — Milestone 1C Implementation Plan (Diarization, Translation & Benchmarks)

**Goal:** Implement Milestone 1C of `docs/superpowers/specs/2026-12-03-audio2text-design-v2.md` (§1 1C, §3.2-3, §3.2-4, §3.3, §3.6, §8 Nivel 2, §10): speaker diarization with word-level assignment and optional forced alignment, context-block translation with commercial licensing enforcement, worker integration with partial-failure resilience and partial layer reuse, web UI polish, and the quality/performance benchmark suite.

**Test-Driven Development:** Every module follows RED → GREEN → refactor → commit, keeping the FastAPI API process completely free of ML imports (`torch`, `ctranslate2`, `faster_whisper`, `pyannote`, `whisperx`, `argostranslate`, `transformers`, `sentencepiece`).

---

## Step 1 — Diarization Engine & Word-Level Speaker Assignment (§3.2-3)
- `backend/app/pipeline/diarization.py`:
  - `SpeakerTurn`, `DiarizationEngine` protocol.
  - Pure-Python `assign_speakers_to_segments(segments, turns)`: assigns word speaker by max temporal overlap (or nearest turn fallback), normalizes speaker labels `SPEAKER_00`, `SPEAKER_01`, ... by first appearance, re-segments on speaker transitions preserving `source_segment_id`, computes `speakers[]` (`total_speech_seconds`).
  - `FakeDiarizationEngine` (deterministic, zero ML imports) + `PyannoteDiarizationEngine` (lazy imports `torch`/`pyannote.audio`, local offline cache support, GPU/CPU selection).
- `backend/app/pipeline/alignment.py`:
  - Optional `AlignmentEngine` protocol, `NullAlignmentEngine`, and lazy `WhisperXAlignmentEngine` emitting `ALIGNMENT_UNAVAILABLE` warning on missing dependencies or unsupported languages.
- Tests: `backend/tests/unit/test_diarization.py`, `backend/tests/contract/test_diarization_contract.py`.

## Step 2 — Translation Language Codes, Context-Block Chunking & Backends (§3.2-4, §3.3, §10)
- `backend/app/pipeline/translation/`:
  - `lang_codes.py`: ISO-639-1 mappings for FLORES-200 (`nllb`), `<2lang>` (`madlad`), M2M-100, and language names (`translategemma`).
  - `chunking.py`: `group_segments_for_translation` (respects sentence boundaries, pauses `>= 0.7 s`, `max_tokens`, and never crosses speaker changes) + `redistribute_translation` (sentence boundary match or proportional character split).
  - `engines.py`: `TranslationEngine` protocol, `FakeTranslationEngine`, `ArgosTranslationEngine`, `CTranslate2TranslationEngine` (`madlad`, `m2m100`, `nllb`), `TranslateGemmaEngine`, and `create_translation_engine` with commercial policy enforcement.
- Config & Discovery:
  - `backend/app/core/config.py`: `diarization_backend`, `translation_max_tokens`, `argos_packages_dir`.
  - `backend/app/models/manager.py`: pure-Python `discover_argos_pairs()` (direct + `en` pivot pairs without importing ML packages) + commercial/cache capability discovery in `get_capabilities()`.
  - `backend/app/services/jobs.py`: forced-language translation pair validation (`400 TRANSLATION_PAIR_UNSUPPORTED`) in `validate_job_options()`.
- Tests: `backend/tests/unit/test_translation.py`, `backend/tests/contract/test_translation_contract.py`.

## Step 3 — Worker Child, Supervisor & Partial Layer Reuse Integration
- `backend/app/worker/supervisor.py` & `backend/app/worker/child.py`:
  - Dynamic §3.2 progress ranges (`5..70/95` ASR, `70..85/95` diarization, `70/85..95` translation).
  - Atomic `result.json` persistence after ASR and after each optional stage.
  - Partial failure tolerance (`DIARIZATION_FAILED`, `TRANSLATION_FAILED`, `TRANSLATION_PAIR_UNSUPPORTED`, `TRANSLATION_SKIPPED_SAME_LANGUAGE`, `ALIGNMENT_UNAVAILABLE`) leaving completed jobs intact, plus CUDA→CPU OOM retry for diarization when `DIARIZATION_CPU_FALLBACK=true`.
  - Layer reuse execution for newly requested diarization (with media) or translation (even without media) over reused `asr`/`diarization`.
- `backend/app/services/dedup.py` & `backend/app/services/jobs.py`: skip recording failed optional layers in `job_layers`, and materialize from richest source layer.
- Tests: `backend/tests/integration/test_diarization_and_translation.py`.

## Step 4 — Quality & Performance Benchmark Suite (§8 Nivel 2, §10.1)
- `backend/app/bench/`:
  - `normalize.py`: `normalize_text()` for WER/CER evaluation.
  - `metrics.py`: `compute_wer`, `compute_cer`, `parse_rttm`, `compute_der`, `compute_chrf`.
  - `resources.py`: `ResourceMonitor` (`psutil` process + child RSS peak, optional NVML VRAM peak).
- `backend/scripts/benchmark.py`: separates cold vs warm `model_load_seconds` from inference, records RTF, peak RAM/VRAM, quality metrics, hardware/library metadata, and exports Markdown + CSV to `docs/benchmarks/`.
- `docs/benchmarks/DATASETS.md`: documents dataset origins and licenses.
- Tests: `backend/tests/unit/test_bench_metrics.py`.

## Step 5 — Web UI Polish for 1C Capabilities
- `web/src/components/UploadPanel.tsx`: updated capability messages, source-language filtering for translation target dropdown with `(vía en)` pivot indicator.
- `web/src/components/JobDetailView.tsx`: speaker duration badges and aligned per-segment translation preview.

## Step 6 — Install `bench` Extra, Run Real CPU Benchmarks & Verify Everything
- Install `backend[api,worker-cpu,bench,dev]` in `backend/.venv`.
- Execute `backend/scripts/benchmark.py` locally with `whisper-tiny` and `whisper-small` (`int8` on CPU).
- Run fast pytest suite, slow real Whisper smoke test, and Vitest + Vite production build.
