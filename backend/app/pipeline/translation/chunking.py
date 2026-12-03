from __future__ import annotations

import re
from dataclasses import dataclass

from app.pipeline.types import Segment

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?…])\s+")


@dataclass
class TranslationBlock:
    """Context block of consecutive segments sharing a single speaker (§3.2-4)."""

    segments: list[Segment]
    text: str
    speaker: str | None


def estimate_tokens(text: str) -> int:
    """Approximate token count for batching within TRANSLATION_MAX_TOKENS."""
    words = text.split()
    if not words:
        return 0
    return max(1, int(round(len(words) * 1.35)))


def group_segments_for_translation(
    segments: list[Segment],
    max_tokens: int = 256,
    pause_threshold: float = 0.7,
) -> list[TranslationBlock]:
    """Group segments into context blocks without ever crossing speaker boundaries."""
    if not segments:
        return []

    blocks: list[TranslationBlock] = []
    cur_segments: list[Segment] = []
    cur_tokens = 0
    cur_speaker: str | None = None

    def _flush() -> None:
        nonlocal cur_segments, cur_tokens
        if not cur_segments:
            return
        joined = " ".join(s.text.strip() for s in cur_segments if s.text.strip()).strip()
        blocks.append(
            TranslationBlock(
                segments=list(cur_segments),
                text=joined,
                speaker=cur_speaker,
            )
        )
        cur_segments = []
        cur_tokens = 0

    for seg in segments:
        seg_tokens = max(1, estimate_tokens(seg.text)) if seg.text.strip() else 0
        if not cur_segments:
            cur_segments = [seg]
            cur_tokens = seg_tokens
            cur_speaker = seg.speaker
            continue

        prev = cur_segments[-1]
        pause = max(0.0, seg.start - prev.end)
        ends_sentence = prev.text.rstrip().endswith((".", "!", "?", "…"))

        should_split = (
            seg.speaker != cur_speaker
            or pause >= pause_threshold
            or (cur_tokens + seg_tokens) > max_tokens
            or (ends_sentence and cur_tokens >= max(1, max_tokens // 2))
        )
        if should_split:
            _flush()
            cur_segments = [seg]
            cur_tokens = seg_tokens
            cur_speaker = seg.speaker
        else:
            cur_segments.append(seg)
            cur_tokens += seg_tokens

    _flush()
    return blocks


def redistribute_translation(
    block_segments: list[Segment],
    translated_block: str,
) -> list[str]:
    """Redistribute translated block text back across its constituent segments (§3.2-4)."""
    n_segs = len(block_segments)
    if n_segs == 0:
        return []
    cleaned = translated_block.strip()
    if n_segs == 1:
        return [cleaned]
    if not cleaned:
        return [""] * n_segs

    sentences = [s.strip() for s in _SENTENCE_SPLIT_RE.split(cleaned) if s.strip()]
    if len(sentences) == n_segs:
        return sentences

    words = cleaned.split()
    n_words = len(words)
    total_chars = sum(max(1, len(seg.text.strip())) for seg in block_segments)

    parts: list[str] = []
    cursor = 0
    acc_chars = 0
    for idx, seg in enumerate(block_segments):
        remaining_segs = n_segs - idx
        if idx == n_segs - 1:
            parts.append(" ".join(words[cursor:]))
            break
        acc_chars += max(1, len(seg.text.strip()))
        target_end = int(round(n_words * (acc_chars / total_chars)))
        enough_words = (n_words - cursor) >= remaining_segs
        min_end = cursor + 1 if enough_words else cursor
        max_end = n_words - (remaining_segs - 1) if enough_words else n_words
        end_idx = max(min_end, min(max_end, target_end))
        parts.append(" ".join(words[cursor:end_idx]))
        cursor = end_idx

    return parts
