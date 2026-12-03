from __future__ import annotations

import inspect
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from app.pipeline.types import Segment, TranscriptionOutput, WordTiming


@dataclass(frozen=True)
class TranscriptionRequest:
    audio_path: Path
    duration_seconds: float
    model_size: str
    language: str | None = None
    initial_prompt: str | None = None
    hotwords: str | None = None
    beam_size: int = 5
    asr_mode: str = "sequential"
    batch_size: int = 8
    device: str = "cpu"
    compute_type: str = "int8"
    lang_detect_windows: int = 3
    lang_confidence_warn: float = 0.5


class TranscriptionEngine(Protocol):
    def transcribe(
        self,
        request: TranscriptionRequest,
        on_progress: Callable[[float], None] | None = None,
    ) -> TranscriptionOutput: ...


def flag_hallucinations(
    segments: list[Segment],
    repeat_threshold: int = 3,
    min_avg_logprob: float = -1.2,
    max_no_speech_prob: float = 0.85,
) -> bool:
    """Mark suspected hallucinated segments without deleting them (§3.2-2)."""
    any_flagged = False
    last_norm = ""
    streak = 0
    for seg in segments:
        norm = " ".join(seg.text.lower().split())
        if norm and norm == last_norm:
            streak += 1
        else:
            last_norm = norm
            streak = 1

        is_suspect = False
        if streak >= repeat_threshold:
            is_suspect = True
        if (
            seg.avg_logprob is not None
            and seg.no_speech_prob is not None
            and seg.avg_logprob < min_avg_logprob
            and seg.no_speech_prob > max_no_speech_prob
        ):
            is_suspect = True

        if is_suspect:
            if "possible_hallucination" not in seg.flags:
                seg.flags.append("possible_hallucination")
            any_flagged = True
    return any_flagged


class FakeTranscriptionEngine:
    """Deterministic lightweight engine for Level 1 unit/contract/integration tests."""

    def __init__(
        self,
        detected_language: str = "es",
        language_probability: float = 0.97,
        text: str = "Hola mundo desde Audio2text.",
    ) -> None:
        self.detected_language = detected_language
        self.language_probability = language_probability
        self.text = text

    def transcribe(
        self,
        request: TranscriptionRequest,
        on_progress: Callable[[float], None] | None = None,
    ) -> TranscriptionOutput:
        lang = request.language or self.detected_language
        prob = 1.0 if request.language else self.language_probability
        dur = max(0.5, request.duration_seconds)
        tokens = self.text.split()
        step = dur / max(1, len(tokens))
        words = [
            WordTiming(
                start=round(i * step, 3),
                end=round((i + 1) * step, 3),
                word=tok,
                probability=0.98,
            )
            for i, tok in enumerate(tokens)
        ]
        segments = [
            Segment(
                id=0,
                source_segment_id=0,
                start=0.0,
                end=round(dur, 3),
                text=self.text,
                avg_logprob=-0.12,
                no_speech_prob=0.01,
                words=words,
            )
        ]
        if on_progress is not None:
            on_progress(1.0)

        warnings: list[dict[str, str]] = []
        if prob < request.lang_confidence_warn:
            warnings.append(
                {
                    "code": "LOW_LANGUAGE_CONFIDENCE",
                    "message": f"Detected language '{lang}' with low confidence ({prob:.2f}).",
                }
            )
        if flag_hallucinations(segments):
            warnings.append(
                {
                    "code": "POSSIBLE_HALLUCINATIONS",
                    "message": "One or more segments were flagged as possible hallucinations.",
                }
            )

        return TranscriptionOutput(
            detected_language=lang,
            language_probability=prob,
            segments=segments,
            warnings=warnings,
            engine_info={
                "asr": "fake-asr 1.0",
                "model": request.model_size,
                "device": request.device,
                "compute_type": request.compute_type,
            },
            model_load_seconds=0.001,
        )


class FasterWhisperEngine:
    """Production ASR adapter backed by faster-whisper (lazy-imported only in worker child)."""

    def __init__(self, models_dir: Path, offline: bool = True) -> None:
        self.models_dir = models_dir
        self.offline = offline

    def _resolve_model_target(self, model_size: str) -> str:
        cached = self.models_dir / "asr" / f"whisper-{model_size}"
        if cached.exists() and any(cached.iterdir()):
            return str(cached)
        return model_size

    def transcribe(
        self,
        request: TranscriptionRequest,
        on_progress: Callable[[float], None] | None = None,
    ) -> TranscriptionOutput:
        # Lazy imports keep ML libraries completely out of the API process (§2)
        import ctranslate2
        import faster_whisper
        from faster_whisper import BatchedInferencePipeline, WhisperModel

        load_start = time.perf_counter()
        target = self._resolve_model_target(request.model_size)
        model = WhisperModel(
            target,
            device=request.device,
            compute_type=request.compute_type,
            download_root=str(self.models_dir / "asr"),
            local_files_only=self.offline,
        )
        model_load_seconds = time.perf_counter() - load_start

        condition_on_previous = request.duration_seconds <= 600.0
        kwargs: dict = {
            "language": request.language,
            "beam_size": request.beam_size,
            "vad_filter": True,
            "word_timestamps": True,
            "condition_on_previous_text": condition_on_previous,
            "initial_prompt": request.initial_prompt,
            "hotwords": request.hotwords,
        }

        if request.asr_mode == "batched" and request.device == "cuda":
            pipeline = BatchedInferencePipeline(model=model)
            sig = inspect.signature(pipeline.transcribe)
            kwargs["batch_size"] = request.batch_size
            if "language_detection_segments" in sig.parameters:
                kwargs["language_detection_segments"] = request.lang_detect_windows
            filtered = {k: v for k, v in kwargs.items() if k in sig.parameters and v is not None}
            seg_iter, info = pipeline.transcribe(str(request.audio_path), **filtered)
        else:
            sig = inspect.signature(model.transcribe)
            if "language_detection_segments" in sig.parameters:
                kwargs["language_detection_segments"] = request.lang_detect_windows
            filtered = {k: v for k, v in kwargs.items() if k in sig.parameters and v is not None}
            seg_iter, info = model.transcribe(str(request.audio_path), **filtered)

        segments: list[Segment] = []
        duration = max(0.001, request.duration_seconds)
        for idx, raw_seg in enumerate(seg_iter):
            words = [
                WordTiming(
                    start=float(w.start),
                    end=float(w.end),
                    word=str(w.word).strip(),
                    probability=float(getattr(w, "probability", 1.0)),
                )
                for w in (getattr(raw_seg, "words", None) or [])
            ]
            segments.append(
                Segment(
                    id=idx,
                    source_segment_id=idx,
                    start=float(raw_seg.start),
                    end=float(raw_seg.end),
                    text=str(raw_seg.text).strip(),
                    avg_logprob=getattr(raw_seg, "avg_logprob", None),
                    no_speech_prob=getattr(raw_seg, "no_speech_prob", None),
                    words=words,
                )
            )
            if on_progress is not None:
                on_progress(min(1.0, max(0.0, float(raw_seg.end) / duration)))

        detected_lang = str(getattr(info, "language", request.language or "unknown"))
        lang_prob = float(getattr(info, "language_probability", 1.0))

        warnings: list[dict[str, str]] = []
        if request.language is None and lang_prob < request.lang_confidence_warn:
            warnings.append(
                {
                    "code": "LOW_LANGUAGE_CONFIDENCE",
                    "message": f"Detected language '{detected_lang}' with low confidence ({lang_prob:.2f}).",
                }
            )
        if flag_hallucinations(segments):
            warnings.append(
                {
                    "code": "POSSIBLE_HALLUCINATIONS",
                    "message": "One or more segments were flagged as possible hallucinations.",
                }
            )

        return TranscriptionOutput(
            detected_language=detected_lang,
            language_probability=lang_prob,
            segments=segments,
            warnings=warnings,
            engine_info={
                "asr": f"faster-whisper {getattr(faster_whisper, '__version__', 'unknown')}",
                "ctranslate2": getattr(ctranslate2, "__version__", "unknown"),
                "model": request.model_size,
                "device": request.device,
                "compute_type": request.compute_type,
                "asr_mode": request.asr_mode,
            },
            model_load_seconds=round(model_load_seconds, 3),
        )
