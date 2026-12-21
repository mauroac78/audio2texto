from __future__ import annotations

import hashlib
import json
import re
import shutil
import uuid
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import UploadFile
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app.api.schemas import JobDetail, JobErrorInfo, JobOptions, JobSummary, SearchMatch, TranslateRequest
from app.core.config import ALLOWED_EXTENSIONS, Settings
from app.core.errors import AppError
from app.db.models import ACTIVE_JOB_STATUSES, ApiKey, IdempotencyKey, Job, JobLayer, TERMINAL_JOB_STATUSES
from app.models.manager import ModelManager
from app.pipeline.result_store import read_result_json
from app.queue.base import JobQueue
from app.queue.sql_base import TRANSLATE_EXISTING
from app.services.dedup import (
    build_job_reuse_info,
    copy_frames_if_available,
    copy_playback_if_available,
    find_active_duplicate,
    find_reusable_layers,
    materialize_reused_result,
    record_job_layers,
)
from app.services.hashing import compute_quick_hash_v1
from app.services.storage import StorageService
from app.services.transcript_search import Match, name_or_text_matches, save_search_text

_CHUNK_READ_BYTES = 1_048_576
_SAFE_STEM_RE = re.compile(r"[^A-Za-z0-9._-]+")


def safe_export_filename(original_filename: str, fmt: str) -> str:
    stem = Path(original_filename).stem or "transcript"
    cleaned = _SAFE_STEM_RE.sub("_", stem).strip("._") or "transcript"
    return f"{cleaned[:100]}.{fmt.lower()}"


def validate_extension(filename: str) -> str:
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise AppError(
            code="UNSUPPORTED_EXTENSION",
            message=f"File extension '{ext or '(none)'}' is not supported.",
            status_code=400,
            details={"extension": ext, "allowed": sorted(ALLOWED_EXTENSIONS)},
        )
    return ext


def validate_job_options(
    options: JobOptions,
    model_manager: ModelManager,
) -> dict[str, Any]:
    asr_entry = model_manager.ensure_whisper_model_allowed(options.model_size)
    settings = model_manager.settings
    if (
        settings.asr_backend == "faster-whisper"
        and settings.hf_hub_offline
        and not model_manager.is_cached(asr_entry)
    ):
        selected = options.model_size or settings.default_whisper_model
        raise AppError(
            code="MODEL_NOT_INSTALLED",
            message=(
                f"El modelo Whisper '{selected}' no está descargado en este equipo y el servidor "
                "funciona sin conexión. Elegí un modelo marcado como descargado o instalalo con "
                f"'python scripts/download_models.py'."
            ),
            status_code=400,
            details={"model": selected},
        )
    capabilities = model_manager.get_capabilities()
    if options.enable_diarization and not capabilities["diarization"]:
        raise AppError(
            code="DIARIZATION_UNAVAILABLE",
            message="Speaker diarization is not available on this server.",
            status_code=400,
        )
    effective_diar_model: str | None = None
    if options.enable_diarization:
        effective_diar_model = (
            options.diarization_model
            or capabilities.get("default_diarization_model")
            or settings.default_diarization_model
        )
        if settings.diarization_backend not in {"fake", "fake_fail", "fake_oom_once"}:
            diar_entry = model_manager.ensure_diarization_model_allowed(effective_diar_model)
            if settings.hf_hub_offline and not model_manager.is_cached(diar_entry):
                raise AppError(
                    code="DIARIZATION_UNAVAILABLE",
                    message=(
                        f"El modelo de diarización '{effective_diar_model}' no está descargado y "
                        "el servidor funciona sin conexión."
                    ),
                    status_code=400,
                    details={"diarization_model": effective_diar_model},
                )
    effective_translator: str | None = None
    if options.translate_to:
        translators = {str(t["id"]): t for t in capabilities.get("translators", [])}
        requested = (options.translator or "").strip().lower() or None
        if requested is not None and requested not in translators:
            raise AppError(
                code="TRANSLATOR_UNAVAILABLE",
                message=f"El traductor '{requested}' no está instalado en este servidor.",
                status_code=400,
                details={"translator": requested, "available": sorted(translators)},
            )
        effective_translator = (
            requested
            or capabilities.get("default_translator")
            or settings.translator_backend.strip().lower()
        )
        translator = model_manager.get_translator_entry(effective_translator)
        if translator is not None:
            model_manager._assert_commercial_policy(translator)
        chosen_pairs = (
            translators[effective_translator]["pairs"]
            if effective_translator in translators
            else capabilities.get("translation_pairs", [])
        )
        tgt = options.translate_to.strip().lower()
        if options.language is not None:
            src = options.language.strip().lower()
            if src != tgt:
                supported_pairs = {
                    (str(p["source"]).lower(), str(p["target"]).lower())
                    for p in chosen_pairs
                }
                if (src, tgt) not in supported_pairs:
                    raise AppError(
                        code="TRANSLATION_PAIR_UNSUPPORTED",
                        message=(
                            f"Translation pair '{src} -> {tgt}' is not supported by "
                            f"backend '{effective_translator}'."
                        ),
                        status_code=400,
                        details={
                            "source": src,
                            "target": tgt,
                            "backend": effective_translator,
                        },
                    )
    data = options.model_dump()
    data["diarization_model"] = effective_diar_model
    data["translator"] = effective_translator
    if data.get("hotwords") is not None:
        data["hotwords"] = " ".join(data["hotwords"])
    return data


def _extract_summary_config(job: Job) -> dict[str, Any]:
    opts = job.options or {}
    eng = job.engine or {}
    metrics = job.metrics or {}
    eff = metrics.get("effective_config") or {}
    stage_secs = metrics.get("stage_seconds")
    proc_sec: float | None = None
    if isinstance(stage_secs, dict) and stage_secs:
        proc_sec = round(
            sum(float(v) for v in stage_secs.values() if isinstance(v, (int, float))),
            3,
        )
    return {
        "model_size": eng.get("model") or eff.get("model_size") or opts.get("model_size"),
        "detected_language": job.detected_language,
        "requested_language": opts.get("language"),
        "enable_diarization": bool(opts.get("enable_diarization", False)),
        "diarization_model": (
            eng.get("diarization_model")
            or eff.get("diarization_model")
            or opts.get("diarization_model")
        ),
        "translate_to": opts.get("translate_to"),
        "translator": eng.get("translation") or opts.get("translator"),
        "translating_to": (opts.get(TRANSLATE_EXISTING) or {}).get("translate_to"),
        "device": eng.get("device") or eff.get("device"),
        "compute_type": eng.get("compute_type") or eff.get("compute_type"),
        "duration_seconds": job.duration_seconds,
        "has_playback": bool(job.playback_relpath),
        "word_count": metrics.get("word_count"),
        "speaker_count": metrics.get("speaker_count"),
        "rtf": metrics.get("rtf"),
        "processing_seconds": proc_sec,
    }


def _job_error_info(job: Job) -> JobErrorInfo | None:
    if not job.error_code:
        return None
    return JobErrorInfo(code=job.error_code, message=job.error_message or "")


def job_to_summary(
    job: Job,
    duplicate_of_active: bool = False,
    owner_label: str | None = None,
    is_mine: bool | None = None,
    matches: tuple[list[Match], int] | None = None,
) -> JobSummary:
    return JobSummary(
        id=job.id,
        status=job.status,
        stage=job.stage,
        progress_pct=job.progress_pct,
        original_filename=job.original_filename,
        media_type=job.media_type,
        created_at=job.created_at,
        updated_at=job.updated_at,
        started_at=job.started_at,
        completed_at=job.completed_at,
        duplicate_of_active=duplicate_of_active,
        is_paused=bool(job.is_paused),
        owner_label=owner_label,
        is_favorite=bool(job.is_favorite),
        edited_segments=int(job.edited_segments or 0),
        summary_brief=job.summary_brief,
        error=_job_error_info(job),
        is_mine=is_mine,
        matches=[SearchMatch(**asdict(m)) for m in matches[0]] if matches else [],
        match_count=matches[1] if matches else 0,
        **_extract_summary_config(job),
    )


def job_to_detail(job: Job, queue: JobQueue, session: Session | None = None) -> JobDetail:
    error_info = _job_error_info(job)
    qpos = queue.queue_position(job.id) if job.status == "queued" else None
    reuse_info = build_job_reuse_info(session, job.id) if session is not None else None
    cfg = _extract_summary_config(job)
    return JobDetail(
        id=job.id,
        status=job.status,
        stage=job.stage,
        progress_pct=job.progress_pct,
        original_filename=job.original_filename,
        media_type=job.media_type,
        created_at=job.created_at,
        updated_at=job.updated_at,
        options=dict(job.options or {}),
        is_paused=bool(job.is_paused),
        is_favorite=bool(job.is_favorite),
        edited_segments=int(job.edited_segments or 0),
        summary_brief=job.summary_brief,
        file_size_bytes=job.file_size_bytes,
        language_probability=job.language_probability,
        queue_position=qpos,
        eta_seconds=None,
        attempts=job.attempts,
        engine=job.engine,
        metrics=job.metrics,
        warnings=list(job.warnings or []),
        error=error_info,
        started_at=job.started_at,
        completed_at=job.completed_at,
        input_sha256=job.input_sha256,
        reuse=reuse_info,
        depends_on_job_id=job.depends_on_job_id,
        **cfg,
    )


def create_job_with_dedup(
    *,
    job_id: str,
    original_filename: str,
    file_size_bytes: int,
    input_relpath: str | None,
    input_quick_hash: str,
    input_sha256: str,
    upload_source: str,
    validated_options: dict[str, Any],
    reuse_mode: str,
    owner: ApiKey,
    session: Session,
    settings: Settings,
    storage: StorageService,
) -> tuple[Job, bool]:
    """Create a Job after applying layered server-side deduplication (§3.6.3)."""
    if settings.dedup_enabled and reuse_mode == "auto":
        active_dup = find_active_duplicate(
            session=session,
            owner=owner,
            settings=settings,
            input_sha256=input_sha256,
            options=validated_options,
        )
        if active_dup is not None:
            kind, active_job = active_dup
            if kind == "exact_active":
                storage.delete_job_dir(job_id)
                return active_job, True
            # Partial active: enqueue with depends_on_job_id
            job = Job(
                id=job_id,
                status="queued",
                stage=None,
                progress_pct=0,
                owner_key_id=owner.id,
                upload_source=upload_source,
                original_filename=original_filename,
                file_size_bytes=file_size_bytes,
                options=validated_options,
                input_relpath=input_relpath,
                input_size_bytes=file_size_bytes,
                input_quick_hash=input_quick_hash,
                input_sha256=input_sha256,
                reuse_mode=reuse_mode,
                depends_on_job_id=active_job.id,
            )
            session.add(job)
            return job, False

        plan = find_reusable_layers(
            session=session,
            owner=owner,
            settings=settings,
            storage=storage,
            input_sha256=input_sha256,
            options=validated_options,
        )
        if plan is not None:
            if not plan.missing_layers:
                reuse_metrics = {
                    "stage_seconds": {},
                    "model_load_seconds": 0.0,
                    "rtf": 0.0,
                    "reused_layers": plan.reusable_layers,
                    "saved_seconds_estimate": plan.saved_seconds_estimate,
                }
                result_relpath = materialize_reused_result(
                    storage,
                    job_id,
                    plan,
                    options=validated_options,
                    metrics=reuse_metrics,
                )
                playback_relpath = (
                    copy_playback_if_available(storage, plan.source_job, job_id)
                    if settings.keep_playback_audio
                    else None
                )
                copy_frames_if_available(storage, plan.source_job.id, job_id)
                final_input_relpath = input_relpath
                if not settings.keep_original_media and input_relpath:
                    storage.cleanup_input_dir(job_id)
                    final_input_relpath = None
                now = datetime.now(timezone.utc)
                job = Job(
                    id=job_id,
                    status="completed",
                    stage="finalizing",
                    progress_pct=100,
                    owner_key_id=owner.id,
                    upload_source=upload_source,
                    original_filename=original_filename,
                    media_type=plan.source_job.media_type,
                    file_size_bytes=file_size_bytes,
                    duration_seconds=plan.source_job.duration_seconds,
                    options=validated_options,
                    detected_language=plan.source_job.detected_language,
                    language_probability=plan.source_job.language_probability,
                    engine=plan.source_job.engine,
                    edited_segments=int(plan.source_job.edited_segments or 0),
                    metrics=reuse_metrics,
                    input_relpath=final_input_relpath,
                    result_relpath=result_relpath,
                    playback_relpath=playback_relpath,
                    input_size_bytes=file_size_bytes,
                    input_quick_hash=input_quick_hash,
                    input_sha256=input_sha256,
                    reuse_mode=reuse_mode,
                    started_at=now,
                    completed_at=now,
                )
                session.add(job)
                session.flush()
                save_search_text(session, job_id, read_result_json(storage.job_result_path(job_id)))
                record_job_layers(
                    session=session,
                    job_id=job_id,
                    layer_keys=plan.layer_keys,
                    reused_sources=plan.layer_sources,
                )
                return job, False

            # Partial layer reuse (ASR exists, optional stage missing)
            opts_with_reuse = dict(validated_options)
            opts_with_reuse["_reused_asr_from"] = plan.layer_sources["asr"][0]
            if "diarization" in plan.reusable_layers:
                opts_with_reuse["_reused_diarization_from"] = plan.layer_sources["diarization"][0]
            job = Job(
                id=job_id,
                status="queued",
                stage=None,
                progress_pct=0,
                owner_key_id=owner.id,
                upload_source=upload_source,
                original_filename=original_filename,
                file_size_bytes=file_size_bytes,
                options=opts_with_reuse,
                input_relpath=input_relpath,
                input_size_bytes=file_size_bytes,
                input_quick_hash=input_quick_hash,
                input_sha256=input_sha256,
                reuse_mode=reuse_mode,
            )
            session.add(job)
            return job, False

    job = Job(
        id=job_id,
        status="queued",
        stage=None,
        progress_pct=0,
        owner_key_id=owner.id,
        upload_source=upload_source,
        original_filename=original_filename,
        file_size_bytes=file_size_bytes,
        options=validated_options,
        input_relpath=input_relpath,
        input_size_bytes=file_size_bytes,
        input_quick_hash=input_quick_hash,
        input_sha256=input_sha256,
        reuse_mode=reuse_mode,
    )
    session.add(job)
    return job, False


def create_direct_upload_job(
    *,
    file: UploadFile,
    options: JobOptions,
    owner: ApiKey,
    idempotency_key: str | None,
    content_length: int | None,
    session: Session,
    settings: Settings,
    storage: StorageService,
    model_manager: ModelManager,
) -> tuple[Job, bool]:
    original_filename = Path(file.filename or "upload.bin").name or "upload.bin"
    ext = validate_extension(original_filename)
    validated_options = validate_job_options(options, model_manager)

    # Pre-check Content-Length against direct upload limit (with small multipart overhead margin)
    if content_length is not None and content_length > settings.max_direct_upload_bytes + 131_072:
        raise AppError(
            code="USE_CHUNKED_UPLOAD",
            message=(
                f"Direct upload limit is {settings.max_direct_upload_bytes} bytes; "
                "use POST /api/v1/uploads for larger files."
            ),
            status_code=413,
            details={"max_direct_upload_bytes": settings.max_direct_upload_bytes},
        )

    storage.ensure_dirs()
    storage.check_free_space(content_length or settings.max_direct_upload_bytes)

    job_id = str(uuid.uuid4())
    dest_path = storage.job_input_path(job_id, ext)
    hasher = hashlib.sha256()
    bytes_written = 0

    try:
        with dest_path.open("wb") as out:
            while True:
                chunk = file.file.read(_CHUNK_READ_BYTES)
                if not chunk:
                    break
                bytes_written += len(chunk)
                if bytes_written > settings.max_direct_upload_bytes:
                    raise AppError(
                        code="USE_CHUNKED_UPLOAD",
                        message=(
                            f"File exceeds direct upload limit ({settings.max_direct_upload_bytes} bytes); "
                            "use POST /api/v1/uploads."
                        ),
                        status_code=413,
                        details={"max_direct_upload_bytes": settings.max_direct_upload_bytes},
                    )
                out.write(chunk)
                hasher.update(chunk)
    except Exception:
        storage.delete_job_dir(job_id)
        raise

    if bytes_written == 0:
        storage.delete_job_dir(job_id)
        raise AppError("VALIDATION_ERROR", "Uploaded file is empty.", status_code=422)

    input_sha256 = hasher.hexdigest()
    input_quick_hash = compute_quick_hash_v1(dest_path)

    req_hash = ""
    if idempotency_key:
        canonical = json.dumps(
            {
                "filename": original_filename,
                "sha256": input_sha256,
                "options": validated_options,
            },
            sort_keys=True,
        )
        req_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        existing_idem = session.get(IdempotencyKey, (idempotency_key, owner.id))
        if existing_idem is not None:
            storage.delete_job_dir(job_id)
            if existing_idem.request_hash != req_hash:
                raise AppError(
                    code="IDEMPOTENCY_CONFLICT",
                    message="Idempotency-Key was already used with a different request payload.",
                    status_code=409,
                )
            existing_job = session.get(Job, existing_idem.job_id)
            if existing_job is not None:
                return existing_job, False

    job, is_dup_active = create_job_with_dedup(
        job_id=job_id,
        original_filename=original_filename,
        file_size_bytes=bytes_written,
        input_relpath=storage.to_relpath(dest_path),
        input_quick_hash=input_quick_hash,
        input_sha256=input_sha256,
        upload_source="direct",
        validated_options=validated_options,
        reuse_mode=options.reuse,
        owner=owner,
        session=session,
        settings=settings,
        storage=storage,
    )
    # The files reach the Volume before the database says the job can be processed
    storage.publish_job(job_id)
    if idempotency_key and not is_dup_active:
        session.flush()
        session.add(
            IdempotencyKey(
                key=idempotency_key,
                owner_key_id=owner.id,
                request_hash=req_hash,
                job_id=job.id,
            )
        )
    session.commit()
    session.refresh(job)
    return job, is_dup_active


def create_job_from_existing(
    *,
    sha256: str,
    filename: str,
    options: JobOptions,
    owner: ApiKey,
    idempotency_key: str | None,
    session: Session,
    settings: Settings,
    storage: StorageService,
    model_manager: ModelManager,
) -> Job:
    original_filename = Path(filename).name or "upload.bin"
    ext = validate_extension(original_filename)
    validated_options = validate_job_options(options, model_manager)
    norm_sha = sha256.strip().lower()

    req_hash = ""
    if idempotency_key:
        canonical = json.dumps(
            {"filename": original_filename, "sha256": norm_sha, "options": validated_options},
            sort_keys=True,
        )
        req_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        existing_idem = session.get(IdempotencyKey, (idempotency_key, owner.id))
        if existing_idem is not None:
            if existing_idem.request_hash != req_hash:
                raise AppError(
                    code="IDEMPOTENCY_CONFLICT",
                    message="Idempotency-Key was already used with a different request payload.",
                    status_code=409,
                )
            existing_job = session.get(Job, existing_idem.job_id)
            if existing_job is not None:
                return existing_job

    plan = find_reusable_layers(
        session=session,
        owner=owner,
        settings=settings,
        storage=storage,
        input_sha256=norm_sha,
        options=validated_options,
    )
    if plan is None:
        raise AppError(
            code="DEDUP_NOT_FOUND",
            message=f"No reusable completed result found for sha256 '{norm_sha}'.",
            status_code=404,
        )

    if "diarization" in plan.missing_layers and not plan.media_available:
        raise AppError(
            code="MEDIA_REQUIRED",
            message="Diarization requires original audio, which has been purged; please upload the file.",
            status_code=409,
        )

    job_id = str(uuid.uuid4())
    if not plan.missing_layers:
        reuse_metrics = {
            "stage_seconds": {},
            "model_load_seconds": 0.0,
            "rtf": 0.0,
            "reused_layers": plan.reusable_layers,
            "saved_seconds_estimate": plan.saved_seconds_estimate,
        }
        result_relpath = materialize_reused_result(
            storage,
            job_id,
            plan,
            options=validated_options,
            metrics=reuse_metrics,
        )
        playback_relpath = (
            copy_playback_if_available(storage, plan.source_job, job_id)
            if settings.keep_playback_audio
            else None
        )
        copy_frames_if_available(storage, plan.source_job.id, job_id)
        now = datetime.now(timezone.utc)
        job = Job(
            id=job_id,
            status="completed",
            stage="finalizing",
            progress_pct=100,
            owner_key_id=owner.id,
            upload_source="direct",
            original_filename=original_filename,
            media_type=plan.source_job.media_type,
            file_size_bytes=plan.source_job.file_size_bytes,
            duration_seconds=plan.source_job.duration_seconds,
            options=validated_options,
            detected_language=plan.source_job.detected_language,
            language_probability=plan.source_job.language_probability,
            engine=plan.source_job.engine,
            edited_segments=int(plan.source_job.edited_segments or 0),
            metrics=reuse_metrics,
            input_relpath=None,
            result_relpath=result_relpath,
            playback_relpath=playback_relpath,
            input_size_bytes=plan.source_job.input_size_bytes,
            input_quick_hash=plan.source_job.input_quick_hash,
            input_sha256=norm_sha,
            reuse_mode="auto",
            started_at=now,
            completed_at=now,
        )
        session.add(job)
        session.flush()
        save_search_text(session, job_id, read_result_json(storage.job_result_path(job_id)))
        record_job_layers(
            session=session,
            job_id=job_id,
            layer_keys=plan.layer_keys,
            reused_sources=plan.layer_sources,
        )
    else:
        copied_input_relpath: str | None = None
        if "diarization" in plan.missing_layers and plan.source_job.input_relpath:
            src_media = storage.ensure_local_file(plan.source_job.input_relpath)
            dest_media = storage.job_input_path(job_id, ext)
            shutil.copy2(src_media, dest_media)
            copied_input_relpath = storage.to_relpath(dest_media)
        opts_with_reuse = dict(validated_options)
        opts_with_reuse["_reused_asr_from"] = plan.layer_sources["asr"][0]
        if "diarization" in plan.reusable_layers:
            opts_with_reuse["_reused_diarization_from"] = plan.layer_sources["diarization"][0]
        job = Job(
            id=job_id,
            status="queued",
            stage=None,
            progress_pct=0,
            owner_key_id=owner.id,
            upload_source="direct",
            original_filename=original_filename,
            media_type=plan.source_job.media_type,
            file_size_bytes=plan.source_job.file_size_bytes,
            duration_seconds=plan.source_job.duration_seconds,
            options=opts_with_reuse,
            input_relpath=copied_input_relpath,
            input_size_bytes=plan.source_job.input_size_bytes,
            input_quick_hash=plan.source_job.input_quick_hash,
            input_sha256=norm_sha,
            reuse_mode="auto",
        )
        session.add(job)

    storage.publish_job(job_id)
    if idempotency_key:
        session.flush()
        session.add(
            IdempotencyKey(
                key=idempotency_key,
                owner_key_id=owner.id,
                request_hash=req_hash,
                job_id=job_id,
            )
        )
    session.commit()
    session.refresh(job)
    return job


def _sees_every_job(owner: ApiKey, settings: Settings) -> bool:
    return owner.is_admin or not settings.scope_jobs_by_key


def owner_labels(session: Session, jobs: list[Job]) -> dict[str | None, str]:
    ids = {j.owner_key_id for j in jobs if j.owner_key_id}
    if not ids:
        return {}
    rows = session.execute(select(ApiKey.id, ApiKey.label).where(ApiKey.id.in_(ids)))
    return {key_id: label for key_id, label in rows}


def list_jobs(
    session: Session,
    owner: ApiKey,
    settings: Settings,
    limit: int = 20,
    offset: int = 0,
    status: str | None = None,
    q: str | None = None,
    favorite: bool | None = None,
    mine: bool = False,
    owner_id: str | None = None,
) -> tuple[list[Job], int]:
    base = select(Job)
    count_q = select(func.count(Job.id))

    if mine or not _sees_every_job(owner, settings):
        base = base.where(Job.owner_key_id == owner.id)
        count_q = count_q.where(Job.owner_key_id == owner.id)
    if owner_id:  # on top of the rule above: it narrows what the key sees, never widens it
        base = base.where(Job.owner_key_id == owner_id)
        count_q = count_q.where(Job.owner_key_id == owner_id)
    if status:
        base = base.where(Job.status == status)
        count_q = count_q.where(Job.status == status)
    if favorite is not None:
        base = base.where(Job.is_favorite == favorite)
        count_q = count_q.where(Job.is_favorite == favorite)
    if q:
        found = name_or_text_matches(q)
        base = base.where(found)
        count_q = count_q.where(found)

    total = int(session.scalar(count_q) or 0)
    items = list(
        session.scalars(base.order_by(Job.created_at.desc()).offset(offset).limit(limit)).all()
    )
    return items, total


def get_job_or_404(session: Session, job_id: str, owner: ApiKey, settings: Settings) -> Job:
    job = session.get(Job, job_id)
    if job is None:
        raise AppError("NOT_FOUND", f"Job '{job_id}' not found.", status_code=404)
    if job.owner_key_id != owner.id and not _sees_every_job(owner, settings):
        raise AppError("NOT_FOUND", f"Job '{job_id}' not found.", status_code=404)
    return job


def delete_terminal_job(
    session: Session,
    job: Job,
    storage: StorageService,
) -> None:
    if job.status in ACTIVE_JOB_STATUSES:
        raise AppError(
            code="JOB_ACTIVE",
            message="Active jobs cannot be deleted; cancel the job first.",
            status_code=409,
        )
    storage.delete_job_dir(job.id)
    session.delete(job)
    session.commit()


def cancel_job(
    session: Session,
    job: Job,
    storage: StorageService,
) -> Job:
    if job.status in ACTIVE_JOB_STATUSES and (job.options or {}).get(TRANSLATE_EXISTING):
        return _cancel_translation(session, job)
    if job.status in TERMINAL_JOB_STATUSES:
        raise AppError(
            code="JOB_NOT_CANCELLABLE",
            message=f"Job '{job.id}' cannot be cancelled in status '{job.status}'.",
            status_code=409,
        )
    # The worker may move the job between reading it and writing here (it puts a paused one back in the
    # queue), so each change applies only to the status it is meant for, and is tried again otherwise
    for _ in range(3):
        now = datetime.now(timezone.utc)
        if job.status == "queued":
            changes = {
                "status": "cancelled",
                "is_paused": False,
                "lease_expires_at": None,
                "completed_at": now,
            }
        elif job.status in {"running", "cancelling"}:
            changes = {"status": "cancelling"}
        else:  # it ended meanwhile
            return job
        if _update_job_in_status(
            session, job, [job.status], cancel_requested=True, updated_at=now, **changes
        ):
            if job.status == "cancelled":
                storage.cleanup_work_dir(job.id)
            return job
    raise AppError("CONFLICT", f"Job '{job.id}' is changing; try again.", status_code=409)


def _cancel_translation(session: Session, job: Job) -> Job:
    """Waiting: completed again at once. Running: the worker stops it and puts it back."""
    for _ in range(3):
        now = datetime.now(timezone.utc)
        if job.status == "queued":
            options = {k: v for k, v in (job.options or {}).items() if k != TRANSLATE_EXISTING}
            if _update_job_in_status(
                session,
                job,
                ["queued"],
                status="completed",
                stage="finalizing",
                progress_pct=100,
                options=options,
                is_paused=False,
                cancel_requested=False,
                updated_at=now,
            ):
                return job
        elif job.status == "running":
            if _update_job_in_status(session, job, ["running"], cancel_requested=True, status="cancelling", updated_at=now):
                return job
        else:
            return job
    raise AppError("CONFLICT", f"Job '{job.id}' is changing; try again.", status_code=409)


def _update_job_in_status(session: Session, job: Job, statuses: list[str], **values: Any) -> bool:
    """Write only if the job is still in one of `statuses`; `job` is reloaded either way."""
    result = session.execute(
        update(Job)
        .where(Job.id == job.id, Job.status.in_(statuses))
        .values(**values)
        .execution_options(synchronize_session=False)
    )
    session.commit()
    session.refresh(job)
    return result.rowcount == 1


def set_job_paused(session: Session, job: Job, paused: bool) -> Job:
    """Pausing a running job only asks for it: the worker stops it and puts it back in the queue."""
    now = datetime.now(timezone.utc)
    if not _update_job_in_status(
        session, job, ["queued", "running"], is_paused=paused, updated_at=now
    ):
        raise AppError(
            code="JOB_NOT_PAUSABLE",
            message=f"Job '{job.id}' cannot be paused or resumed in status '{job.status}'.",
            status_code=409,
        )
    return job


def request_translation(
    session: Session,
    job: Job,
    body: TranslateRequest,
    model_manager: ModelManager,
    storage: StorageService,
) -> Job:
    """Put a finished transcript in the queue to translate its saved text (no audio needed).

    It replaces the translation it may have. Corrections and speaker names stay.
    """
    if job.status != "completed" or not job.result_relpath:
        raise AppError(
            code="JOB_NOT_TRANSLATABLE",
            message="Solo se puede traducir una transcripción terminada.",
            status_code=409,
        )
    source = (job.detected_language or "").strip().lower()
    target = body.translate_to.strip().lower()
    if source and source == target:
        raise AppError(
            code="TRANSLATION_SKIPPED_SAME_LANGUAGE",
            message="La grabación ya está en ese idioma.",
            status_code=400,
            details={"source": source, "target": target},
        )
    capabilities = model_manager.get_capabilities()
    translators = {str(t["id"]): t for t in capabilities.get("translators", [])}
    requested = (body.translator or "").strip().lower() or None
    if requested is not None and requested not in translators:
        raise AppError(
            code="TRANSLATOR_UNAVAILABLE",
            message=f"El traductor '{requested}' no está instalado en este servidor.",
            status_code=400,
            details={"translator": requested, "available": sorted(translators)},
        )
    settings = model_manager.settings
    chosen = requested or capabilities.get("default_translator") or settings.translator_backend.strip().lower()
    entry = model_manager.get_translator_entry(chosen)
    if entry is not None:
        model_manager._assert_commercial_policy(entry)
    pairs = translators[chosen]["pairs"] if chosen in translators else capabilities.get("translation_pairs", [])
    if (source, target) not in {(str(p["source"]).lower(), str(p["target"]).lower()) for p in pairs}:
        raise AppError(
            code="TRANSLATION_PAIR_UNSUPPORTED",
            message=f"Translation pair '{source} -> {target}' is not supported by backend '{chosen}'.",
            status_code=400,
            details={"source": source, "target": target, "backend": chosen},
        )

    now = datetime.now(timezone.utc)
    options = {**(job.options or {}), TRANSLATE_EXISTING: {"translate_to": target, "translator": chosen}}
    if not _update_job_in_status(
        session,
        job,
        ["completed"],
        status="queued",
        stage=None,
        progress_pct=0,
        options=options,
        attempts=0,
        worker_id=None,
        lease_expires_at=None,
        started_at=None,
        cancel_requested=False,
        is_paused=False,
        error_code=None,
        error_message=None,
        updated_at=now,
    ):
        raise AppError("CONFLICT", f"Job '{job.id}' is changing; try again.", status_code=409)
    # Its old translation is no longer what this job holds: no other upload may reuse it
    session.execute(delete(JobLayer).where(JobLayer.job_id == job.id, JobLayer.layer == "translation"))
    session.commit()
    # The worker writes a new result.json: this process must read that one, not its own copy
    storage.forget_local_result(job.id)
    return job


def retry_job(
    session: Session,
    job: Job,
    storage: StorageService,
) -> Job:
    if job.status in ACTIVE_JOB_STATUSES:
        raise AppError(
            code="JOB_ACTIVE",
            message="Active job cannot be retried while running or queued.",
            status_code=409,
        )
    if job.status == "completed":
        raise AppError(
            code="JOB_NOT_RETRYABLE",
            message="Completed jobs cannot be retried.",
            status_code=409,
        )
    if not storage.relpath_exists(job.input_relpath):
        raise AppError(
            code="MEDIA_NOT_AVAILABLE",
            message="Original media file is no longer available on disk for retry.",
            status_code=409,
        )

    storage.cleanup_work_dir(job.id)
    now = datetime.now(timezone.utc)
    job.status = "queued"
    job.stage = None
    job.progress_pct = 0
    job.cancel_requested = False
    job.is_paused = False
    job.attempts = 0
    job.worker_id = None
    job.lease_expires_at = None
    job.error_code = None
    job.error_message = None
    job.started_at = None
    job.completed_at = None
    job.updated_at = now
    session.commit()
    session.refresh(job)
    return job
