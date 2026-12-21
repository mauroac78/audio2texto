from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

from app.core.errors import AppError
from app.pipeline.alignment import WhisperXAlignmentEngine
from app.pipeline.asr import (
    FakeTranscriptionEngine,
    FasterWhisperEngine,
    TranscriptionRequest,
)
from app.pipeline.diarization import (
    FakeDiarizationEngine,
    PyannoteDiarizationEngine,
    assign_speakers_to_segments,
)
from app.pipeline.media import FFmpegMediaProcessor
from app.pipeline.frames import extract_video_frames
from app.pipeline.playback import PlaybackAudio
from app.pipeline.result_store import read_result_json, write_result_json
from app.pipeline.translation import create_translation_engine, translate_segments
from app.pipeline.types import JobResultPayload, Segment, WordTiming


def _stage_progress(
    event_queue: Any, stage: str, start_pct: int, end_pct: int
) -> Callable[[float], None]:
    """Reports the progress of a stage (0 to 1) as the percentage of the whole job."""
    last = start_pct

    def report(fraction: float) -> None:
        nonlocal last
        pct = start_pct + int(max(0.0, min(1.0, fraction)) * (end_pct - start_pct))
        if pct != last:  # the engines call it for every batch
            last = pct
            event_queue.put({"type": "progress", "stage": stage, "progress_pct": pct})

    return report


def _is_oom_error(exc: BaseException) -> bool:
    msg = str(exc).lower()
    return "out of memory" in msg or "cuda error: out of memory" in msg or "cublas" in msg


def _create_diarization_engine(
    payload: dict[str, Any],
    models_dir: Path,
    model_alias: str = "pyannote-3.1",
) -> FakeDiarizationEngine | PyannoteDiarizationEngine:
    backend = str(payload.get("diarization_backend", "pyannote")).strip().lower()
    if backend == "fake":
        return FakeDiarizationEngine()
    if backend == "fake_fail":
        return FakeDiarizationEngine(fail_mode="error")
    if backend == "fake_oom_once":
        return FakeDiarizationEngine(fail_mode="oom_once")
    return PyannoteDiarizationEngine(
        models_dir=models_dir,
        offline=bool(payload.get("hf_hub_offline", True)),
        hf_token=payload.get("hf_token"),
        model_alias=model_alias,
    )


def _persist_result_snapshot(
    *,
    result_path: Path,
    job_id: str,
    detected_language: str,
    language_probability: float,
    duration_seconds: float,
    full_text: str,
    segments: list[Segment],
    speakers: list[dict[str, Any]],
    speaker_names: dict[str, str] | None = None,
    translated_to: str | None,
    translation_backend: str | None,
    translated_full_text: str | None,
    warnings: list[dict[str, Any]],
    reused_from: dict[str, str | None],
    public_options: dict[str, Any],
    engine_info: dict[str, Any],
    metrics: dict[str, Any],
) -> None:
    write_result_json(
        result_path,
        JobResultPayload(
            job_id=job_id,
            detected_language=detected_language,
            language_probability=language_probability,
            duration_seconds=duration_seconds,
            full_text=full_text,
            segments=segments,
            translated_to=translated_to,
            translation_backend=translation_backend,
            translated_full_text=translated_full_text,
            speakers=speakers,
            speaker_names=dict(speaker_names or {}),
            warnings=warnings,
            reused_from=reused_from,
            options=public_options,
            engine=engine_info,
            metrics=metrics,
        ),
    )


def _load_finished_stages(
    result_path: Path, job_id: str, public_options: dict[str, Any]
) -> JobResultPayload | None:
    """What a stopped run of this same job left saved, or None to start from the beginning.

    result.json is written when the transcription ends and again after the speakers, so a job that
    was paused (or whose worker was lost) goes on from there. ``metrics.stage_seconds`` says which
    stages ended.
    """
    if not result_path.is_file():
        return None
    try:
        saved = read_result_json(result_path)
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if saved.job_id != job_id or saved.options != public_options:
        return None
    if not saved.engine or "stage_seconds" not in (saved.metrics or {}):
        return None
    return saved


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
    public_options = {k: v for k, v in options.items() if not str(k).startswith("_")}

    try:
        reused_asr_result = payload.get("reused_asr_result_path")
        reused_asr_job_id = payload.get("reused_asr_job_id")
        reused_diar_job_id = payload.get("reused_diarization_job_id")

        want_diar = bool(options.get("enable_diarization")) and not reused_diar_job_id
        want_trans = bool(options.get("translate_to"))

        asr_end = 70 if (want_diar or want_trans) else 95
        diar_start, diar_end = 70, (85 if want_trans else 95)
        trans_start, trans_end = (85 if want_diar else 70), 95

        speakers: list[dict[str, Any]] = []
        speaker_names: dict[str, str] = {}
        translated_to: str | None = None
        translation_backend: str | None = None
        translated_full_text: str | None = None
        reused_from: dict[str, str | None] = {}
        reused_layers: list[str] = []
        playback: PlaybackAudio | None = None

        def _start_playback(audio_seconds: float) -> None:
            nonlocal playback
            if payload.get("keep_playback_audio") and payload.get("playback_path"):
                playback = PlaybackAudio(work_wav, audio_seconds)

        saved = _load_finished_stages(result_path, job_id, public_options)
        if saved is not None and not reused_asr_result and (input_path is None or not input_path.exists()):
            saved = None  # the usual path reports the missing media

        if saved is not None:
            # A run of this job was stopped: keep the stages it finished and redo only the rest
            saved_metrics = dict(saved.metrics or {})
            stage_seconds.update(saved_metrics["stage_seconds"])
            detected_language = saved.detected_language
            language_probability = saved.language_probability
            duration_seconds = saved.duration_seconds
            full_text = saved.full_text
            segments = list(saved.segments)
            speakers = list(saved.speakers)
            speaker_names = dict(saved.speaker_names)
            engine_info = dict(saved.engine or {})
            model_load_seconds = float(saved_metrics.get("model_load_seconds") or 0.0)
            effective_cfg: dict[str, Any] = dict(saved_metrics.get("effective_config") or {})
            reused_from = dict(saved.reused_from)
            reused_layers = list(saved_metrics.get("reused_layers") or [])
            warnings = list(saved.warnings) + [w for w in existing_warnings if w not in saved.warnings]
            media_type = str(payload.get("known_media_type") or "audio")
            if "diarizing" in stage_seconds:
                want_diar = False
            if "translating" in stage_seconds:
                want_trans = False
                translated_to = saved.translated_to
                translation_backend = saved.translation_backend
                translated_full_text = saved.translated_full_text
            else:
                segments = [replace(s, translated_text=None) for s in segments]
            # A stage that runs again reports its own problems again
            redone = tuple(
                prefix for prefix, again in (("DIARIZATION_", want_diar), ("TRANSLATION_", want_trans)) if again
            )
            warnings = [w for w in warnings if not str(w.get("code", "")).startswith(redone)]

            # The work audio was deleted when it stopped; the speakers and the playback need it
            if input_path is not None and input_path.exists() and (want_diar or not reused_asr_result):
                event_queue.put({"type": "progress", "stage": "extracting_audio", "progress_pct": 1})
                media_info = FFmpegMediaProcessor(
                    max_duration_seconds=int(payload["max_media_duration_seconds"])
                ).probe_and_extract(
                    input_path=input_path,
                    output_wav=work_wav,
                    audio_track=int(options.get("audio_track", 0)),
                )
                media_type = media_info.media_type
                _start_playback(media_info.duration_seconds)
                event_queue.put(
                    {
                        "type": "progress",
                        "stage": "extracting_audio",
                        "progress_pct": asr_end if want_diar or want_trans else 95,
                        "media_type": media_info.media_type,
                        "duration_seconds": media_info.duration_seconds,
                    }
                )
            elif want_diar:
                warnings.append(
                    {
                        "code": "DIARIZATION_FAILED",
                        "message": "Original media is unavailable on disk for diarization.",
                    }
                )
                want_diar = False
        elif reused_asr_result:
            # Reuse existing ASR layer (§3.6.3); extract audio only if diarization is newly requested
            src_payload = read_result_json(Path(reused_asr_result))
            detected_language = src_payload.detected_language
            language_probability = src_payload.language_probability
            duration_seconds = src_payload.duration_seconds
            media_type = str(payload.get("known_media_type") or "audio")
            engine_info = dict(payload.get("known_engine") or {"asr": "reused"})
            model_load_seconds = 0.0
            full_text = src_payload.full_text
            speakers = list(src_payload.speakers) if reused_diar_job_id else []
            speaker_names = dict(src_payload.speaker_names) if reused_diar_job_id else {}
            segments = [
                Segment(
                    id=s.id,
                    source_segment_id=s.source_segment_id,
                    start=s.start,
                    end=s.end,
                    text=s.text,
                    speaker=s.speaker if reused_diar_job_id else None,
                    translated_text=None,
                    avg_logprob=s.avg_logprob,
                    no_speech_prob=s.no_speech_prob,
                    flags=list(s.flags),
                    words=(
                        list(s.words)
                        if reused_diar_job_id
                        else [
                            WordTiming(
                                start=w.start,
                                end=w.end,
                                word=w.word,
                                probability=w.probability,
                                speaker=None,
                            )
                            for w in s.words
                        ]
                    ),
                )
                for s in src_payload.segments
            ]
            reused_from = {"asr": reused_asr_job_id}
            reused_layers = ["asr"]
            if reused_diar_job_id:
                reused_from["diarization"] = reused_diar_job_id
                reused_layers.append("diarization")

            if want_diar:
                if input_path is None or not input_path.exists():
                    warnings.append(
                        {
                            "code": "DIARIZATION_FAILED",
                            "message": "Original media is unavailable on disk for diarization.",
                        }
                    )
                    want_diar = False
                else:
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
                    _start_playback(media_info.duration_seconds)

            effective_cfg = {
                "device": str(payload["device"]),
                "compute_type": str(payload["compute_type"]),
                "asr_mode": str(payload["asr_mode"]),
                "model_size": str(options.get("model_size") or payload["default_whisper_model"]),
            }
        else:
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
            _start_playback(media_info.duration_seconds)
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
                span = asr_end - 5
                pct = 5 + int(max(0.0, min(1.0, fraction)) * span)
                event_queue.put({"type": "progress", "stage": "transcribing", "progress_pct": pct})

            t1 = time.perf_counter()
            asr_out = engine.transcribe(asr_request, on_progress=_on_asr_progress)
            stage_seconds["transcribing"] = round(time.perf_counter() - t1, 3)
            warnings.extend(asr_out.warnings)

            detected_language = asr_out.detected_language
            language_probability = asr_out.language_probability
            duration_seconds = media_info.duration_seconds
            media_type = media_info.media_type
            engine_info = dict(asr_out.engine_info)
            model_load_seconds = asr_out.model_load_seconds
            segments = list(asr_out.segments)
            full_text = " ".join(s.text.strip() for s in segments if s.text.strip())
            effective_cfg = {
                "device": asr_request.device,
                "compute_type": asr_request.compute_type,
                "asr_mode": asr_request.asr_mode,
                "model_size": asr_request.model_size,
            }

        def _build_metrics() -> dict[str, Any]:
            total_proc = sum(stage_seconds.values())
            rtf = round(total_proc / max(0.001, duration_seconds), 4) if stage_seconds else 0.0
            word_count = sum(
                len(s.words) if s.words else len(s.text.split()) for s in segments
            )
            m: dict[str, Any] = {
                "stage_seconds": dict(stage_seconds),
                "model_load_seconds": model_load_seconds,
                "rtf": rtf,
                "word_count": word_count,
                "segment_count": len(segments),
                "speaker_count": len(speakers),
                "effective_config": dict(effective_cfg),
            }
            if reused_layers:
                m["reused_layers"] = list(reused_layers)
            return m

        # Immediate atomic persistence of base ASR result before optional stages (§3.2-2, M10)
        _persist_result_snapshot(
            result_path=result_path,
            job_id=job_id,
            detected_language=detected_language,
            language_probability=language_probability,
            duration_seconds=duration_seconds,
            full_text=full_text,
            segments=segments,
            speakers=speakers,
            speaker_names=speaker_names,
            translated_to=translated_to,
            translation_backend=translation_backend,
            translated_full_text=translated_full_text,
            warnings=warnings,
            reused_from=reused_from,
            public_options=public_options,
            engine_info=engine_info,
            metrics=_build_metrics(),
        )

        # Stage 3: Optional diarization (+ optional forced alignment) (§3.2-3)
        if want_diar:
            event_queue.put({"type": "progress", "stage": "diarizing", "progress_pct": diar_start})
            t_diar = time.perf_counter()
            on_diar_progress = _stage_progress(event_queue, "diarizing", diar_start, diar_end)
            try:
                if str(payload.get("aligner_backend", "none")).lower() == "whisperx":
                    segments, align_warns = WhisperXAlignmentEngine().align(
                        work_wav,
                        segments,
                        detected_language,
                        device=str(payload["device"]),
                    )
                    warnings.extend(align_warns)

                diar_model_alias = str(
                    options.get("diarization_model")
                    or payload.get("default_diarization_model")
                    or "pyannote-3.1"
                )
                diar_engine = _create_diarization_engine(
                    payload, models_dir, model_alias=diar_model_alias
                )
                run_device = str(payload["device"])
                try:
                    turns = diar_engine.diarize(
                        work_wav,
                        num_speakers=options.get("num_speakers"),
                        min_speakers=options.get("min_speakers"),
                        max_speakers=options.get("max_speakers"),
                        device=run_device,
                        on_progress=on_diar_progress,
                    )
                except Exception as exc:  # noqa: BLE001
                    if (
                        run_device == "cuda"
                        and _is_oom_error(exc)
                        and bool(payload.get("diarization_cpu_fallback", True))
                    ):
                        run_device = "cpu"
                        turns = diar_engine.diarize(
                            work_wav,
                            num_speakers=options.get("num_speakers"),
                            min_speakers=options.get("min_speakers"),
                            max_speakers=options.get("max_speakers"),
                            device="cpu",
                            on_progress=on_diar_progress,
                        )
                    else:
                        raise

                segments, speakers = assign_speakers_to_segments(segments, turns)
                stage_seconds["diarizing"] = round(time.perf_counter() - t_diar, 3)
                engine_info["diarization"] = str(payload.get("diarization_backend", "pyannote"))
                engine_info["diarization_model"] = diar_model_alias
                effective_cfg["diarization_device"] = run_device
                effective_cfg["diarization_model"] = diar_model_alias

                _persist_result_snapshot(
                    result_path=result_path,
                    job_id=job_id,
                    detected_language=detected_language,
                    language_probability=language_probability,
                    duration_seconds=duration_seconds,
                    full_text=full_text,
                    segments=segments,
                    speakers=speakers,
                    speaker_names=speaker_names,
                    translated_to=translated_to,
                    translation_backend=translation_backend,
                    translated_full_text=translated_full_text,
                    warnings=warnings,
                    reused_from=reused_from,
                    public_options=public_options,
                    engine_info=engine_info,
                    metrics=_build_metrics(),
                )
            except Exception as exc:  # noqa: BLE001
                warnings.append(
                    {
                        "code": "DIARIZATION_FAILED",
                        "message": f"Speaker diarization failed; keeping base transcript: {exc}"[:500],
                    }
                )
            event_queue.put({"type": "progress", "stage": "diarizing", "progress_pct": diar_end})

        # Stage 4: Optional context-block translation (§3.2-4)
        if want_trans:
            event_queue.put({"type": "progress", "stage": "translating", "progress_pct": trans_start})
            src_lang = (detected_language or "").strip().lower()
            tgt_lang = str(options["translate_to"]).strip().lower()
            if src_lang == tgt_lang:
                warnings.append(
                    {
                        "code": "TRANSLATION_SKIPPED_SAME_LANGUAGE",
                        "message": f"Target translation language '{tgt_lang}' matches source language.",
                    }
                )
            else:
                t_tr = time.perf_counter()
                try:
                    tr_backend = str(
                        options.get("translator") or payload.get("translator_backend", "argos")
                    )
                    tr_engine = create_translation_engine(
                        tr_backend,
                        models_dir=models_dir,
                        device=str(payload["device"]),
                        compute_type=str(payload["compute_type"]),
                        offline=bool(payload.get("hf_hub_offline", True)),
                        allow_noncommercial=bool(payload.get("allow_noncommercial_models", False)),
                        argos_packages_dir=(
                            Path(payload["argos_packages_dir"])
                            if payload.get("argos_packages_dir")
                            else None
                        ),
                    )
                    if not tr_engine.supports_pair(src_lang, tgt_lang):
                        warnings.append(
                            {
                                "code": "TRANSLATION_PAIR_UNSUPPORTED",
                                "message": (
                                    f"Translation pair '{src_lang} -> {tgt_lang}' is not supported by "
                                    f"backend '{tr_engine.backend_name}'."
                                ),
                            }
                        )
                    else:
                        segments, translated_full_text = translate_segments(
                            engine=tr_engine,
                            segments=segments,
                            source_lang=src_lang,
                            target_lang=tgt_lang,
                            max_tokens=int(payload.get("translation_max_tokens", 256)),
                            on_progress=_stage_progress(
                                event_queue, "translating", trans_start, trans_end
                            ),
                        )
                        translated_to = tgt_lang
                        translation_backend = tr_engine.backend_name
                        stage_seconds["translating"] = round(time.perf_counter() - t_tr, 3)
                        engine_info["translation"] = tr_engine.backend_name
                except Exception as exc:  # noqa: BLE001
                    warnings.append(
                        {
                            "code": "TRANSLATION_FAILED",
                            "message": f"Translation failed; keeping base transcript: {exc}"[:500],
                        }
                    )
            event_queue.put({"type": "progress", "stage": "translating", "progress_pct": trans_end})

        # Stage 5: Finalize result.json and optional Opus playback
        event_queue.put({"type": "progress", "stage": "finalizing", "progress_pct": 95})
        final_metrics = _build_metrics()
        _persist_result_snapshot(
            result_path=result_path,
            job_id=job_id,
            detected_language=detected_language,
            language_probability=language_probability,
            duration_seconds=duration_seconds,
            full_text=full_text,
            segments=segments,
            speakers=speakers,
            speaker_names=speaker_names,
            translated_to=translated_to,
            translation_backend=translation_backend,
            translated_full_text=translated_full_text,
            warnings=warnings,
            reused_from=reused_from,
            public_options=public_options,
            engine_info=engine_info,
            metrics=final_metrics,
        )

        playback_generated = False
        if playback is not None:
            playback_generated = playback.finish(Path(payload["playback_path"]))
            if not playback_generated:
                warnings.append(
                    {
                        "code": "PLAYBACK_FAILED",
                        "message": "No se pudo preparar el audio para escuchar. El texto está completo.",
                    }
                )

        # Stage 6: scene-change frame capture for videos (visual index next to the transcript)
        if (
            media_type == "video"
            and payload.get("extract_video_frames", True)
            and payload.get("frames_dir")
            and input_path is not None
            and input_path.exists()
        ):
            t_frames = time.perf_counter()
            try:
                manifest = extract_video_frames(
                    input_path,
                    Path(payload["frames_dir"]),
                    duration=float(duration_seconds or 0.0),
                    video_bytes=input_path.stat().st_size,
                    segments=segments,
                )
                stage_seconds["frames"] = round(time.perf_counter() - t_frames, 3)
                final_metrics["frames_captured"] = len(manifest["frames"])
                final_metrics["frames_bytes"] = manifest["total_bytes"]
            except Exception as exc:  # noqa: BLE001
                warnings.append(
                    {
                        "code": "FRAMES_FAILED",
                        "message": f"No se pudieron capturar fotogramas del video: {exc}"[:500],
                    }
                )

        event_queue.put(
            {
                "type": "completed",
                "detected_language": detected_language,
                "language_probability": language_probability,
                "duration_seconds": duration_seconds,
                "media_type": media_type,
                "engine": engine_info,
                "metrics": final_metrics,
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


# Flags of split parts that describe the translation that existed before: a new one replaces them
_OLD_TRANSLATION_FLAGS = ("translation_pending", "translation_check")


def _new_translation_in_originals(segments: list[Segment]) -> None:
    """Undoing a correction brings back the new translation, not the one replaced (or none).

    The parts of a split fragment share the original of the whole fragment: it gets the new
    translations of every part, in order.
    """
    groups: dict[int, list[Segment]] = {}
    for seg in segments:
        if seg.original is None:
            continue
        if seg.split_of is not None:
            groups.setdefault(int(seg.split_of), []).append(seg)
        else:
            seg.original = {**seg.original, "translated_text": seg.translated_text}
    for parts in groups.values():
        joined = " ".join((p.translated_text or "").strip() for p in parts if (p.translated_text or "").strip())
        for part in parts:
            part.original = {**(part.original or {}), "translated_text": joined or None}


def run_translation_in_child(payload: dict[str, Any], event_queue: Any) -> None:
    """Translate a finished transcript as it is now (corrections and speaker names included).

    Only the saved text is needed: neither the audio nor the original file. Every other part of
    result.json stays as it was.
    """
    result_path = Path(payload["result_path"])
    request: dict[str, Any] = payload["translate_existing"]
    existing_warnings: list[dict[str, Any]] = list(payload.get("existing_warnings") or [])
    try:
        event_queue.put({"type": "progress", "stage": "translating", "progress_pct": 1})
        saved = read_result_json(result_path)
        src_lang = (saved.detected_language or "").strip().lower()
        tgt_lang = str(request["translate_to"]).strip().lower()
        if src_lang == tgt_lang:
            raise AppError(
                "TRANSLATION_SKIPPED_SAME_LANGUAGE",
                f"The recording is already in '{tgt_lang}'.",
                status_code=400,
            )
        backend = str(request.get("translator") or payload.get("translator_backend", "argos"))
        engine = create_translation_engine(
            backend,
            models_dir=Path(payload["models_dir"]),
            device=str(payload["device"]),
            compute_type=str(payload["compute_type"]),
            offline=bool(payload.get("hf_hub_offline", True)),
            allow_noncommercial=bool(payload.get("allow_noncommercial_models", False)),
            argos_packages_dir=(
                Path(payload["argos_packages_dir"]) if payload.get("argos_packages_dir") else None
            ),
        )
        if not engine.supports_pair(src_lang, tgt_lang):
            raise AppError(
                "TRANSLATION_PAIR_UNSUPPORTED",
                f"Translation pair '{src_lang} -> {tgt_lang}' is not supported by backend '{engine.backend_name}'.",
                status_code=400,
            )
        source_segments = [
            replace(
                s,
                translated_text=None,
                flags=[f for f in s.flags if f not in _OLD_TRANSLATION_FLAGS],
            )
            for s in saved.segments
        ]
        kept = [s for s in source_segments if not s.discarded]
        t0 = time.perf_counter()
        translated, _ = translate_segments(
            engine=engine,
            segments=kept,
            source_lang=src_lang,
            target_lang=tgt_lang,
            max_tokens=int(payload.get("translation_max_tokens", 256)),
            on_progress=_stage_progress(event_queue, "translating", 1, 95),
        )
        seconds = round(time.perf_counter() - t0, 3)
        by_id = {s.id: s.translated_text for s in translated}
        segments = [replace(s, translated_text=by_id.get(s.id)) if not s.discarded else s for s in source_segments]
        _new_translation_in_originals(segments)

        event_queue.put({"type": "progress", "stage": "finalizing", "progress_pct": 95})
        metrics = dict(saved.metrics or {})
        stage_seconds = dict(metrics.get("stage_seconds") or {})
        stage_seconds["translating"] = seconds
        metrics["stage_seconds"] = stage_seconds
        if saved.duration_seconds:
            metrics["rtf"] = round(sum(stage_seconds.values()) / max(0.001, saved.duration_seconds), 4)
        engine_info = {**(saved.engine or {}), "translation": engine.backend_name}
        options = {**(saved.options or {}), "translate_to": tgt_lang, "translator": backend}
        result = replace(
            saved,
            segments=segments,
            translated_to=tgt_lang,
            translation_backend=engine.backend_name,
            translated_full_text=" ".join(
                (s.translated_text or "").strip() for s in segments if not s.discarded and (s.translated_text or "").strip()
            ),
            warnings=[w for w in saved.warnings if not str(w.get("code", "")).startswith("TRANSLATION_")],
            options=options,
            engine=engine_info,
            metrics=metrics,
            # Whoever has the transcript open must load it again before changing it
            revision=saved.revision + 1,
        )
        write_result_json(result_path, result)
        event_queue.put(
            {
                "type": "completed",
                "detected_language": saved.detected_language,
                "language_probability": saved.language_probability,
                "duration_seconds": saved.duration_seconds,
                "media_type": str(payload.get("known_media_type") or "audio"),
                "engine": engine_info,
                "metrics": metrics,
                "warnings": [w for w in existing_warnings if not str(w.get("code", "")).startswith("TRANSLATION_")],
                "playback_generated": False,
            }
        )
    except AppError as exc:
        event_queue.put({"type": "failed", "error_code": exc.code, "error_message": exc.message})
    except Exception as exc:  # noqa: BLE001
        kind = "oom" if _is_oom_error(exc) else "failed"
        code = "OOM_ERROR" if kind == "oom" else "TRANSLATION_FAILED"
        event_queue.put({"type": kind, "error_code": code, "error_message": f"{type(exc).__name__}: {exc}"[:500]})
