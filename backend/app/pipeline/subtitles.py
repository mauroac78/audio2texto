from __future__ import annotations

from dataclasses import dataclass

from app.pipeline.types import JobResultPayload, WordTiming

_PUNCT_BREAK = (".", "!", "?", ";", ":")
_PAUSE_THRESHOLD = 0.7


@dataclass(frozen=True)
class SubtitleCue:
    start: float
    end: float
    lines: list[str]
    speaker: str | None = None


def _wrap_text(text: str, max_chars_per_line: int, max_lines: int) -> list[str]:
    words = text.strip().split()
    if not words:
        return []
    lines: list[str] = []
    current = words[0]
    for word in words[1:]:
        if len(current) + 1 + len(word) <= max_chars_per_line:
            current = f"{current} {word}"
        else:
            lines.append(current)
            current = word
    lines.append(current)
    if len(lines) <= max_lines:
        return lines
    # Collapse overflow into last allowed line if invoked directly on a segment
    head = lines[: max_lines - 1]
    tail = " ".join(lines[max_lines - 1 :])
    return [*head, tail]


def _fits_in_cue(words: list[str], max_chars_per_line: int, max_lines: int) -> bool:
    if not words:
        return True
    lines: list[str] = []
    current = words[0]
    for w in words[1:]:
        if len(current) + 1 + len(w) <= max_chars_per_line:
            current = f"{current} {w}"
        else:
            lines.append(current)
            current = w
    lines.append(current)
    return len(lines) <= max_lines and all(len(line) <= max_chars_per_line for line in lines)


def build_subtitle_cues(
    result: JobResultPayload,
    variant: str = "original",
    max_chars_per_line: int = 42,
    max_lines: int = 2,
    min_duration: float = 1.0,
    max_duration: float = 7.0,
) -> list[SubtitleCue]:
    if variant == "translated":
        cues: list[SubtitleCue] = []
        for seg in result.segments:
            text = (seg.translated_text or "").strip()
            if not text:
                continue
            lines = _wrap_text(text, max_chars_per_line, max_lines)
            cues.append(
                SubtitleCue(start=seg.start, end=seg.end, lines=lines, speaker=seg.speaker)
            )
        return cues

    # Original variant: prefer word-level segmentation when word timings exist
    all_words: list[WordTiming] = []
    for seg in result.segments:
        if seg.words:
            for w in seg.words:
                all_words.append(
                    WordTiming(
                        start=w.start,
                        end=w.end,
                        word=w.word.strip(),
                        probability=w.probability,
                        speaker=w.speaker or seg.speaker,
                    )
                )
        elif seg.text.strip():
            # Fallback to segment-level cue if words are missing
            all_words.append(
                WordTiming(
                    start=seg.start,
                    end=seg.end,
                    word=seg.text.strip(),
                    probability=1.0,
                    speaker=seg.speaker,
                )
            )

    if not all_words:
        return []

    cues = []
    buf: list[WordTiming] = []

    def _flush() -> None:
        if not buf:
            return
        start = buf[0].start
        end = max(buf[-1].end, start + 0.05)
        text = " ".join(w.word for w in buf if w.word)
        lines = _wrap_text(text, max_chars_per_line, max_lines)
        cues.append(SubtitleCue(start=start, end=end, lines=lines, speaker=buf[0].speaker))
        buf.clear()

    for w in all_words:
        if not w.word:
            continue
        if not buf:
            buf.append(w)
            continue

        prev = buf[-1]
        speaker_changed = w.speaker != prev.speaker
        long_pause = (w.start - prev.end) >= _PAUSE_THRESHOLD
        candidate_words = [item.word for item in buf] + [w.word]
        duration_exceeded = (w.end - buf[0].start) > max_duration
        text_exceeded = not _fits_in_cue(candidate_words, max_chars_per_line, max_lines)
        punct_after_min = (
            prev.word.endswith(_PUNCT_BREAK) and (prev.end - buf[0].start) >= min_duration
        )

        if speaker_changed or long_pause or duration_exceeded or text_exceeded or punct_after_min:
            _flush()
        buf.append(w)

    _flush()
    return cues
