# Audio2text — Benchmark Datasets & License Inventory (§8, §10.1)

Every evaluation dataset used with `backend/scripts/benchmark.py` is documented here with its origin, license, and usage constraints. Audio files themselves are kept local and ignored from Git tracking (`backend/data/test_samples/`).

## 1. Current Local CPU Samples (`backend/data/test_samples/`)

| Sample | Duration | Language | Origin / Generator | License | Notes |
|---|---:|---|---|---|---|
| `sample_es.wav` | ~12 s | `es` | Synthetic speech generated locally via Windows SAPI5 Spanish TTS (`Microsoft Sabina` / `Microsoft Helena`) | Self-generated (public domain / no third-party audio restrictions) | Short single-speaker verification clip |
| `sample_en.wav` | ~12 s | `en` | Synthetic speech generated locally via Windows SAPI5 English TTS (`Microsoft David` / `Microsoft Zira`) | Self-generated | Short single-speaker English clip |
| `sample_long_es.wav` | ~73 s | `es` | Synthetic speech generated locally from project technical script (`sample_long_es.ref.txt`, 179 words) | Self-generated | Single-speaker continuous Spanish clip with reference `.ref.txt` for WER/CER |

## 2. Planned Public Datasets for Multi-Speaker & Multi-Lingual Benchmarks (Stage 1C / Stage 2 GPU)

| Dataset | Use Case | License | Commercial Use | Constraints (§10.1) |
|---|---|---|---|---|
| **LibriSpeech (`test-clean`)** | English clean ASR WER/CER | CC-BY 4.0 | Yes | Retain attribution notice to OpenSLR / Panayotov et al. |
| **Google FLEURS** (`es_419`, `en_us`, `pt_br`) | Multi-lingual ASR WER/CER & MT `chrF` | CC-BY 4.0 | Yes | Retain attribution; **benchmarking only** |
| **VoxConverse** | Multi-speaker diarization DER + RTTM | CC-BY 4.0 | Yes | Retain attribution; **benchmarking only** |
| **AMI Meeting Corpus** (optional) | Long multi-speaker meetings DER | CC-BY 4.0 | Yes | Retain attribution |
| **Common Voice / proprietary NC sets** (if ever tested) | Optional robustness checks only | Mixed / sometimes **NC** | **No** | Never use NC datasets to train, fine-tune, or distill distributed artifacts (§10.1) |
