from __future__ import annotations

import subprocess
import time
from pathlib import Path
from typing import Any

from app.core.errors import AppError
from app.pipeline.asr import (
    FakeTranscriptionEngine,
    FasterWhisperEngine,
    TranscriptionRequest,
)
from app.pipeline.media import FFmpegMediaProcessor
from app.pipeline.result_store import read_result_json, write_result_json
from app.pipeline.types import JobResultPayload


def _encode_playback_opus(wav_path: Path, output_opus: Path) -> bool:
    output_opus.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(wav_path),
            "-c:a",
            "libopus",
            "-b:a",
            "32k",
            str(output_opus),
        ],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    return proc.returncode == 0 and output_opus.exists() and output_opus.stat().st_size > 0


def _is_oom_error(exc: BaseException) -> bool:
    msg = str(exc).lower()
    return "out of memory" in msg or "cuda error: out of memory" in msg or "cublas" in msg


def run_job_in_child(payload: dict[str, Any], event_queue: Any) -> None:
    """Entry point executed inside a spawned child process (one child per job, §2 & §3.4)."""
    job_id: str = payload["job_id"]
    input_path = Path(payload["input_path"]) if payload.get("input_path") else None
    work_wav = Path(payload["work_wav"])
    result_path = Path(payload["result_path"])
    models_dir = Path(payload["models_dir"])
    options: dict[str, Any] = payload["options"]
    existing_warnings: list[dict[str, Any]] = list(payload.get("existing_warnings") or [])

    stage_seconds: dict[str, float] = {}
    warnings: list[dict[str, Any]] = list(existing_warnings)

    try:
        reused_asr_result = payload.get("reused_asr_result_path")
        reused_asr_job_id = payload.get("reused_asr_job_id")

        if reused_asr_result:
            # Reuse existing ASR layer without running FFmpeg/ASR again (§3.6.3)
            src_payload = read_result_json(Path(reused_asr_result))
            detected_language = src_payload.detected_language
            language_probability = src_payload.language_probability
            duration_seconds = src_payload.duration_seconds
            media_type = str(payload.get("known_media_type") or "audio")
            engine_info = dict(payload.get("known_engine") or {"asr": "reused"})
            model_load_seconds = 0.0

            if options.get("translate_to") and options.get("translate_to") == detected_language:
                warnings.append(
                    {
                        "code": "TRANSLATION_SKIPPED_SAME_LANGUAGE",
                        "message": f"Target translation language '{detected_language}' matches source language.",
                    }
                )

            public_options = {
                k: v for k, v in options.items() if not str(k).startswith("_")
            }
            partial_metrics = {
                "stage_seconds": stage_seconds,
                "model_load_seconds": model_load_seconds,
                "rtf": 0.0,
                "reused_layers": ["asr"],
            }
            event_queue.put({"type": "progress", "stage": "finalizing", "progress_pct": 95})
            result_payload = JobResultPayload(
                job_id=job_id,
                detected_language=detected_language,
                language_probability=language_probability,
                duration_seconds=duration_seconds,
                full_text=src_payload.full_text,
                segments=src_payload.segments,
                warnings=warnings,
                reused_from={"asr": reused_asr_job_id},
                options=public_options,
                engine=engine_info,
                metrics=partial_metrics,
            )
            write_result_json(result_path, result_payload)

            event_queue.put(
                {
                    "type": "completed",
                    "detected_language": detected_language,
                    "language_probability": language_probability,
                    "duration_seconds": duration_seconds,
                    "media_type": media_type,
                    "engine": engine_info,
                    "metrics": partial_metrics,
                    "warnings": warnings,
                    "playback_generated": False,
                }
            )
            return

        if input_path is None:
            raise AppError("INVALID_MEDIA", "Job has no input media path.", status_code=400)

        # Stage 1: Media probe + 16 kHz mono WAV extraction
        event_queue.put({"type": "progress", "stage": "extracting_audio", "progress_pct": 1})
        t0 = time.perf_counter()
        media_proc = FFmpegMediaProcessor(
            max_duration_seconds=int(payload["max_media_duration_seconds"])
        )
        media_info = media_proc.probe_and_extract(
            input_path=input_path,
            output_wav=work_wav,
            audio_track=int(options.get("audio_track", 0)),
        )
        stage_seconds["extracting_audio"] = round(time.perf_counter() - t0, 3)
        warnings.extend(media_info.warnings)
        event_queue.put(
            {
                "type": "progress",
                "stage": "transcribing",
                "progress_pct": 5,
                "media_type": media_info.media_type,
                "duration_seconds": media_info.duration_seconds,
            }
        )

        # Stage 2: ASR (faster-whisper or fake)
        asr_backend = str(payload.get("asr_backend", "faster-whisper"))
        if asr_backend == "fake":
            engine = FakeTranscriptionEngine()
        else:
            engine = FasterWhisperEngine(
                models_dir=models_dir,
                offline=bool(payload.get("hf_hub_offline", True)),
            )

        asr_request = TranscriptionRequest(
            audio_path=work_wav,
            duration_seconds=media_info.duration_seconds,
            model_size=str(options.get("model_size") or payload["default_whisper_model"]),
            language=options.get("language"),
            initial_prompt=options.get("initial_prompt"),
            hotwords=options.get("hotwords"),
            beam_size=5,
            asr_mode=str(payload["asr_mode"]),
            batch_size=int(payload["asr_batch_size"]),
            device=str(payload["device"]),
            compute_type=str(payload["compute_type"]),
            lang_detect_windows=int(payload["lang_detect_windows"]),
            lang_confidence_warn=float(payload["lang_confidence_warn"]),
        )

        def _on_asr_progress(fraction: float) -> None:
            pct = 5 + int(max(0.0, min(1.0, fraction)) * 90)
            event_queue.put({"type": "progress", "stage": "transcribing", "progress_pct": pct})

        t1 = time.perf_counter()
        asr_out = engine.transcribe(asr_request, on_progress=_on_asr_progress)
        stage_seconds["transcribing"] = round(time.perf_counter() - t1, 3)
        warnings.extend(asr_out.warnings)

        # Immediate atomic persistence of base ASR result before any optional stages
        event_queue.put({"type": "progress", "stage": "finalizing", "progress_pct": 95})
        total_proc = sum(stage_seconds.values())
        rtf = round(total_proc / max(0.001, media_info.duration_seconds), 4)
        metrics = {
            "stage_seconds": stage_seconds,
            "model_load_seconds": asr_out.model_load_seconds,
            "rtf": rtf,
            "effective_config": {
                "device": asr_request.device,
                "compute_type": asr_request.compute_type,
                "asr_mode": asr_request.asr_mode,
                "model_size": asr_request.model_size,
            },
        }
        public_options = {k: v for k, v in options.items() if not str(k).startswith("_")}
        full_text = " ".join(s.text.strip() for s in asr_out.segments if s.text.strip())
        result_payload = JobResultPayload(
            job_id=job_id,
            detected_language=asr_out.detected_language,
            language_probability=asr_out.language_probability,
            duration_seconds=media_info.duration_seconds,
            full_text=full_text,
            segments=asr_out.segments,
            warnings=warnings,
            options=public_options,
            engine=asr_out.engine_info,
            metrics=metrics,
        )
        write_result_json(result_path, result_payload)

        playback_generated = False
        if payload.get("keep_playback_audio") and payload.get("playback_path"):
            playback_generated = _encode_playback_opus(work_wav, Path(payload["playback_path"]))

        event_queue.put(
            {
                "type": "completed",
                "detected_language": asr_out.detected_language,
                "language_probability": asr_out.language_probability,
                "duration_seconds": media_info.duration_seconds,
                "media_type": media_info.media_type,
                "engine": asr_out.engine_info,
                "metrics": metrics,
                "warnings": warnings,
                "playback_generated": playback_generated,
            }
        )
    except AppError as exc:
        event_queue.put(
            {
                "type": "failed",
                "error_code": exc.code,
                "error_message": exc.message,
                "warnings": warnings,
            }
        )
    except Exception as exc:  # noqa: BLE001
        if _is_oom_error(exc):
            event_queue.put(
                {
                    "type": "oom",
                    "error_code": "OOM_ERROR",
                    "error_message": str(exc)[:500],
                    "warnings": warnings,
                }
            )
        else:
            event_queue.put(
                {
                    "type": "failed",
                    "error_code": "INTERNAL_ERROR",
                    "error_message": f"{type(exc).__name__}: {exc}"[:500],
                    "warnings": warnings,
                }
            )
