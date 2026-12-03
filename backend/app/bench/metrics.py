from __future__ import annotations

import itertools
from collections import Counter

from app.bench.normalize import normalize_text
from app.pipeline.diarization import SpeakerTurn


def _edit_distance(seq_a: list[str], seq_b: list[str]) -> int:
    if not seq_a:
        return len(seq_b)
    if not seq_b:
        return len(seq_a)
    prev = list(range(len(seq_b) + 1))
    for i, item_a in enumerate(seq_a, start=1):
        curr = [i]
        for j, item_b in enumerate(seq_b, start=1):
            cost = 0 if item_a == item_b else 1
            curr.append(min(curr[-1] + 1, prev[j] + 1, prev[j - 1] + cost))
        prev = curr
    return prev[-1]


def compute_wer(reference: str, hypothesis: str) -> float:
    """Compute Word Error Rate after normalized text cleanup."""
    ref_norm = normalize_text(reference)
    hyp_norm = normalize_text(hypothesis)
    if not ref_norm and not hyp_norm:
        return 0.0
    if not ref_norm:
        return 1.0
    try:
        import jiwer  # noqa: PLC0415

        return float(jiwer.wer(ref_norm, hyp_norm))
    except ImportError:
        ref_words = ref_norm.split()
        hyp_words = hyp_norm.split()
        return _edit_distance(ref_words, hyp_words) / float(len(ref_words))


def compute_cer(reference: str, hypothesis: str) -> float:
    """Compute Character Error Rate after normalized text cleanup."""
    ref_norm = normalize_text(reference)
    hyp_norm = normalize_text(hypothesis)
    if not ref_norm and not hyp_norm:
        return 0.0
    if not ref_norm:
        return 1.0
    try:
        import jiwer  # noqa: PLC0415

        return float(jiwer.cer(ref_norm, hyp_norm))
    except ImportError:
        ref_chars = list(ref_norm)
        hyp_chars = list(hyp_norm)
        return _edit_distance(ref_chars, hyp_chars) / float(len(ref_chars))


def compute_chrf(reference: str, hypothesis: str, *, n_max: int = 6, beta: float = 2.0) -> float:
    """Compute sentence-level chrF score (0-100 scale)."""
    ref = reference.strip()
    hyp = hypothesis.strip()
    if not ref and not hyp:
        return 100.0
    if not ref or not hyp:
        return 0.0
    try:
        import sacrebleu  # noqa: PLC0415

        return float(sacrebleu.sentence_chrf(hyp, [ref]).score)
    except ImportError:
        ref_clean = "".join(ref.split())
        hyp_clean = "".join(hyp.split())
        if not ref_clean or not hyp_clean:
            return 0.0
        scores: list[float] = []
        for n in range(1, n_max + 1):
            ref_ngrams = Counter(
                ref_clean[i : i + n] for i in range(max(0, len(ref_clean) - n + 1))
            )
            hyp_ngrams = Counter(
                hyp_clean[i : i + n] for i in range(max(0, len(hyp_clean) - n + 1))
            )
            if not ref_ngrams or not hyp_ngrams:
                continue
            overlap = sum(min(cnt, hyp_ngrams[g]) for g, cnt in ref_ngrams.items())
            prec = overlap / float(sum(hyp_ngrams.values()))
            rec = overlap / float(sum(ref_ngrams.values()))
            if prec == 0.0 or rec == 0.0:
                scores.append(0.0)
            else:
                b2 = beta * beta
                scores.append((1.0 + b2) * prec * rec / (b2 * prec + rec))
        return round((sum(scores) / float(len(scores))) * 100.0, 4) if scores else 0.0


def parse_rttm(text: str) -> list[SpeakerTurn]:
    """Parse standard NIST RTTM speaker annotations into SpeakerTurn objects."""
    turns: list[SpeakerTurn] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith(";"):
            continue
        parts = line.split()
        if len(parts) < 8 or parts[0].upper() != "SPEAKER":
            continue
        start = float(parts[3])
        duration = float(parts[4])
        speaker = parts[7]
        if duration > 0.0:
            turns.append(SpeakerTurn(start=start, end=start + duration, speaker=speaker))
    return sorted(turns, key=lambda t: (t.start, t.end))


def _active_speakers(intervals: list[SpeakerTurn], t0: float, t1: float) -> set[str]:
    mid = (t0 + t1) * 0.5
    return {t.speaker for t in intervals if t.start <= mid <= t.end}


def _in_collar(t0: float, t1: float, ref_turns: list[SpeakerTurn], collar: float) -> bool:
    if collar <= 0.0:
        return False
    half = collar * 0.5
    mid = (t0 + t1) * 0.5
    for turn in ref_turns:
        if abs(mid - turn.start) < half or abs(mid - turn.end) < half:
            return True
    return False


def compute_der(
    ref_turns: list[SpeakerTurn],
    hyp_turns: list[SpeakerTurn],
    *,
    collar: float = 0.25,
) -> float:
    """Compute permutation-invariant Diarization Error Rate (DER) with optional collar."""
    if not ref_turns:
        return 0.0 if not hyp_turns else 1.0

    boundaries: set[float] = set()
    half_collar = max(0.0, collar * 0.5)
    for turn in ref_turns:
        boundaries.add(turn.start)
        boundaries.add(turn.end)
        if half_collar > 0.0:
            boundaries.update(
                [
                    max(0.0, turn.start - half_collar),
                    turn.start + half_collar,
                    max(0.0, turn.end - half_collar),
                    turn.end + half_collar,
                ]
            )
    for turn in hyp_turns:
        boundaries.add(turn.start)
        boundaries.add(turn.end)

    points = sorted(boundaries)
    ref_labels = sorted({t.speaker for t in ref_turns})
    hyp_labels = sorted({t.speaker for t in hyp_turns})

    segments_info: list[tuple[float, set[str], set[str]]] = []
    total_ref_speech = 0.0
    for a, b in zip(points, points[1:], strict=False):
        dur = b - a
        if dur <= 1e-9:
            continue
        if _in_collar(a, b, ref_turns, collar):
            continue
        refs = _active_speakers(ref_turns, a, b)
        hyps = _active_speakers(hyp_turns, a, b)
        if refs or hyps:
            total_ref_speech += dur * len(refs)
            segments_info.append((dur, refs, hyps))

    if total_ref_speech <= 0.0:
        return 0.0

    # Find optimal bijection / mapping between hyp_labels and ref_labels minimizing confusion
    overlap_matrix: dict[tuple[str, str], float] = {
        (h, r): 0.0 for h in hyp_labels for r in ref_labels
    }
    for dur, refs, hyps in segments_info:
        for h in hyps:
            for r in refs:
                overlap_matrix[(h, r)] += dur

    mapping: dict[str, str] = {}
    if len(ref_labels) <= 7 and len(hyp_labels) <= 7:
        best_match_dur = -1.0
        if len(hyp_labels) <= len(ref_labels):
            for perm in itertools.permutations(ref_labels, len(hyp_labels)):
                cand = {h: r for h, r in zip(hyp_labels, perm, strict=True)}
                score = sum(overlap_matrix[(h, r)] for h, r in cand.items())
                if score > best_match_dur:
                    best_match_dur = score
                    mapping = cand
        else:
            for perm in itertools.permutations(hyp_labels, len(ref_labels)):
                cand = {h: r for h, r in zip(perm, ref_labels, strict=True)}
                score = sum(overlap_matrix[(h, r)] for h, r in cand.items())
                if score > best_match_dur:
                    best_match_dur = score
                    mapping = cand
    else:
        used_r: set[str] = set()
        for h, r in sorted(
            overlap_matrix.keys(), key=lambda pair: overlap_matrix[pair], reverse=True
        ):
            if h not in mapping and r not in used_r and overlap_matrix[(h, r)] > 0.0:
                mapping[h] = r
                used_r.add(r)

    total_error = 0.0
    for dur, refs, hyps in segments_info:
        mapped_hyps = {mapping.get(h, f"__unmapped_{h}") for h in hyps}
        matched = len(refs & mapped_hyps)
        missed = max(0, len(refs) - len(hyps))
        fa = max(0, len(hyps) - len(refs))
        confusion = len(refs) - matched - missed
        total_error += dur * (missed + fa + confusion)

    return round(total_error / total_ref_speech, 6)
