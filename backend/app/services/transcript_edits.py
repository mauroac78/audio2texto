"""Manual corrections to a finished transcript (F42).

Every change goes through :func:`locked_result`, which serializes read-modify-write cycles
on one ``result.json`` (threads and processes alike) and checks the caller's revision so two
browser windows never silently overwrite each other.
"""

from __future__ import annotations

import copy
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.core.errors import AppError
from app.pipeline.result_store import read_result_json, write_result_json
from app.pipeline.types import JobResultPayload, Segment, WordTiming

MAX_SEGMENT_TEXT = 2000
REVIEW_FLAG = "possible_hallucination"
REVIEWED_FLAG = "reviewed"
# A part of a split fragment that did not keep the translation: someone has to translate it
TRANSLATION_PENDING_FLAG = "translation_pending"
# The split part that kept the whole translation: it also says what the other parts say
TRANSLATION_CHECK_FLAG = "translation_check"
TRANSLATION_FLAGS = (TRANSLATION_PENDING_FLAG, TRANSLATION_CHECK_FLAG)

_thread_locks: dict[str, threading.Lock] = {}
_thread_locks_guard = threading.Lock()


def _thread_lock_for(path: Path) -> threading.Lock:
    key = str(path.resolve())
    with _thread_locks_guard:
        lock = _thread_locks.get(key)
        if lock is None:
            lock = threading.Lock()
            _thread_locks[key] = lock
        return lock


@contextmanager
def _file_lock(lock_path: Path) -> Iterator[None]:
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a+b") as fh:
        try:
            import fcntl  # POSIX (the Docker image)

            fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        except ImportError:  # Windows dev runs: the thread lock already covers one process
            yield


@contextmanager
def locked_result(
    result_path: Path,
    base_revision: int | None = None,
    publish: Callable[[Path], None] | None = None,
) -> Iterator[JobResultPayload]:
    """Yield the parsed result; on normal exit bump ``revision`` and persist it atomically.

    ``publish`` sends the saved file where other processes read it (the Modal Volume), still
    under the lock so two edits reach it in the order they were made.
    """
    with _thread_lock_for(result_path), _file_lock(result_path.with_suffix(".lock")):
        result = read_result_json(result_path)
        if base_revision is not None and base_revision != result.revision:
            raise AppError(
                code="RESULT_CONFLICT",
                message=(
                    f"The transcript changed since revision {base_revision} "
                    f"(now {result.revision}). Reload it before editing."
                ),
                status_code=409,
                details={"revision": result.revision},
            )
        yield result
        result.revision += 1
        write_result_json(result_path, result)
        if publish is not None:
            publish(result_path)


def find_segment(result: JobResultPayload, segment_id: int) -> Segment:
    for seg in result.segments:
        if seg.id == segment_id:
            return seg
    raise AppError("NOT_FOUND", f"Segment {segment_id} does not exist in this transcript.", status_code=404)


def valid_speaker_ids(result: JobResultPayload) -> set[str]:
    return {str(s["id"]) for s in result.speakers if s.get("id")} | {
        s.speaker for s in result.segments if s.speaker
    }


def _snapshot(seg: Segment) -> dict[str, Any]:
    return {
        "text": seg.text,
        "translated_text": seg.translated_text,
        "speaker": seg.speaker,
        "flags": list(seg.flags),
        "words": [w.to_dict() for w in seg.words],
    }


def _ensure_original(seg: Segment) -> None:
    if seg.original is None:
        seg.original = _snapshot(seg)


def _clean_text(raw: str, field_label: str) -> str:
    cleaned = " ".join(raw.replace("\r", " ").split())
    if not cleaned:
        raise AppError("VALIDATION_ERROR", f"The {field_label} cannot be empty.", status_code=422)
    if len(cleaned) > MAX_SEGMENT_TEXT:
        raise AppError(
            "VALIDATION_ERROR",
            f"The {field_label} exceeds {MAX_SEGMENT_TEXT} characters.",
            status_code=422,
        )
    return cleaned


def _spread(tokens: list[str], start: float, end: float, lead: str, speaker: str | None) -> list[WordTiming]:
    """New words over [start, end], each taking time in proportion to its length."""
    span = max(0.0, end - start)
    weights = [len(t) + 1 for t in tokens]
    total = float(sum(weights))
    out: list[WordTiming] = []
    cursor = start
    for tok, weight in zip(tokens, weights):
        w_end = cursor + span * (weight / total)
        out.append(WordTiming(start=round(cursor, 3), end=round(w_end, 3), word=f"{lead}{tok}", probability=1.0, speaker=speaker))
        cursor = w_end
    if out:
        out[-1].end = round(max(end, start), 3)
    return out


def _copy_word(w: WordTiming, speaker: str | None) -> WordTiming:
    return WordTiming(start=w.start, end=w.end, word=w.word, probability=w.probability, speaker=speaker)


def retime_words(seg: Segment, new_text: str) -> list[WordTiming]:
    """Word timings for corrected text, so word-by-word highlighting keeps working.

    Same number of words: keep every timing and only swap the spelling (the common case of a
    misheard word). Otherwise only the words that changed get new timings, spread over the time
    the replaced words took; the words before and after keep their exact timings.
    """
    tokens = new_text.split()
    old = seg.words
    lead = " " if (old and old[0].word.startswith(" ")) else ""
    if old and len(old) == len(tokens):
        return [
            WordTiming(
                start=w.start,
                end=w.end,
                word=f"{lead}{tok}",
                probability=w.probability if w.word.strip() == tok else 1.0,
                speaker=seg.speaker,
            )
            for w, tok in zip(old, tokens)
        ]
    if not old or not tokens:
        return []
    old_tok = [w.word.strip() for w in old]
    limit = min(len(old), len(tokens))
    prefix = 0
    while prefix < limit and old_tok[prefix] == tokens[prefix]:
        prefix += 1
    suffix = 0
    while suffix < limit - prefix and old_tok[-1 - suffix] == tokens[-1 - suffix]:
        suffix += 1
    lo, hi = prefix, len(old) - suffix  # old words being replaced: old[lo:hi]
    if lo == hi:
        # Pure insertion: borrow the neighbours' time so the new words get some
        lo, hi = max(0, lo - 1), min(len(old), hi + 1)
    new_mid = tokens[lo : len(tokens) - (len(old) - hi)]
    kept_before = [_copy_word(w, seg.speaker) for w in old[:lo]]
    kept_after = [_copy_word(w, seg.speaker) for w in old[hi:]]
    if not new_mid:  # words deleted
        return kept_before + kept_after
    return kept_before + _spread(new_mid, old[lo].start, old[hi - 1].end, lead, seg.speaker) + kept_after


def recompute_texts(result: JobResultPayload) -> None:
    kept = [s for s in result.segments if not s.discarded]
    result.full_text = " ".join(s.text.strip() for s in kept if s.text.strip())
    # Only per-segment translations can be rebuilt; a document-level one is left as it is
    if any(s.translated_text for s in result.segments):
        result.translated_full_text = " ".join(
            (s.translated_text or "").strip() for s in kept if (s.translated_text or "").strip()
        )


def recompute_speaker_totals(result: JobResultPayload) -> None:
    if not result.speakers:
        return
    totals: dict[str, float] = {}
    for seg in result.segments:
        if seg.discarded or not seg.speaker:
            continue
        if seg.words:
            dur = max(0.0, seg.words[-1].end - seg.words[0].start)
        else:
            dur = max(0.0, seg.end - seg.start)
        totals[seg.speaker] = totals.get(seg.speaker, 0.0) + dur
    for entry in result.speakers:
        sid = str(entry.get("id") or "")
        if sid:
            entry["total_speech_seconds"] = round(totals.get(sid, 0.0), 3)


def _mark_edited(seg: Segment) -> None:
    seg.edited_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    seg.flags = [f for f in seg.flags if f != REVIEW_FLAG]
    if REVIEWED_FLAG not in seg.flags:
        seg.flags.append(REVIEWED_FLAG)


def apply_segment_update(result: JobResultPayload, segment_id: int, changes: dict[str, Any]) -> Segment:
    """Apply a partial update. ``changes`` holds only the fields the client sent."""
    seg = find_segment(result, segment_id)
    touched = False

    if "speaker" in changes:
        speaker = changes["speaker"]
        valid = valid_speaker_ids(result)
        if not valid:
            raise AppError("VALIDATION_ERROR", "This transcript has no separated voices.", status_code=422)
        if speaker not in valid:
            raise AppError("VALIDATION_ERROR", f"Unknown speaker '{speaker}'.", status_code=422)
        if speaker != seg.speaker:
            _ensure_original(seg)
            seg.speaker = speaker
            for w in seg.words:
                w.speaker = speaker
            touched = True

    if "text" in changes and changes["text"] is not None:
        new_text = _clean_text(str(changes["text"]), "text")
        if new_text != " ".join(seg.text.split()):
            _ensure_original(seg)
            seg.words = retime_words(seg, new_text)
            seg.text = new_text if not seg.text.startswith(" ") else f" {new_text}"
            touched = True

    if "translated_text" in changes and changes["translated_text"] is not None:
        if not result.translated_to and not any(s.translated_text for s in result.segments):
            raise AppError("TRANSLATION_NOT_AVAILABLE", "This transcript has no translation.", status_code=409)
        new_tr = _clean_text(str(changes["translated_text"]), "translation")
        if new_tr != " ".join((seg.translated_text or "").split()):
            _ensure_original(seg)
            seg.translated_text = new_tr
            seg.flags = [f for f in seg.flags if f not in TRANSLATION_FLAGS]
            touched = True

    if "discarded" in changes and changes["discarded"] is not None:
        discard = bool(changes["discarded"])
        if discard != seg.discarded:
            _ensure_original(seg)
            seg.discarded = discard
            touched = True

    if touched:
        _mark_edited(seg)
    elif changes.get("reviewed"):
        # "Está bien": the text was checked against the audio and stays as it is
        seg.flags = [f for f in seg.flags if f != REVIEW_FLAG and f not in TRANSLATION_FLAGS]
        if REVIEWED_FLAG not in seg.flags:
            seg.flags.append(REVIEWED_FLAG)
    elif changes.get("reviewed") is False:
        # Undoing "Está bien": only review marks can come back, nothing else about the fragment changes
        allowed = {REVIEW_FLAG, *TRANSLATION_FLAGS}
        back = [f for f in (changes.get("restore_flags") or []) if f in allowed]
        seg.flags = [f for f in seg.flags if f != REVIEWED_FLAG]
        seg.flags += [f for f in back if f not in seg.flags]

    if touched:
        recompute_texts(result)
        recompute_speaker_totals(result)
    return seg


def revert_segment(result: JobResultPayload, segment_id: int) -> Segment:
    return revert_segment_group(result, segment_id)[0]


def _words_from(raw: list[dict[str, Any]]) -> list[WordTiming]:
    return [
        WordTiming(
            start=float(w["start"]),
            end=float(w["end"]),
            word=str(w["word"]),
            probability=float(w.get("probability", 1.0)),
            speaker=w.get("speaker"),
        )
        for w in raw
    ]


def revert_segment_group(result: JobResultPayload, segment_id: int) -> tuple[Segment, list[int]]:
    """Restore what the pipeline produced. For a part of a split fragment, rejoin every part.

    Returns the restored fragment and the ids of the parts that no longer exist.
    """
    seg = find_segment(result, segment_id)
    if seg.split_of is not None and seg.original is not None:
        return _rejoin(result, seg)
    return _revert_single(result, seg), []


def _rejoin(result: JobResultPayload, seg: Segment) -> tuple[Segment, list[int]]:
    root = seg.split_of
    original = seg.original or {}
    group = [s for s in result.segments if s.split_of == root]
    first_idx = min(result.segments.index(s) for s in group)
    speaker = original.get("speaker")
    if speaker is not None and speaker not in valid_speaker_ids(result):
        speaker = seg.speaker  # its voice was joined into another one since
    words = _words_from(original.get("words", []))
    for w in words:
        if w.speaker is not None:
            w.speaker = speaker
    restored = Segment(
        id=int(root),
        source_segment_id=seg.source_segment_id,
        start=float(original.get("start", min(s.start for s in group))),
        end=float(original.get("end", max(s.end for s in group))),
        text=str(original.get("text", "")),
        speaker=speaker,
        translated_text=original.get("translated_text"),
        avg_logprob=seg.avg_logprob,
        no_speech_prob=seg.no_speech_prob,
        flags=list(original.get("flags", [])),
        words=words,
    )
    members = {id(s) for s in group}
    remaining = [s for s in result.segments if id(s) not in members]
    remaining.insert(first_idx, restored)
    result.segments = remaining
    recompute_texts(result)
    recompute_speaker_totals(result)
    return restored, [s.id for s in group if s.id != restored.id]


def _revert_single(result: JobResultPayload, seg: Segment) -> Segment:
    segment_id = seg.id
    original = seg.original
    if original is None:
        raise AppError("VALIDATION_ERROR", f"Segment {segment_id} has not been edited.", status_code=409)
    seg.text = str(original.get("text", seg.text))
    seg.translated_text = original.get("translated_text")
    speaker = original.get("speaker")
    seg.speaker = speaker if (speaker is None or speaker in valid_speaker_ids(result)) else seg.speaker
    seg.flags = list(original.get("flags", []))
    seg.words = [
        WordTiming(
            start=float(w["start"]),
            end=float(w["end"]),
            word=str(w["word"]),
            probability=float(w.get("probability", 1.0)),
            speaker=w.get("speaker"),
        )
        for w in original.get("words", [])
    ]
    for w in seg.words:  # its voice may have been joined into another one since
        if w.speaker is not None:
            w.speaker = seg.speaker
    seg.original = None
    seg.edited_at = None
    seg.discarded = False
    recompute_texts(result)
    recompute_speaker_totals(result)
    return seg


# ---------------------------------------------------------------- splitting


def split_segment(
    result: JobResultPayload, segment_id: int, from_word: int, to_word: int, speaker: str
) -> list[Segment]:
    """Give words ``from_word..to_word`` of a fragment to another voice ("Lo dice…").

    The fragment becomes two or three parts cut at word timings. Without word timings the cuts are
    spread over the fragment in proportion to the text. The part with the most words keeps the
    translation, flagged because it still says what the other parts say; the others are flagged so
    someone translates them by hand.
    """
    seg = find_segment(result, segment_id)
    if seg.discarded:
        raise AppError("VALIDATION_ERROR", "Restore this fragment before changing it.", status_code=422)
    if speaker not in valid_speaker_ids(result):
        raise AppError("VALIDATION_ERROR", f"Unknown speaker '{speaker}'.", status_code=422)
    timed = bool(seg.words)
    words = (
        [_copy_word(w, w.speaker) for w in seg.words]
        if timed
        else _spread(seg.text.split(), seg.start, seg.end, " ", seg.speaker)
    )
    n = len(words)
    if not (0 <= from_word <= to_word < n):
        raise AppError("VALIDATION_ERROR", "The selected words are outside this fragment.", status_code=422)
    if from_word == 0 and to_word == n - 1:
        apply_segment_update(result, segment_id, {"speaker": speaker})
        return [seg]

    _ensure_original(seg)
    assert seg.original is not None
    seg.original.setdefault("start", seg.start)
    seg.original.setdefault("end", seg.end)
    root = seg.split_of if seg.split_of is not None else seg.id
    lead = " " if seg.text.startswith(" ") else ""
    ranges = [r for r in ((0, from_word), (from_word, to_word + 1), (to_word + 1, n)) if r[0] < r[1]]
    owner = max(range(len(ranges)), key=lambda k: ranges[k][1] - ranges[k][0])
    next_id = max(s.id for s in result.segments) + 1
    parts: list[Segment] = []
    for k, (a, b) in enumerate(ranges):
        part_speaker = speaker if (a, b) == (from_word, to_word + 1) else seg.speaker
        part_words = [_copy_word(w, part_speaker) for w in words[a:b]]
        if seg.translated_text:
            translated = seg.translated_text if k == owner else ""
        else:
            translated = seg.translated_text
        part = Segment(
            id=seg.id if k == 0 else next_id,
            source_segment_id=seg.source_segment_id,
            start=seg.start if a == 0 else part_words[0].start,
            end=seg.end if b == n else part_words[-1].end,
            text=lead + " ".join(w.word.strip() for w in part_words),
            speaker=part_speaker,
            translated_text=translated,
            avg_logprob=seg.avg_logprob,
            no_speech_prob=seg.no_speech_prob,
            flags=[f for f in seg.flags if f not in TRANSLATION_FLAGS],
            words=part_words if timed else [],
            original=copy.deepcopy(seg.original),
            split_of=root,
        )
        if k != 0:
            next_id += 1
        _mark_edited(part)
        if translated == "":
            part.flags.append(TRANSLATION_PENDING_FLAG)
        elif seg.translated_text and len(ranges) > 1:
            part.flags.append(TRANSLATION_CHECK_FLAG)
        parts.append(part)
    idx = result.segments.index(seg)
    result.segments[idx : idx + 1] = parts
    recompute_texts(result)
    recompute_speaker_totals(result)
    return parts


# ---------------------------------------------------------------- voices

MAX_SPEAKER_NAME = 80


def _speaker_entry(result: JobResultPayload, speaker_id: str) -> dict[str, Any] | None:
    for entry in result.speakers:
        if str(entry.get("id") or "") == speaker_id:
            return entry
    return None


def _speaker_number(speaker_id: str) -> int | None:
    digits = ""
    for ch in reversed(speaker_id):
        if not ch.isdigit():
            break
        digits = ch + digits
    return int(digits) if digits else None


def _next_speaker_id(result: JobResultPayload) -> str:
    """Next SPEAKER_NN, skipping ids held by joined voices so "Separar de nuevo" stays possible."""
    taken = valid_speaker_ids(result) | {str(m.get("from")) for m in result.speaker_merges}
    numbers = [n for n in (_speaker_number(t) for t in taken) if n is not None]
    nxt = max(numbers) + 1 if numbers else 0
    while f"SPEAKER_{nxt:02d}" in taken:
        nxt += 1
    return f"SPEAKER_{nxt:02d}"


def _clean_speaker_name(raw: str | None) -> str:
    cleaned = " ".join((raw or "").split())
    if len(cleaned) > MAX_SPEAKER_NAME:
        raise AppError(
            "VALIDATION_ERROR", f"Speaker names cannot exceed {MAX_SPEAKER_NAME} characters.", status_code=422
        )
    return cleaned


def _set_speaker(seg: Segment, speaker: str | None) -> None:
    seg.speaker = speaker
    for w in seg.words:
        w.speaker = speaker


def _sort_speakers(result: JobResultPayload) -> None:
    result.speakers.sort(key=lambda e: (_speaker_number(str(e.get("id") or "")) is None,
                                        _speaker_number(str(e.get("id") or "")) or 0,
                                        str(e.get("id") or "")))


def merge_speakers(result: JobResultPayload, from_id: str, into_id: str) -> int:
    """Move every fragment of ``from_id`` to ``into_id`` and drop ``from_id``; returns how many moved.

    Not a fragment correction: segments keep their ``original`` and no pencil appears. The move is
    recorded so it can be undone later with :func:`undo_speaker_merge`.
    """
    if from_id == into_id:
        raise AppError("VALIDATION_ERROR", "Choose two different voices to join.", status_code=422)
    entry = _speaker_entry(result, from_id)
    if entry is None or _speaker_entry(result, into_id) is None:
        raise AppError("VALIDATION_ERROR", "Unknown speaker.", status_code=422)
    moved: list[int] = []
    for seg in result.segments:
        if seg.speaker == from_id:
            _set_speaker(seg, into_id)
            moved.append(seg.id)
    result.speakers = [e for e in result.speakers if str(e.get("id") or "") != from_id]
    name = result.speaker_names.pop(from_id, None)
    result.speaker_merges.append(
        {
            "from": from_id,
            "into": into_id,
            "name": name,
            "entry": {k: v for k, v in entry.items() if k != "name"},
            "segment_ids": moved,
            "at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }
    )
    recompute_speaker_totals(result)
    return len(moved)


def _current_owner(result: JobResultPayload, speaker_id: str) -> str:
    """Where a voice's fragments live now, following later joins (A into B, then B into C)."""
    seen: set[str] = set()
    while _speaker_entry(result, speaker_id) is None and speaker_id not in seen:
        seen.add(speaker_id)
        later = next((m for m in reversed(result.speaker_merges) if m.get("from") == speaker_id), None)
        if later is None:
            break
        speaker_id = str(later.get("into"))
    return speaker_id


def undo_speaker_merge(result: JobResultPayload, from_id: str) -> int:
    """Bring a joined voice back with the fragments it had that still sit in the voice it joined."""
    record = next((m for m in reversed(result.speaker_merges) if m.get("from") == from_id), None)
    if record is None:
        raise AppError("NOT_FOUND", f"Voice '{from_id}' was not joined to another one.", status_code=404)
    if _speaker_entry(result, from_id) is not None:
        raise AppError("VALIDATION_ERROR", f"Voice '{from_id}' already exists.", status_code=409)
    owner = _current_owner(result, str(record.get("into")))
    ids = {int(i) for i in record.get("segment_ids", [])}
    moved = 0
    for seg in result.segments:
        if seg.id in ids and seg.speaker == owner:
            _set_speaker(seg, from_id)
            moved += 1
    entry = dict(record.get("entry") or {"id": from_id})
    entry["id"] = from_id
    entry.pop("name", None)
    result.speakers.append(entry)
    _sort_speakers(result)
    if record.get("name"):
        result.speaker_names[from_id] = str(record["name"])
    result.speaker_merges = [m for m in result.speaker_merges if m is not record]
    recompute_speaker_totals(result)
    return moved


def create_speaker(result: JobResultPayload, name: str | None) -> str:
    """Add an empty voice. Without separated voices, everything said so far becomes the first one."""
    cleaned = _clean_speaker_name(name)
    if not result.speakers:
        if any(s.speaker for s in result.segments):
            raise AppError("VALIDATION_ERROR", "This transcript's voices are inconsistent.", status_code=409)
        first = "SPEAKER_00"
        result.speakers.append({"id": first, "total_speech_seconds": 0.0})
        for seg in result.segments:
            _set_speaker(seg, first)
    new_id = _next_speaker_id(result)
    result.speakers.append({"id": new_id, "total_speech_seconds": 0.0})
    _sort_speakers(result)
    if cleaned:
        result.speaker_names[new_id] = cleaned
    recompute_speaker_totals(result)
    return new_id


def delete_speaker(result: JobResultPayload, speaker_id: str) -> None:
    if _speaker_entry(result, speaker_id) is None:
        raise AppError("NOT_FOUND", f"Unknown speaker '{speaker_id}'.", status_code=404)
    if any(seg.speaker == speaker_id for seg in result.segments):
        raise AppError(
            "SPEAKER_IN_USE",
            f"Voice '{speaker_id}' still has fragments. Move them or join it with another voice.",
            status_code=409,
        )
    if any(m.get("into") == speaker_id for m in result.speaker_merges):
        raise AppError(
            "SPEAKER_IN_USE",
            f"Another voice was joined into '{speaker_id}'. Separate it first.",
            status_code=409,
        )
    result.speakers = [e for e in result.speakers if str(e.get("id") or "") != speaker_id]
    result.speaker_names.pop(speaker_id, None)


def count_edited_segments(result: JobResultPayload) -> int:
    """Corrected fragments; the parts of one split fragment count once."""
    seen: set[int] = set()
    count = 0
    for seg in result.segments:
        if seg.original is None:
            continue
        if seg.split_of is not None:
            if seg.split_of in seen:
                continue
            seen.add(seg.split_of)
        count += 1
    return count


def segment_response(job_id: str, result: JobResultPayload, seg: Segment) -> dict[str, Any]:
    payload = result.to_dict(include_words=True)
    return {
        "job_id": job_id,
        "revision": result.revision,
        "segment": seg.to_dict(include_words=True),
        "full_text": result.full_text,
        "translated_full_text": result.translated_full_text,
        "speakers": payload["speakers"],
    }
