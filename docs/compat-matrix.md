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
| PC solo CPU (`int8`) | N/A | `>=4.5,<5` | `>=1.1,<2` | `>=2.8` (whl/cpu), solo con diarización | `>=4.0,<5` |
| PC GPU NVIDIA (`float16` / `int8_float16`) | Compute capability ≥ 7.5 (Turing o posterior) + Driver ≥ 570 + CUDA 12.8 + cuDNN 9 | `>=4.5,<5` | `>=1.1,<2` | `>=2.8` (cu128) | `>=4.0,<5` |
| Google Colab GPU (T4/L4/A100) | CUDA 12.x + cuDNN 9 | `>=4.5,<5` | `>=1.1,<2` | `>=2.8` | `>=4.0,<5` |
| Servidor Linux Docker GPU | NVIDIA Container Toolkit + CUDA 12.x + cuDNN 9 | `>=4.5,<5` | `>=1.1,<2` | `>=2.8` | `>=4.0,<5` |

> pyannote.audio 4 (requerido por `pyannote-community-1`) necesita torch y torchaudio `>=2.8` y `torchcodec`, que usa las bibliotecas de FFmpeg 4 a 7 del sistema. El índice `cu124` de PyTorch llega solo hasta torch 2.6. En GPU se usa `cu128` sobre la base `nvidia/cuda:12.8.1-cudnn-runtime`: es la primera versión de CUDA con soporte para las RTX 50 (Blackwell, `sm_120`), que las ruedas `cu126` no traen, y sigue cubriendo las placas anteriores desde Turing (`sm_75`) hasta Ada: las ruedas cu128 de torch traen `sm_75`, `sm_80`, `sm_86`, `sm_90`, `sm_100` y `sm_120`. Las Volta (7.0), Pascal (GTX 10, 6.x) y anteriores quedan afuera, y el instalador de Windows las instala en modo CPU. Necesita driver R570 o más nuevo. Verificado localmente: pyannote.audio 4.2.0 + torch 2.13 (CPU), 10/12/2026. Verificado en GPU Blackwell con el instalador de Windows (Docker): RTX 5080 Laptop, driver 621.47, torch 2.11.0+cu128 (`sm_120`), CTranslate2 4.9.2, faster-whisper 1.2.1, transcripción y diarización `pyannote-community-1` en `float16`, 11/12/2026.

## Frontend (Hito 1B+)
- **Node.js:** ≥ 20 LTS (Vite + React 18 + TypeScript)
