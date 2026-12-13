# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
An internal work team inside an organization. Colleagues upload their own audio and video recordings and work through the results: reading, correcting and exporting transcripts. No single job dominates; usage is a mix of long meetings and interviews with several speakers, material in other languages that needs translating, and subtitles for videos.

## Product Purpose
Audio2text turns local audio and video, from a few minutes to several hours long, into transcripts the team can trust and reuse. It detects the language, tells speakers apart (diarization), translates in context-aware blocks, and exports `.txt`, `.srt`, `.vtt` and `.json`. Success means a recording goes in and a reviewed, exportable transcript comes out without the material ever leaving the team's own machines.

## Positioning
Private and fully offline once the models are downloaded: recordings, transcripts and translations stay on the organization's own hardware. Cloud transcription services cannot truthfully make that claim.

## Operating Context
- Runs as a web app (React SPA) served by a FastAPI backend on the same origin, on a local Windows or Linux machine or in Docker (CPU or NVIDIA GPU); a Google Colab notebook exists for GPU runs.
- Users sign in with an API key (`a2t_...`).
- Workflows in the UI: upload (direct up to 200 MB, resumable chunked upload up to 5 GB), a jobs dashboard with queue state, progress, cancel, retry and favorites, a transcript editor with playback, karaoke-style word highlighting, a multi-track speaker timeline, speaker naming, search, key ideas, video frames, metrics, and export.
- Long jobs are normal: hours of audio processed by a background worker, so status and progress must stay legible over time.

## Capabilities and Constraints
- Interface language is Spanish (Argentine usage, e.g. "podés").
- Light and dark themes both exist and must both be kept.
- Strict Content Security Policy on the served web app.
- The API process never loads ML libraries; heavy work happens in worker processes, so the UI reflects asynchronous job states (queued, running, failed, cancelled, done).
- Duplicate uploads are detected by hash and earlier processing layers (ASR, diarization, translation) are reused.

## Brand Commitments
- Product name: Audio2text.
- Existing brand logo component (`web/src/components/BrandLogo.tsx`) and favicon / touch icon (`web/public/`).
- About dialog with licenses, legal notice and server info must stay available.

## Evidence on Hand
- Real feature documentation in `README.md`, `docs/deployment.md`, `docs/compat-matrix.md` and benchmarks in `docs/benchmarks/`.
- No testimonials, usage numbers or case studies on hand; do not invent any.

## Product Principles
1. The recording never leaves the team's machines; nothing in the UI should suggest otherwise.
2. The transcript is the work surface: reading, correcting and navigating it comes first.
3. Long-running jobs stay understandable: always show what is happening and what to do next.
4. Exports are exact and repeatable; what you see is what you download.

## Accessibility & Inclusion
No formal standard confirmed beyond keeping both light and dark themes.
