# Matriz de Compatibilidad — Audio2text

Versiones fijadas y validadas para los entornos soportados (sin Apple Silicon / Metal).

## Requisitos Base
- **SO:** Windows 10/11 x64, Linux x86_64
- **Python:** 3.11.x (verificado en 3.11.5)
- **SQLite:** ≥ 3.35 (verificado en 3.45.3, soporte `RETURNING` + modo `WAL`)
- **FFmpeg / ffprobe:** ≥ 6.0 (verificado en 8.1.2; para distribución comercial usar build **LGPL**)

## Perfiles de Hardware
| Perfil | Driver / CUDA / cuDNN | CTranslate2 | faster-whisper | PyTorch | pyannote.audio |
|---|---|---|---|---|---|
| PC solo CPU (`int8`) | N/A | `>=4.5,<5` | `>=1.1,<2` | Solo si se habilita diarización | `>=3.3,<4` (Hito 1C) |
| PC GPU NVIDIA (`float16` / `int8_float16`) | CUDA 12.x + cuDNN 9 | `>=4.5,<5` | `>=1.1,<2` | `>=2.4` (cu124) | `>=3.3,<4` (Hito 1C) |
| Google Colab GPU (T4/L4/A100) | CUDA 12.x + cuDNN 9 | `>=4.5,<5` | `>=1.1,<2` | `>=2.4` | `>=3.3,<4` |
| Servidor Linux Docker GPU | NVIDIA Container Toolkit + CUDA 12.x + cuDNN 9 | `>=4.5,<5` | `>=1.1,<2` | `>=2.4` | `>=3.3,<4` |

## Frontend (Hito 1B+)
- **Node.js:** ≥ 20 LTS (Vite + React 18 + TypeScript)
