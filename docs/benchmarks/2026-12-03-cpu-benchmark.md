# Audio2text Benchmark Report — 2026-12-03-cpu-benchmark

- **Generated:** 2026-12-03 18:03 UTC
- **OS:** Windows 10 (AMD64)
- **CPU:** Intel64 Family 6 Model 140 Stepping 1, GenuineIntel (RAM: 31.7 GB)
- **GPU:** None (Driver: N/A)
- **FFmpeg:** `ffmpeg version 8.1.2 Copyright (c) 2000-2026 the FFmpeg developers`
- **Libraries:** Python `3.11.5` · faster-whisper `1.2.1` · ctranslate2 `4.9.1` · pyannote `not installed` · argos `not installed`

| Sample | Model | Device / Type | Dur (s) | Cold Load (s) | Warm Load (s) | ASR (s) | Total Inf (s) | RTF | Peak RAM (MB) | Peak VRAM (MB) | Lang (Prob) | WER | CER | DER | chrF | Warnings |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| `sample_es_short` | `tiny` | cpu/int8 (sequential) | 12.06 | 0.235 | 0.244 | 1.060 | 1.225 | **0.1016** | 261.1 | - | es (0.92) | - | - | - | - | - |
| `sample_en_short` | `tiny` | cpu/int8 (sequential) | 11.61 | 0.235 | 0.244 | 0.670 | 0.837 | **0.0721** | 265.3 | - | en (1.00) | - | - | - | - | - |
| `sample_long_es` | `tiny` | cpu/int8 (sequential) | 73.31 | 0.235 | 0.244 | 3.424 | 3.577 | **0.0488** | 278.0 | - | es (0.96) | 0.0894 | 0.0362 | - | - | - |
| `sample_es_short` | `small` | cpu/int8 (sequential) | 12.06 | 1.115 | 1.035 | 4.165 | 4.301 | **0.3567** | 591.0 | - | es (1.00) | - | - | - | - | - |
| `sample_en_short` | `small` | cpu/int8 (sequential) | 11.61 | 1.115 | 1.035 | 3.875 | 4.016 | **0.3460** | 593.0 | - | en (1.00) | - | - | - | - | - |
| `sample_long_es` | `small` | cpu/int8 (sequential) | 73.31 | 1.115 | 1.035 | 15.949 | 16.101 | **0.2196** | 678.1 | - | es (1.00) | 0.0503 | 0.0302 | - | - | - |
