"""Finding words inside every transcript.

The text lives in ``result.json``, one file per job and on Modal in another machine, so a copy made
for searching is kept in the database. It is written when a job is completed or corrected; jobs
from before it existed get theirs from the periodic maintenance.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass

from sqlalchemy import ColumnElement, and_, or_, select
from sqlalchemy.orm import Session

from app.core.logging import get_logger
from app.db.models import Job, JobText
from app.pipeline.result_store import read_result_json
from app.pipeline.types import JobResultPayload
from app.services.storage import StorageService

logger = get_logger("app.services.transcript_search")

MAX_MATCHES = 3
_SNIPPET_BEFORE = 60
_SNIPPET_AFTER = 110


@dataclass(frozen=True)
class Match:
    segment_id: int
    start: float
    text: str


def fold(text: str) -> str:
    """Without accents or capitals, so that «reunion» finds «Reunión»."""
    decomposed = unicodedata.normalize("NFKD", text.casefold())
    return "".join(c for c in decomposed if not unicodedata.combining(c))


def search_terms(query: str) -> list[str]:
    """The words to look for. Single letters are left out: they are in every transcript."""
    return list(dict.fromkeys(w for w in fold(query).split() if len(w) > 1))


def save_search_text(session: Session, job_id: str, result: JobResultPayload) -> None:
    """Keep the searchable copy of a transcript. The caller commits."""
    lines = [
        [seg.id, round(seg.start, 3), text]
        for seg in result.segments
        if not seg.discarded and (text := " ".join(seg.text.split()))
    ]
    session.merge(JobText(job_id=job_id, folded=fold("\n".join(line[2] for line in lines)), lines=lines))


def index_missing_texts(session: Session, storage: StorageService, limit: int = 50) -> int:
    """Add the copy to completed jobs that have none, newest first. Commits each one."""
    missing = session.execute(
        select(Job.id, Job.result_relpath)
        .where(Job.status == "completed", Job.result_relpath.is_not(None))
        .where(~select(JobText.job_id).where(JobText.job_id == Job.id).exists())
        .order_by(Job.created_at.desc())
        .limit(limit)
    ).all()
    added = 0
    for job_id, relpath in missing:
        try:
            try:
                save_search_text(session, job_id, read_result_json(storage.ensure_local_file(relpath)))
                added += 1
            except (FileNotFoundError, ValueError, KeyError):
                # Nothing to search in it. An empty copy, so that it is not tried again every time
                logger.warning("No readable transcript to search", extra={"job_id": job_id})
                session.merge(JobText(job_id=job_id, folded="", lines=[]))
            session.commit()
        except Exception:  # noqa: BLE001 - the shared files or the job may be gone: next time
            session.rollback()
            logger.exception("Could not save the text to search", extra={"job_id": job_id})
    return added


def name_or_text_matches(query: str) -> ColumnElement[bool]:
    """Jobs whose file name has the query, or whose text has every one of its words."""
    by_name = Job.original_filename.icontains(query, autoescape=True)
    terms = search_terms(query)
    if not terms:
        return by_name
    has_every_word = and_(*(JobText.folded.contains(term, autoescape=True) for term in terms))
    return or_(by_name, Job.id.in_(select(JobText.job_id).where(has_every_word)))


def find_matches(session: Session, job_ids: list[str], query: str) -> dict[str, tuple[list[Match], int]]:
    """For each job whose text has the query: the first fragments to show, and how many there are."""
    terms = search_terms(query)
    if not terms or not job_ids:
        return {}
    rows = session.execute(
        select(JobText.job_id, JobText.lines).where(
            JobText.job_id.in_(job_ids),
            *(JobText.folded.contains(term, autoescape=True) for term in terms),
        )
    )
    return {job_id: _best_lines(lines, terms) for job_id, lines in rows}


def _best_lines(lines: list[list], terms: list[str]) -> tuple[list[Match], int]:
    """The fragments with the most of the words, in the order they are said."""
    scored = [(sum(term in folded for term in terms), line) for line in lines if (folded := fold(line[2]))]
    best = max((score for score, _ in scored), default=0)
    if best == 0:
        return [], 0
    chosen = [line for score, line in scored if score == best]
    return [Match(int(i), float(start), _snippet(text, terms)) for i, start, text in chosen[:MAX_MATCHES]], len(chosen)


def _snippet(text: str, terms: list[str]) -> str:
    """The part of a long fragment around the first word found."""
    if len(text) <= _SNIPPET_BEFORE + _SNIPPET_AFTER:
        return text
    # Folding may change the length: find where each folded character came from
    origin = [i for i, char in enumerate(text) for _ in fold(char)]
    folded = "".join(fold(char) for char in text)
    found = [pos for term in terms if (pos := folded.find(term)) >= 0]
    at = origin[min(found)] if found else 0
    start, end = max(0, at - _SNIPPET_BEFORE), min(len(text), at + _SNIPPET_AFTER)
    if start > 0:
        start = text.find(" ", start, at) + 1 or start
    if end < len(text):
        end = max(text.rfind(" ", at, end), at + 1) if " " in text[at:end] else end
    return f"{'…' if start > 0 else ''}{text[start:end].strip()}{'…' if end < len(text) else ''}"
