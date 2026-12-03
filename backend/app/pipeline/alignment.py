from __future__ import annotations

from pathlib import Path
from typing import Protocol

from app.pipeline.types import Segment, WordTiming


class AlignmentEngine(Protocol):
    """Optional forced-alignment adapter (§3.2-3, off by default)."""

    def align(
        self,
        audio_path: Path,
        segments: list[Segment],
        language: str,
        device: str = "cpu",
    ) -> tuple[list[Segment], list[dict[str, str]]]: ...


class NullAlignmentEngine:
    """Passthrough aligner used when ALIGNER_BACKEND=none."""

    def align(
        self,
        audio_path: Path,
        segments: list[Segment],
        language: str,
        device: str = "cpu",
    ) -> tuple[list[Segment], list[dict[str, str]]]:
        return segments, []


class WhisperXAlignmentEngine:
    """Lazy WhisperX forced-alignment adapter; degrades with ALIGNMENT_UNAVAILABLE warning."""

    def align(
        self,
        audio_path: Path,
        segments: list[Segment],
        language: str,
        device: str = "cpu",
    ) -> tuple[list[Segment], list[dict[str, str]]]:
        try:
            import torch  # noqa: PLC0415
            import whisperx  # noqa: PLC0415
        except ImportError:
            return segments, [
                {
                    "code": "ALIGNMENT_UNAVAILABLE",
                    "message": "Optional alignment extra (whisperx) is not installed; skipping forced alignment.",
                }
            ]

        try:
            align_model, metadata = whisperx.load_align_model(
                language_code=language,
                device=device,
            )
            audio = whisperx.load_audio(str(audio_path))
            raw_segments = [
                {"start": s.start, "end": s.end, "text": s.text} for s in segments
            ]
            aligned = whisperx.align(
                raw_segments,
                align_model,
                metadata,
                audio,
                device,
                return_char_alignments=False,
            )
            aligned_segments: list[Segment] = []
            for idx, (orig, raw_out) in enumerate(
                zip(segments, aligned.get("segments", []), strict=False)
            ):
                new_words = [
                    WordTiming(
                        start=float(w.get("start", orig.start)),
                        end=float(w.get("end", orig.end)),
                        word=str(w.get("word", "")),
                        probability=float(w.get("score", 1.0)),
                    )
                    for w in raw_out.get("words", [])
                    if "start" in w and "end" in w
                ]
                aligned_segments.append(
                    Segment(
                        id=idx,
                        source_segment_id=orig.source_segment_id,
                        start=orig.start,
                        end=orig.end,
                        text=orig.text,
                        speaker=orig.speaker,
                        translated_text=orig.translated_text,
                        avg_logprob=orig.avg_logprob,
                        no_speech_prob=orig.no_speech_prob,
                        flags=list(orig.flags),
                        words=new_words or list(orig.words),
                    )
                )
            del align_model
            if device == "cuda" and torch.cuda.is_available():
                torch.cuda.empty_cache()
            return aligned_segments or segments, []
        except Exception as exc:  # noqa: BLE001
            return segments, [
                {
                    "code": "ALIGNMENT_UNAVAILABLE",
                    "message": f"Forced alignment unavailable for language '{language}': {exc}",
                }
            ]
