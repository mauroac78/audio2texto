from __future__ import annotations

import hashlib
import json
import shutil
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.db.models import ApiKey, Job, JobLayer
from app.pipeline.result_store import read_result_json, write_result_json
from app.services.storage import StorageService


def compute_layer_keys(
    input_sha256: str,
    options: dict[str, Any],
    settings: Settings,
    engine_version: str | None = None,
) -> dict[str, tuple[str, dict[str, Any]]]:
    """Compute deterministic cache keys per pipeline layer (§3.6.2)."""
    effective_model = options.get("model_size") or settings.default_whisper_model
    asr_components: dict[str, Any] = {
        "input_sha256": input_sha256,
        "audio_track": int(options.get("audio_track", 0)),
        "model_size": effective_model,
        "language": options.get("language"),
        "initial_prompt": options.get("initial_prompt"),
        "hotwords": options.get("hotwords"),
        "beam_size": 5,
        "asr_params_version": settings.asr_params_version,
    }
    if not settings.reuse_across_engine_versions:
        asr_components["engine_version"] = engine_version or "unknown"
    if settings.reuse_strict_compute:
        asr_components["device"] = settings.device
        asr_components["compute_type"] = settings.compute_type

    asr_key = _hash_canonical(asr_components)
    keys: dict[str, tuple[str, dict[str, Any]]] = {"asr": (asr_key, asr_components)}

    parent_key = asr_key
    if options.get("enable_diarization"):
        diar_components: dict[str, Any] = {
            "asr_key": asr_key,
            "num_speakers": options.get("num_speakers"),
            "min_speakers": options.get("min_speakers"),
            "max_speakers": options.get("max_speakers"),
            "diarization_model": options.get("diarization_model") or settings.default_diarization_model,
            "aligner_backend": settings.aligner_backend,
        }
        diar_key = _hash_canonical(diar_components)
        keys["diarization"] = (diar_key, diar_components)
        parent_key = diar_key

    if options.get("translate_to"):
        tr_components: dict[str, Any] = {
            "parent_key": parent_key,
            "translate_to": options["translate_to"],
            "translator_backend": options.get("translator") or settings.translator_backend,
        }
        tr_key = _hash_canonical(tr_components)
        keys["translation"] = (tr_key, tr_components)

    return keys


def _hash_canonical(components: dict[str, Any]) -> str:
    canonical = json.dumps(components, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


@dataclass
class ReusePlan:
    source_job: Job
    layer_sources: dict[str, tuple[str, float]]  # layer -> (source_job_id, stage_seconds)
    reusable_layers: list[str]
    missing_layers: list[str]
    media_available: bool
    saved_seconds_estimate: float
    layer_keys: dict[str, tuple[str, dict[str, Any]]]


def _scope_query(stmt: Any, owner: ApiKey | None, settings: Settings) -> Any:
    if settings.scope_jobs_by_key and owner is not None:
        return stmt.where(Job.owner_key_id == owner.id)
    return stmt


def _media_exists(job: Job, storage: StorageService) -> bool:
    return storage.relpath_exists(job.input_relpath)


def _result_exists(job: Job, storage: StorageService) -> bool:
    return storage.relpath_exists(job.result_relpath)


def find_quick_hash_candidates(
    session: Session,
    owner: ApiKey | None,
    settings: Settings,
    storage: StorageService,
    size_bytes: int,
    quick_hash: str,
) -> list[dict[str, Any]]:
    stmt = (
        select(Job)
        .where(
            Job.status == "completed",
            Job.input_size_bytes == size_bytes,
            Job.input_quick_hash == quick_hash,
            Job.result_relpath.is_not(None),
        )
        .order_by(Job.created_at.desc())
        .limit(10)
    )
    stmt = _scope_query(stmt, owner, settings)
    candidates: list[dict[str, Any]] = []
    for job in session.scalars(stmt).all():
        if _result_exists(job, storage):
            candidates.append(
                {
                    "job_id": job.id,
                    "original_filename": job.original_filename,
                    "model_size": (job.options or {}).get("model_size")
                    or settings.default_whisper_model,
                    "detected_language": job.detected_language,
                    "created_at": job.created_at,
                }
            )
    return candidates


def find_reusable_layers(
    session: Session,
    owner: ApiKey | None,
    settings: Settings,
    storage: StorageService,
    input_sha256: str,
    options: dict[str, Any],
) -> ReusePlan | None:
    keys = compute_layer_keys(input_sha256, options, settings)
    asr_key = keys["asr"][0]

    stmt = (
        select(JobLayer, Job)
        .join(Job, JobLayer.job_id == Job.id)
        .where(
            JobLayer.layer == "asr",
            JobLayer.cache_key == asr_key,
            Job.status == "completed",
            Job.result_relpath.is_not(None),
        )
        .order_by(JobLayer.source_job_id.is_(None).desc(), Job.created_at.desc())
    )
    stmt = _scope_query(stmt, owner, settings)

    asr_layer: JobLayer | None = None
    source_job: Job | None = None
    for jl, job in session.execute(stmt).all():
        if _result_exists(job, storage):
            asr_layer = jl
            source_job = job
            break

    if source_job is None or asr_layer is None:
        return None

    layer_sources: dict[str, tuple[str, float]] = {
        "asr": (source_job.id, float(asr_layer.stage_seconds or 0.0))
    }
    reusable = ["asr"]
    missing: list[str] = []

    for opt_layer in ("diarization", "translation"):
        if opt_layer not in keys:
            continue
        opt_key = keys[opt_layer][0]
        opt_stmt = (
            select(JobLayer, Job)
            .join(Job, JobLayer.job_id == Job.id)
            .where(
                JobLayer.layer == opt_layer,
                JobLayer.cache_key == opt_key,
                Job.status == "completed",
                Job.result_relpath.is_not(None),
            )
            .order_by(JobLayer.source_job_id.is_(None).desc(), Job.created_at.desc())
        )
        opt_stmt = _scope_query(opt_stmt, owner, settings)
        found_opt: tuple[JobLayer, Job] | None = None
        for o_jl, o_job in session.execute(opt_stmt).all():
            if _result_exists(o_job, storage):
                found_opt = (o_jl, o_job)
                break
        if found_opt is not None:
            o_jl, o_job = found_opt
            layer_sources[opt_layer] = (o_job.id, float(o_jl.stage_seconds or 0.0))
            reusable.append(opt_layer)
        else:
            missing.append(opt_layer)

    saved_est = round(sum(sec for _, sec in layer_sources.values()), 3)
    return ReusePlan(
        source_job=source_job,
        layer_sources=layer_sources,
        reusable_layers=reusable,
        missing_layers=missing,
        media_available=_media_exists(source_job, storage),
        saved_seconds_estimate=saved_est,
        layer_keys=keys,
    )


def find_active_duplicate(
    session: Session,
    owner: ApiKey | None,
    settings: Settings,
    input_sha256: str,
    options: dict[str, Any],
) -> tuple[str, Job] | None:
    keys = compute_layer_keys(input_sha256, options, settings)
    requested_layers = set(keys.keys())
    asr_key = keys["asr"][0]

    stmt = (
        select(Job)
        .where(
            Job.status.in_(["queued", "running", "cancelling"]),
            Job.input_sha256 == input_sha256,
        )
        .order_by(Job.created_at.asc())
    )
    stmt = _scope_query(stmt, owner, settings)
    for job in session.scalars(stmt).all():
        job_keys = compute_layer_keys(input_sha256, dict(job.options or {}), settings)
        if job_keys["asr"][0] != asr_key:
            continue
        active_layers = set(job_keys.keys())
        if requested_layers.issubset(active_layers) and all(
            keys[l][0] == job_keys[l][0] for l in requested_layers
        ):
            return ("exact_active", job)
        return ("partial_active", job)
    return None


def materialize_reused_result(
    storage: StorageService,
    new_job_id: str,
    plan: ReusePlan,
    options: dict[str, Any] | None = None,
    metrics: dict[str, Any] | None = None,
) -> str:
    """Create an independent result.json copy for new_job_id from reused layers (§3.6.4)."""
    # Choose the richest reusable source job (translation > diarization > asr)
    chosen_relpath = plan.source_job.result_relpath
    if "translation" in plan.layer_sources:
        tr_job_id = plan.layer_sources["translation"][0]
        if tr_job_id != plan.source_job.id:
            storage.ensure_job_local(tr_job_id)
            candidate = storage.job_result_path(tr_job_id)
            if candidate.exists():
                chosen_relpath = storage.to_relpath(candidate)
    elif "diarization" in plan.layer_sources:
        diar_job_id = plan.layer_sources["diarization"][0]
        if diar_job_id != plan.source_job.id:
            storage.ensure_job_local(diar_job_id)
            candidate = storage.job_result_path(diar_job_id)
            if candidate.exists():
                chosen_relpath = storage.to_relpath(candidate)

    storage.ensure_job_local(plan.source_job.id)
    src_path = storage.from_relpath(chosen_relpath)  # type: ignore[arg-type]
    payload = read_result_json(src_path)
    payload.job_id = new_job_id
    payload.revision = 0
    payload.reused_from = {
        layer: src_id for layer, (src_id, _) in plan.layer_sources.items()
    }
    if "translation" not in plan.layer_sources:
        payload.translated_to = None
        payload.translation_backend = None
        payload.translated_full_text = None
        for seg in payload.segments:
            seg.translated_text = None
            if seg.original is not None:
                seg.original["translated_text"] = None
    if "diarization" not in plan.layer_sources:
        payload.speakers = []
        payload.speaker_names = {}
        payload.speaker_merges = []
        for seg in payload.segments:
            seg.speaker = None
            for w in seg.words:
                w.speaker = None
            if seg.original is not None:
                seg.original["speaker"] = None
                for w in seg.original.get("words", []):
                    w["speaker"] = None
    if options is not None:
        payload.options = {k: v for k, v in options.items() if not str(k).startswith("_")}
    if plan.source_job.engine is not None:
        payload.engine = dict(plan.source_job.engine)
    if metrics is not None:
        payload.metrics = dict(metrics)
    dest = storage.job_result_path(new_job_id)
    write_result_json(dest, payload)
    return storage.to_relpath(dest)


def copy_playback_if_available(
    storage: StorageService,
    source_job: Job,
    new_job_id: str,
) -> str | None:
    """Copy existing Opus playback file from source_job when reusing results."""
    if not source_job.playback_relpath:
        return None
    storage.ensure_job_local(source_job.id)
    try:
        src = storage.from_relpath(source_job.playback_relpath)
    except ValueError:
        return None
    if not src.exists():
        return None
    dst = storage.job_playback_path(new_job_id)
    shutil.copy2(src, dst)
    src_peaks = src.with_name("peaks.json")
    if src_peaks.is_file():
        shutil.copy2(src_peaks, dst.with_name("peaks.json"))
    return storage.to_relpath(dst)


def copy_frames_if_available(storage: StorageService, source_job_id: str, new_job_id: str) -> bool:
    """Copy captured video frames (and their manifest) when a job reuses another job's results."""
    storage.ensure_job_local(source_job_id, include_frames=True)
    src = storage.job_frames_dir(source_job_id)
    if not (src / "frames.json").is_file():
        return False
    dst = storage.job_frames_dir(new_job_id)
    if dst.exists():
        shutil.rmtree(dst, ignore_errors=True)
    shutil.copytree(src, dst)
    return True


def record_job_layers(
    session: Session,
    job_id: str,
    layer_keys: dict[str, tuple[str, dict[str, Any]]],
    stage_seconds: dict[str, float] | None = None,
    reused_sources: dict[str, tuple[str, float]] | None = None,
) -> None:
    stage_seconds = stage_seconds or {}
    reused_sources = reused_sources or {}
    stage_map = {
        "asr": "transcribing",
        "diarization": "diarizing",
        "translation": "translating",
    }
    session.flush()
    for layer, (cache_key, components) in layer_keys.items():
        if session.get(JobLayer, (job_id, layer)) is not None:
            continue
        if layer in reused_sources:
            src_id, src_sec = reused_sources[layer]
            session.add(
                JobLayer(
                    job_id=job_id,
                    layer=layer,
                    cache_key=cache_key,
                    cache_key_components=components,
                    source_job_id=src_id,
                    stage_seconds=src_sec,
                )
            )
        else:
            sec = float(stage_seconds.get(stage_map[layer], 0.0))
            session.add(
                JobLayer(
                    job_id=job_id,
                    layer=layer,
                    cache_key=cache_key,
                    cache_key_components=components,
                    source_job_id=None,
                    stage_seconds=sec,
                )
            )


def build_job_reuse_info(session: Session, job_id: str) -> dict[str, Any] | None:
    layers = list(session.scalars(select(JobLayer).where(JobLayer.job_id == job_id)).all())
    reused = {l.layer: l.source_job_id for l in layers if l.source_job_id is not None}
    if not reused:
        return None
    saved = round(
        sum(float(l.stage_seconds or 0.0) for l in layers if l.source_job_id is not None), 3
    )
    return {
        "layers": {l.layer: l.source_job_id for l in layers},
        "saved_seconds_estimate": saved,
    }


def record_completed_job_layers_and_unblock(
    session: Session,
    job: Job,
    settings: Settings,
    storage: StorageService,
) -> None:
    if not job.input_sha256:
        return
    options = dict(job.options or {})
    reused_asr_from = options.get("_reused_asr_from")
    reused_diar_from = options.get("_reused_diarization_from")
    engine_ver = None
    if job.engine:
        engine_ver = f"{job.engine.get('asr', '')}:{job.engine.get('ctranslate2', '')}"
    keys = compute_layer_keys(job.input_sha256, options, settings, engine_version=engine_ver)

    warning_codes = {str(w.get("code", "")) for w in (job.warnings or [])}
    if "DIARIZATION_FAILED" in warning_codes:
        keys.pop("diarization", None)
    if warning_codes & {
        "TRANSLATION_FAILED",
        "TRANSLATION_PAIR_UNSUPPORTED",
        "TRANSLATION_SKIPPED_SAME_LANGUAGE",
    }:
        keys.pop("translation", None)

    stage_secs = dict((job.metrics or {}).get("stage_seconds") or {})
    reused_sources: dict[str, tuple[str, float]] = {}
    if reused_asr_from:
        src_layer = session.get(JobLayer, (reused_asr_from, "asr"))
        reused_sources["asr"] = (
            str(reused_asr_from),
            float(src_layer.stage_seconds or 0.0) if src_layer else 0.0,
        )
    if reused_diar_from and "diarization" in keys:
        src_diar = session.get(JobLayer, (reused_diar_from, "diarization"))
        reused_sources["diarization"] = (
            str(reused_diar_from),
            float(src_diar.stage_seconds or 0.0) if src_diar else 0.0,
        )
    record_job_layers(
        session=session,
        job_id=job.id,
        layer_keys=keys,
        stage_seconds=stage_secs,
        reused_sources=reused_sources,
    )

    # Unblock any queued jobs waiting on this job
    dependents = list(
        session.scalars(
            select(Job).where(Job.depends_on_job_id == job.id, Job.status == "queued")
        ).all()
    )
    for dep in dependents:
        dep.depends_on_job_id = None
        dep_opts = dict(dep.options or {})
        dep_opts["_reused_asr_from"] = job.id
        dep.options = dep_opts
        dep.updated_at = datetime.now(timezone.utc)
    session.commit()


def lookup_dedup(
    *,
    session: Session,
    owner: ApiKey,
    settings: Settings,
    storage: StorageService,
    size: int,
    quick_hash: str,
    sha256: str | None,
    options: dict[str, Any],
) -> dict[str, Any]:
    if not settings.dedup_enabled or options.get("reuse", "auto") == "force":
        return {"match": "none"}

    if sha256:
        plan = find_reusable_layers(
            session=session,
            owner=owner,
            settings=settings,
            storage=storage,
            input_sha256=sha256.lower(),
            options=options,
        )
        if plan is None:
            return {"match": "none"}
        return {
            "match": "confirmed",
            "source_job_id": plan.source_job.id,
            "reusable_layers": plan.reusable_layers,
            "missing_layers": plan.missing_layers,
            "media_available": plan.media_available,
            "saved_seconds_estimate": plan.saved_seconds_estimate,
        }

    candidates = find_quick_hash_candidates(
        session=session,
        owner=owner,
        settings=settings,
        storage=storage,
        size_bytes=size,
        quick_hash=quick_hash,
    )
    if not candidates:
        return {"match": "none"}
    return {"match": "candidate", "candidates": candidates}
