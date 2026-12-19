from __future__ import annotations

import dataclasses
import json

from app.core.errors import AppError
from app.pipeline.subtitles import build_subtitle_cues
from app.pipeline.types import JobResultPayload


def _format_timestamp(seconds: float, ms_sep: str) -> str:
    total_ms = max(0, int(round(seconds * 1000)))
    hours, rem = divmod(total_ms, 3_600_000)
    minutes, rem = divmod(rem, 60_000)
    secs, ms = divmod(rem, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}{ms_sep}{ms:03d}"


def ensure_variant_available(result: JobResultPayload, variant: str) -> None:
    if variant not in {"original", "translated"}:
        raise AppError("VALIDATION_ERROR", f"Unsupported variant '{variant}'.", status_code=422)
    if variant == "translated":
        has_tr = bool(result.translated_to) or any(s.translated_text for s in result.segments)
        if not has_tr:
            raise AppError(
                "TRANSLATION_NOT_AVAILABLE",
                "This job does not contain a translation.",
                status_code=409,
            )


def _export_txt(result: JobResultPayload, variant: str, include_speakers: bool) -> str:
    if not include_speakers:
        if variant == "translated":
            if result.translated_full_text is not None:
                return result.translated_full_text.strip() + "\n"
            return " ".join((s.translated_text or "").strip() for s in result.segments if s.translated_text).strip() + "\n"
        return result.full_text.strip() + "\n"

    paragraphs: list[str] = []
    current_speaker: str | None = None
    current_parts: list[str] = []

    def _flush() -> None:
        if not current_parts:
            return
        body = " ".join(current_parts).strip()
        label = result.resolve_speaker_name(current_speaker)
        if label:
            paragraphs.append(f"[{label}] {body}")
        else:
            paragraphs.append(body)
        current_parts.clear()

    for seg in result.segments:
        text = (seg.translated_text if variant == "translated" else seg.text) or ""
        text = text.strip()
        if not text:
            continue
        if seg.speaker != current_speaker and current_parts:
            _flush()
        current_speaker = seg.speaker
        current_parts.append(text)
    _flush()
    return "\n\n".join(paragraphs) + ("\n" if paragraphs else "")


def _export_srt(
    result: JobResultPayload,
    variant: str,
    include_speakers: bool,
    max_chars_per_line: int,
    max_lines: int,
    min_duration: float,
    max_duration: float,
) -> str:
    cues = build_subtitle_cues(
        result,
        variant=variant,
        max_chars_per_line=max_chars_per_line,
        max_lines=max_lines,
        min_duration=min_duration,
        max_duration=max_duration,
    )
    blocks: list[str] = []
    for idx, cue in enumerate(cues, start=1):
        start_ts = _format_timestamp(cue.start, ",")
        end_ts = _format_timestamp(cue.end, ",")
        lines = list(cue.lines)
        label = result.resolve_speaker_name(cue.speaker) if include_speakers else None
        if include_speakers and label and lines:
            lines[0] = f"[{label}] {lines[0]}"
        blocks.append(f"{idx}\n{start_ts} --> {end_ts}\n" + "\n".join(lines))
    return "\n\n".join(blocks) + ("\n" if blocks else "")


def _export_vtt(
    result: JobResultPayload,
    variant: str,
    include_speakers: bool,
    max_chars_per_line: int,
    max_lines: int,
    min_duration: float,
    max_duration: float,
) -> str:
    cues = build_subtitle_cues(
        result,
        variant=variant,
        max_chars_per_line=max_chars_per_line,
        max_lines=max_lines,
        min_duration=min_duration,
        max_duration=max_duration,
    )
    blocks: list[str] = ["WEBVTT"]
    for cue in cues:
        start_ts = _format_timestamp(cue.start, ".")
        end_ts = _format_timestamp(cue.end, ".")
        lines = list(cue.lines)
        label = result.resolve_speaker_name(cue.speaker) if include_speakers else None
        if include_speakers and label and lines:
            lines[0] = f"<v {label}>{lines[0]}"
        blocks.append(f"{start_ts} --> {end_ts}\n" + "\n".join(lines))
    return "\n\n".join(blocks) + "\n"


def for_export(result: JobResultPayload) -> JobResultPayload:
    # Segments the person removed as invented never reach an export
    if any(seg.discarded for seg in result.segments):
        result = dataclasses.replace(result, segments=[seg for seg in result.segments if not seg.discarded])
    # Voices added by hand that never got a fragment are not part of the recording
    used = {seg.speaker for seg in result.segments if seg.speaker}
    if any(str(e.get("id") or "") not in used for e in result.speakers):
        result = dataclasses.replace(
            result,
            speakers=[e for e in result.speakers if str(e.get("id") or "") in used],
            speaker_names={k: v for k, v in result.speaker_names.items() if k in used},
        )
    return result


def export_result(
    result: JobResultPayload,
    fmt: str,
    variant: str = "original",
    include_speakers: bool = False,
    max_chars_per_line: int = 42,
    max_lines: int = 2,
    min_duration: float = 1.0,
    max_duration: float = 7.0,
) -> tuple[str, str]:
    fmt_norm = fmt.lower()
    if fmt_norm not in {"txt", "srt", "vtt", "json"}:
        raise AppError("VALIDATION_ERROR", f"Unsupported export format '{fmt}'.", status_code=422)

    result = for_export(result)
    if fmt_norm != "json":
        ensure_variant_available(result, variant)

    if fmt_norm == "txt":
        return _export_txt(result, variant, include_speakers), "text/plain; charset=utf-8"
    if fmt_norm == "srt":
        return (
            _export_srt(
                result,
                variant,
                include_speakers,
                max_chars_per_line,
                max_lines,
                min_duration,
                max_duration,
            ),
            "application/x-subrip; charset=utf-8",
        )
    if fmt_norm == "vtt":
        return (
            _export_vtt(
                result,
                variant,
                include_speakers,
                max_chars_per_line,
                max_lines,
                min_duration,
                max_duration,
            ),
            "text/vtt; charset=utf-8",
        )
    return json.dumps(result.to_dict(include_words=True), ensure_ascii=False, indent=2) + "\n", "application/json; charset=utf-8"
