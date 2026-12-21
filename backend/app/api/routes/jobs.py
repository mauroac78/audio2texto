from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, File, Form, Header, Query, Request, Response, UploadFile
from fastapi.encoders import jsonable_encoder
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.api.deps import (
    get_app_settings,
    get_db,
    get_job_queue,
    get_model_manager,
    get_storage,
    require_api_key,
)
from app.api.schemas import (
    AudioPeaksResponse,
    FavoriteUpdateRequest,
    JobDetail,
    JobListResponse,
    JobOptions,
    JobSummary,
    RevisionRequest,
    SegmentRevertRequest,
    SegmentSplitRequest,
    SegmentUpdateRequest,
    SegmentUpdateResponse,
    SpeakerCreateRequest,
    SpeakerMergeRequest,
    SpeakerMergeUndoRequest,
    SpeakerNamesUpdateRequest,
    SpeakerNamesUpdateResponse,
    SummaryRequest,
    SummaryResponse,
    TranscriptChangeResponse,
    TranslateRequest,
)
from app.core.config import Settings
from app.core.errors import AppError
from app.db.models import ApiKey, Job
from app.models.manager import ModelManager
from app.pipeline.exporters import export_result
from app.pipeline.frames import read_frames_manifest
from app.pipeline.peaks import compute_audio_peaks, read_peaks_json, write_peaks_json
from app.pipeline.result_store import read_result_json, write_result_json
from app.pipeline.types import JobResultPayload
from app.queue.base import JobQueue
from app.services.app_settings import is_queue_paused
from app.services.docx_export import DOCX_MEDIA_TYPE, document_title, export_docx
from app.services.jobs import (
    cancel_job,
    create_direct_upload_job,
    delete_terminal_job,
    get_job_or_404,
    job_to_detail,
    job_to_summary,
    list_jobs,
    owner_labels,
    request_translation,
    retry_job,
    safe_export_filename,
    set_job_paused,
)
from app.services.storage import StorageService
from app.services.summary import (
    generate_summary,
    one_summary_at_a_time,
    read_summary,
    source_hash,
    transcript_for_summary,
    write_summary,
)
from app.services.transcript_edits import (
    apply_segment_update,
    count_edited_segments,
    create_speaker,
    delete_speaker,
    locked_result,
    merge_speakers,
    revert_segment_group,
    split_segment,
    undo_speaker_merge,
    segment_response,
    valid_speaker_ids,
)
from app.services.transcript_search import find_matches, save_search_text

router = APIRouter(prefix="/jobs", tags=["jobs"])


def _parse_options(raw_options: str | None) -> JobOptions:
    if not raw_options or not raw_options.strip():
        return JobOptions()
    try:
        parsed = json.loads(raw_options)
    except json.JSONDecodeError as exc:
        raise AppError(
            "VALIDATION_ERROR",
            "Field 'options' must be valid JSON.",
            status_code=422,
            details={"fields": [{"loc": ["body", "options"], "message": str(exc)}]},
        ) from exc
    try:
        return JobOptions.model_validate(parsed)
    except ValidationError as exc:
        raise AppError(
            "VALIDATION_ERROR",
            "Invalid job options.",
            status_code=422,
            details={"fields": exc.errors()},
        ) from exc


@router.post("", summary="Mandar un audio (hasta 200 MB)", response_model=JobSummary, status_code=202)
def create_job_direct(
    request: Request,
    file: UploadFile = File(...),
    options: str | None = Form(default=None),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
    model_manager: ModelManager = Depends(get_model_manager),
) -> Response:
    parsed_options = _parse_options(options)
    raw_cl = request.headers.get("content-length")
    content_length = int(raw_cl) if (raw_cl and raw_cl.isdigit()) else None

    job, is_dup_active = create_direct_upload_job(
        file=file,
        options=parsed_options,
        owner=owner,
        idempotency_key=idempotency_key,
        content_length=content_length,
        session=session,
        settings=settings,
        storage=storage,
        model_manager=model_manager,
    )
    summary = job_to_summary(job, duplicate_of_active=is_dup_active)
    status_code = 200 if is_dup_active else (201 if job.status == "completed" else 202)
    return JSONResponse(status_code=status_code, content=jsonable_encoder(summary))


@router.get("", summary="Ver la lista de trabajos", response_model=JobListResponse)
def list_jobs_endpoint(
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    status: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200, description="Words in the file name or in what is said"),
    favorite: bool | None = Query(default=None),
    mine: bool = Query(default=False, description="Only the jobs created with the key that asks"),
    owner_id: str | None = Query(default=None, max_length=36, description="Only the jobs of this key"),
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> JobListResponse:
    items, total = list_jobs(
        session=session,
        owner=owner,
        settings=settings,
        limit=limit,
        offset=offset,
        status=status,
        q=q,
        favorite=favorite,
        mine=mine,
        owner_id=owner_id,
    )
    labels = owner_labels(session, items) if owner.is_admin else {}
    matches = find_matches(session, [j.id for j in items], q) if q else {}
    return JobListResponse(
        items=[
            job_to_summary(
                j,
                owner_label=labels.get(j.owner_key_id),
                is_mine=j.owner_key_id == owner.id,
                matches=matches.get(j.id),
            )
            for j in items
        ],
        total=total,
        queue_paused=is_queue_paused(session),
    )


@router.get("/{job_id}", summary="Ver cómo va un trabajo", response_model=JobDetail)
def get_job_detail(
    job_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    queue: JobQueue = Depends(get_job_queue),
) -> JobDetail:
    job = get_job_or_404(session, job_id, owner, settings)
    return job_to_detail(job, queue, session=session)


@router.get("/{job_id}/result", summary="Leer la transcripción completa")
def get_job_result(
    job_id: str,
    include_words: bool = Query(default=True),
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> dict[str, Any]:
    job = get_job_or_404(session, job_id, owner, settings)
    if job.status != "completed" or not job.result_relpath:
        raise AppError(
            code="JOB_NOT_READY",
            message=f"Job '{job_id}' is not completed yet (status: {job.status}).",
            status_code=409,
        )
    storage.ensure_job_local(job.id)
    result = read_result_json(storage.from_relpath(job.result_relpath))
    return result.to_dict(include_words=include_words)


@router.patch("/{job_id}/favorite", summary="Marcar como favorito", response_model=JobSummary)
def update_job_favorite(
    job_id: str,
    body: FavoriteUpdateRequest,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> JobSummary:
    job = get_job_or_404(session, job_id, owner, settings)
    job.is_favorite = body.is_favorite
    session.commit()
    session.refresh(job)
    return job_to_summary(job)


def _completed_result_path(job_id: str, job: Any, storage: StorageService) -> Any:
    if job.status != "completed" or not job.result_relpath:
        raise AppError(
            code="JOB_NOT_READY",
            message=f"Job '{job_id}' is not completed yet (status: {job.status}).",
            status_code=409,
        )
    storage.ensure_job_local(job.id)
    return storage.from_relpath(job.result_relpath)


@router.get("/{job_id}/summary", summary="Leer el resumen guardado", response_model=SummaryResponse)
def get_job_summary(
    job_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> SummaryResponse:
    job = get_job_or_404(session, job_id, owner, settings)
    result_path = _completed_result_path(job_id, job, storage)
    saved = read_summary(storage.job_summary_path(job.id))
    if saved is None:
        return SummaryResponse(summary=None, stale=False)
    if job.summary_brief is None:  # written before the list showed it
        job.summary_brief = saved["brief"]
        session.commit()
    current = source_hash(transcript_for_summary(read_result_json(result_path)))
    return SummaryResponse(summary=saved, stale=saved.get("source_hash") != current)


@router.post("/{job_id}/summary", summary="Hacer el resumen", response_model=SummaryResponse)
def create_job_summary(
    job_id: str,
    body: SummaryRequest,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> SummaryResponse:
    """Write (and keep) the summary. An up-to-date one that was asked the same is returned as it is,
    unless ``force``."""
    job = get_job_or_404(session, job_id, owner, settings)
    result_path = _completed_result_path(job_id, job, storage)
    # The answer takes a while: do not hold a database connection meanwhile
    session.close()
    with one_summary_at_a_time(job_id):
        result = read_result_json(result_path)
        transcript = transcript_for_summary(result)
        if not transcript:
            raise AppError("SUMMARY_NO_TEXT", "This transcript has no text to summarize.", status_code=409)
        path = storage.job_summary_path(job_id)
        saved = read_summary(path)
        asked = (saved or {}).get("request") or ""
        request = asked if body.request is None else body.request.strip()
        up_to_date = saved is not None and saved.get("source_hash") == source_hash(transcript) and request == asked
        if saved is None or body.force or not up_to_date:
            saved = generate_summary(settings, result, request)
            if not result_path.is_file():
                raise AppError("NOT_FOUND", f"Job '{job_id}' was deleted.", status_code=404)
            write_summary(path, saved)
            storage.publish(path)
            fresh = get_job_or_404(session, job_id, owner, settings)
            fresh.summary_brief = saved["brief"]
            session.commit()
        # Someone may have corrected the text while the summary was being written
        current = source_hash(transcript_for_summary(read_result_json(result_path)))
    return SummaryResponse(summary=saved, stale=saved.get("source_hash") != current)


@router.patch("/{job_id}/speakers", summary="Ponerles nombre a los hablantes", response_model=SpeakerNamesUpdateResponse)
def update_job_speakers(
    job_id: str,
    body: SpeakerNamesUpdateRequest,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> SpeakerNamesUpdateResponse:
    job = get_job_or_404(session, job_id, owner, settings)
    result_path = _completed_result_path(job_id, job, storage)
    with locked_result(result_path, body.base_revision, publish=storage.publish) as result:
        valid_ids = valid_speaker_ids(result)
        if not valid_ids:
            raise AppError(
                code="VALIDATION_ERROR",
                message="This job does not contain diarized speakers.",
                status_code=400,
            )

        updated_names = dict(result.speaker_names)
        for spk_id, raw_name in body.speaker_names.items():
            if spk_id not in valid_ids:
                raise AppError(
                    code="VALIDATION_ERROR",
                    message=f"Unknown speaker '{spk_id}'.",
                    status_code=422,
                )
            cleaned = raw_name.strip()
            if len(cleaned) > 80:
                raise AppError(
                    code="VALIDATION_ERROR",
                    message=f"Speaker name for '{spk_id}' exceeds 80 characters.",
                    status_code=422,
                )
            if cleaned:
                updated_names[spk_id] = cleaned
            else:
                updated_names.pop(spk_id, None)

        result.speaker_names = updated_names
        updated_speakers: list[dict[str, Any]] = []
        for spk in result.speakers:
            entry = dict(spk)
            sid = str(entry.get("id") or "")
            if sid and sid in updated_names:
                entry["name"] = updated_names[sid]
            else:
                entry.pop("name", None)
            updated_speakers.append(entry)
        result.speakers = updated_speakers

    return SpeakerNamesUpdateResponse(
        job_id=job_id,
        speaker_names=dict(result.speaker_names),
        speakers=updated_speakers,
        revision=result.revision,
    )


def _save_edit(session: Session, job: Job, result: JobResultPayload) -> None:
    """What the database keeps about the text, after a correction."""
    job.edited_segments = count_edited_segments(result)
    save_search_text(session, job.id, result)
    session.commit()


def _transcript_change(job_id: str, result: Any, **extra: Any) -> TranscriptChangeResponse:
    return TranscriptChangeResponse(
        job_id=job_id, revision=result.revision, result=result.to_dict(include_words=True), **extra
    )


@router.post("/{job_id}/speakers/merge", summary="Unir dos hablantes", response_model=TranscriptChangeResponse)
def merge_job_speakers(
    job_id: str,
    body: SpeakerMergeRequest,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> TranscriptChangeResponse:
    """Join two voices that the voice separation told apart but are the same person."""
    job = get_job_or_404(session, job_id, owner, settings)
    result_path = _completed_result_path(job_id, job, storage)
    with locked_result(result_path, body.base_revision, publish=storage.publish) as result:
        moved = merge_speakers(result, body.from_speaker, body.into)
    return _transcript_change(job_id, result, moved_segments=moved)


@router.post("/{job_id}/speakers/merge/undo", summary="Deshacer la unión de hablantes", response_model=TranscriptChangeResponse)
def undo_job_speaker_merge(
    job_id: str,
    body: SpeakerMergeUndoRequest,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> TranscriptChangeResponse:
    job = get_job_or_404(session, job_id, owner, settings)
    result_path = _completed_result_path(job_id, job, storage)
    with locked_result(result_path, body.base_revision, publish=storage.publish) as result:
        moved = undo_speaker_merge(result, body.from_speaker)
    return _transcript_change(job_id, result, speaker_id=body.from_speaker, moved_segments=moved)


@router.post("/{job_id}/speakers", summary="Agregar un hablante", response_model=TranscriptChangeResponse, status_code=201)
def create_job_speaker(
    job_id: str,
    body: SpeakerCreateRequest,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> TranscriptChangeResponse:
    """Add a voice by hand, for two people the voice separation heard as one."""
    job = get_job_or_404(session, job_id, owner, settings)
    result_path = _completed_result_path(job_id, job, storage)
    with locked_result(result_path, body.base_revision, publish=storage.publish) as result:
        new_id = create_speaker(result, body.name)
    return _transcript_change(job_id, result, speaker_id=new_id)


@router.post("/{job_id}/speakers/{speaker_id}/delete", summary="Quitar un hablante", response_model=TranscriptChangeResponse)
def delete_job_speaker(
    job_id: str,
    speaker_id: str,
    body: RevisionRequest | None = None,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> TranscriptChangeResponse:
    """Remove a voice that has no fragments (one added by mistake)."""
    job = get_job_or_404(session, job_id, owner, settings)
    result_path = _completed_result_path(job_id, job, storage)
    with locked_result(result_path, body.base_revision if body else None, publish=storage.publish) as result:
        delete_speaker(result, speaker_id)
    return _transcript_change(job_id, result, speaker_id=speaker_id)


@router.patch("/{job_id}/segments/{segment_id}", summary="Corregir un fragmento", response_model=SegmentUpdateResponse)
def update_job_segment(
    job_id: str,
    segment_id: int,
    body: SegmentUpdateRequest,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> SegmentUpdateResponse:
    """Correct one segment's text, translation or speaker, mark it reviewed, or discard it."""
    job = get_job_or_404(session, job_id, owner, settings)
    result_path = _completed_result_path(job_id, job, storage)
    changes = {k: getattr(body, k) for k in body.model_fields_set if k != "base_revision"}
    if not changes:
        raise AppError("VALIDATION_ERROR", "Nothing to change.", status_code=422)
    with locked_result(result_path, body.base_revision, publish=storage.publish) as result:
        seg = apply_segment_update(result, segment_id, changes)
    _save_edit(session, job, result)
    return SegmentUpdateResponse(**segment_response(job_id, result, seg))


@router.post("/{job_id}/segments/{segment_id}/revert", summary="Volver un fragmento a su texto original", response_model=SegmentUpdateResponse)
def revert_job_segment(
    job_id: str,
    segment_id: int,
    body: SegmentRevertRequest | None = None,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> SegmentUpdateResponse:
    """Restore what the pipeline produced for this segment."""
    job = get_job_or_404(session, job_id, owner, settings)
    result_path = _completed_result_path(job_id, job, storage)
    base = body.base_revision if body else None
    with locked_result(result_path, base, publish=storage.publish) as result:
        seg, removed = revert_segment_group(result, segment_id)
    _save_edit(session, job, result)
    return SegmentUpdateResponse(**segment_response(job_id, result, seg), removed_segment_ids=removed)


@router.post("/{job_id}/segments/{segment_id}/split", summary="Dividir un fragmento", response_model=TranscriptChangeResponse)
def split_job_segment(
    job_id: str,
    segment_id: int,
    body: SegmentSplitRequest,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> TranscriptChangeResponse:
    """Give part of a fragment to another voice: the fragment is cut at the word timings."""
    job = get_job_or_404(session, job_id, owner, settings)
    result_path = _completed_result_path(job_id, job, storage)
    with locked_result(result_path, body.base_revision, publish=storage.publish) as result:
        parts = split_segment(result, segment_id, body.from_word, body.to_word, body.speaker)
    _save_edit(session, job, result)
    return _transcript_change(job_id, result, segment_ids=[p.id for p in parts])


@router.get("/{job_id}/export", summary="Bajar el texto o los subtítulos")
def export_job(
    job_id: str,
    format: str = Query(default="txt", description="txt, docx, srt, vtt o json"),
    variant: str = Query(default="original"),
    include_speakers: bool = Query(default=False),
    include_summary: bool = Query(default=True, description="Solo en docx: empezar con el resumen, si hay uno"),
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> Response:
    job = get_job_or_404(session, job_id, owner, settings)
    if job.status != "completed" or not job.result_relpath:
        raise AppError(
            code="JOB_NOT_READY",
            message=f"Job '{job_id}' is not completed yet (status: {job.status}).",
            status_code=409,
        )
    storage.ensure_job_local(job.id)
    result = read_result_json(storage.from_relpath(job.result_relpath))
    filename = safe_export_filename(job.original_filename, format)
    headers = {"Content-Disposition": f'attachment; filename="{filename}"'}
    if format.lower() == "docx":
        summary = read_summary(storage.job_summary_path(job.id)) if include_summary else None
        document = export_docx(
            result,
            title=document_title(job.original_filename),
            variant=variant,
            include_speakers=include_speakers,
            summary=summary,
            summary_stale=bool(summary)
            and summary.get("source_hash") != source_hash(transcript_for_summary(result)),
        )
        return Response(content=document, media_type=DOCX_MEDIA_TYPE, headers=headers)
    content, media_type = export_result(
        result=result,
        fmt=format,
        variant=variant,
        include_speakers=include_speakers,
        max_chars_per_line=settings.sub_max_chars_per_line,
        max_lines=settings.sub_max_lines,
        min_duration=settings.sub_min_duration,
        max_duration=settings.sub_max_duration,
    )
    return Response(content=content.encode("utf-8"), media_type=media_type, headers=headers)


@router.get("/{job_id}/playback", summary="Escuchar el audio")
def stream_playback(
    job_id: str,
    request: Request,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> Response:
    job = get_job_or_404(session, job_id, owner, settings)
    if not job.playback_relpath:
        raise AppError("NOT_FOUND", f"Playback audio for job '{job_id}' is not available.", status_code=404)
    storage.ensure_job_local(job.id)
    pb_path = storage.from_relpath(job.playback_relpath)
    if not pb_path.exists():
        raise AppError("NOT_FOUND", f"Playback audio file for job '{job_id}' is missing.", status_code=404)

    file_size = pb_path.stat().st_size
    range_header = request.headers.get("range")
    if not range_header:
        def _iter_full():
            with pb_path.open("rb") as fh:
                while chunk := fh.read(65536):
                    yield chunk

        return StreamingResponse(
            _iter_full(),
            status_code=200,
            media_type="audio/ogg",
            headers={
                "Accept-Ranges": "bytes",
                "Content-Length": str(file_size),
            },
        )

    if not range_header.startswith("bytes="):
        raise AppError("VALIDATION_ERROR", "Invalid Range header.", status_code=416)
    spec = range_header[len("bytes=") :].split(",")[0].strip()
    parts = spec.split("-", 1)
    if len(parts) != 2:
        raise AppError("VALIDATION_ERROR", "Invalid Range header.", status_code=416)
    try:
        if parts[0] == "":
            suffix = int(parts[1])
            start = max(0, file_size - suffix)
            end = file_size - 1
        else:
            start = int(parts[0])
            end = int(parts[1]) if parts[1] else file_size - 1
    except ValueError as exc:
        raise AppError("VALIDATION_ERROR", "Invalid Range bounds.", status_code=416) from exc

    if start < 0 or end >= file_size or start > end:
        return Response(
            status_code=416,
            headers={"Content-Range": f"bytes */{file_size}"},
        )

    length = end - start + 1

    def _iter_range():
        remaining = length
        with pb_path.open("rb") as fh:
            fh.seek(start)
            while remaining > 0:
                chunk = fh.read(min(65536, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    return StreamingResponse(
        _iter_range(),
        status_code=206,
        media_type="audio/ogg",
        headers={
            "Accept-Ranges": "bytes",
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(length),
        },
    )


@router.get("/{job_id}/peaks", summary="Forma de onda del audio", response_model=AudioPeaksResponse)
def get_job_peaks(
    job_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> AudioPeaksResponse:
    job = get_job_or_404(session, job_id, owner, settings)
    if job.status == "completed":  # a copy taken before would stay unfinished here
        storage.ensure_job_local(job.id)
    peaks_path = storage.job_peaks_path(job_id)
    if peaks_path.is_file():
        return AudioPeaksResponse.model_validate(read_peaks_json(peaks_path))
    if not job.playback_relpath:
        raise AppError(
            "NOT_FOUND",
            f"Playback audio for job '{job_id}' is not available.",
            status_code=404,
        )
    pb_path = storage.from_relpath(job.playback_relpath)
    if not pb_path.is_file():
        raise AppError(
            "NOT_FOUND",
            f"Playback audio file for job '{job_id}' is missing.",
            status_code=404,
        )
    payload = compute_audio_peaks(pb_path, duration_hint=job.duration_seconds)
    write_peaks_json(peaks_path, payload)
    storage.publish(peaks_path)
    return AudioPeaksResponse.model_validate(payload)


@router.get("/{job_id}/frames", summary="Ver qué imágenes hay del video")
def get_job_frames(
    job_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> dict[str, Any]:
    """Frame manifest: time, segment and speaker of every captured video frame (empty for audio)."""
    job = get_job_or_404(session, job_id, owner, settings)
    if job.status == "completed":  # a copy taken before would stay unfinished here
        storage.ensure_job_local(job_id)
    manifest = read_frames_manifest(storage.job_frames_dir(job_id))
    if manifest is None:
        return {"version": 1, "total_bytes": 0, "frames": []}
    return manifest


@router.get("/{job_id}/frames/{index}", summary="Bajar una imagen del video")
def get_job_frame_image(
    job_id: str,
    index: int,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> FileResponse:
    job = get_job_or_404(session, job_id, owner, settings)
    if job.status == "completed":  # a copy taken before would stay unfinished here
        storage.ensure_job_local(job_id)
    frames_dir = storage.job_frames_dir(job_id)
    manifest = read_frames_manifest(frames_dir) or {"frames": []}
    # The file name comes from our own manifest, never from the URL
    entry = next((f for f in manifest["frames"] if f.get("index") == index), None)
    path = frames_dir / str(entry["file"]) if entry else None
    if path is not None and path.parent == frames_dir and not path.is_file():
        storage.ensure_local_file(storage.to_relpath(path))
    if path is None or path.parent != frames_dir or not path.is_file():
        raise AppError("NOT_FOUND", f"Frame {index} for job '{job_id}' is not available.", status_code=404)
    return FileResponse(
        path,
        media_type="image/webp",
        headers={"Cache-Control": "private, max-age=86400"},
    )


@router.post("/{job_id}/cancel", summary="Cancelar un trabajo", response_model=JobSummary)
def cancel_job_endpoint(
    job_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> JobSummary:
    job = get_job_or_404(session, job_id, owner, settings)
    updated = cancel_job(session, job, storage)
    return job_to_summary(updated)


@router.post("/{job_id}/pause", summary="Pausar un trabajo", response_model=JobSummary)
def pause_job_endpoint(
    job_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> JobSummary:
    """Hold a queued job, or stop a running one (it starts over when it is resumed)."""
    job = get_job_or_404(session, job_id, owner, settings)
    return job_to_summary(set_job_paused(session, job, True))


@router.post("/{job_id}/resume", summary="Reanudar un trabajo", response_model=JobSummary)
def resume_job_endpoint(
    job_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> JobSummary:
    job = get_job_or_404(session, job_id, owner, settings)
    return job_to_summary(set_job_paused(session, job, False))


@router.post("/{job_id}/retry", summary="Reintentar un trabajo", response_model=JobSummary, status_code=202)
def retry_job_endpoint(
    job_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> JobSummary:
    job = get_job_or_404(session, job_id, owner, settings)
    updated = retry_job(session, job, storage)
    return job_to_summary(updated)


@router.post(
    "/{job_id}/translate",
    summary="Traducir una transcripción terminada",
    response_model=JobSummary,
    status_code=202,
)
def translate_job_endpoint(
    job_id: str,
    body: TranslateRequest,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
    model_manager: ModelManager = Depends(get_model_manager),
) -> JobSummary:
    """Traduce el texto guardado, con las correcciones y los nombres de los hablantes. No hace falta
    el audio. Si ya tenía una traducción, la reemplaza. Mientras traduce, el trabajo está en cola o
    en curso; si se cancela o falla, vuelve a quedar como estaba."""
    job = get_job_or_404(session, job_id, owner, settings)
    return job_to_summary(request_translation(session, job, body, model_manager, storage))


@router.delete("/{job_id}", summary="Borrar un trabajo", status_code=204)
def delete_job(
    job_id: str,
    owner: ApiKey = Depends(require_api_key),
    session: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    storage: StorageService = Depends(get_storage),
) -> Response:
    job = get_job_or_404(session, job_id, owner, settings)
    delete_terminal_job(session, job, storage)
    return Response(status_code=204)
