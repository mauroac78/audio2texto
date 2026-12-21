from __future__ import annotations

import multiprocessing
import queue as stdlib_queue
import shutil
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.logging import get_logger
from app.db.models import Job
from app.db.session import create_session_factory
from app.pipeline.result_store import read_result_json
from app.queue.base import ClaimedJob, StopRequest
from app.queue.factory import create_job_queue
from app.services.dedup import copy_frames_if_available, record_completed_job_layers_and_unblock
from app.services.retention import RetentionService
from app.services.storage import StorageService
from app.services.transcript_search import save_search_text
from app.worker.child import run_job_in_child, run_translation_in_child
from app.worker.lock import WorkerLock

logger = get_logger("app.worker.supervisor")


def _pending_outcome(ipc_queue: Any) -> dict[str, Any] | None:
    """How the child ended, if it already said so; the progress messages still queued are dropped."""
    outcome = None
    while True:
        try:
            msg = ipc_queue.get_nowait()
        except stdlib_queue.Empty:
            return outcome
        if msg.get("type") in {"completed", "failed", "oom"}:
            outcome = msg


class WorkerSupervisor:
    """Supervises one spawned child process per job with leases, heartbeats, reaper, and OOM ladder."""

    def __init__(
        self,
        settings: Settings,
        engine: Engine,
        worker_id: str | None = None,
    ) -> None:
        self.settings = settings
        self.engine = engine
        self.worker_id = worker_id or f"worker-{uuid.uuid4().hex[:8]}"
        self.storage = StorageService(settings)
        self.queue = create_job_queue(
            engine=engine,
            lease_duration_seconds=settings.lease_duration_seconds,
            max_attempts=settings.job_max_attempts,
        )
        self.lock = WorkerLock(settings.resolved_data_dir / "worker.lock")
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    def _build_oom_ladder(self) -> list[tuple[str, str]]:
        """Ordered (asr_mode, compute_type) attempts on CUDA OOM (§3.4)."""
        initial = (self.settings.asr_mode, self.settings.compute_type)
        ladder = [initial]
        if self.settings.device == "cuda":
            if initial[0] == "batched":
                ladder.append(("sequential", initial[1]))
            if initial[1] == "float16":
                ladder.append(("sequential", "int8_float16"))
        return ladder

    def _execute_claimed_job(self, claimed: ClaimedJob) -> None:
        job_id = claimed.job_id
        opts = claimed.options or {}
        if opts.get("_translate_existing"):
            self._translate_finished_job(claimed)
            return
        reused_asr_from = opts.get("_reused_asr_from")
        reused_diar_from = opts.get("_reused_diarization_from")
        base_result_job_id = reused_diar_from or reused_asr_from
        reused_asr_result_path: str | None = None
        reused_playback_src: Path | None = None
        known_media_type: str | None = None
        known_engine: dict[str, Any] | None = None

        if base_result_job_id:
            with create_session_factory(self.engine)() as s:
                src = s.get(Job, str(base_result_job_id))
                if src and src.result_relpath:
                    reused_asr_result_path = str(self.storage.from_relpath(src.result_relpath))
                    known_media_type = src.media_type
                    known_engine = src.engine
                if src and src.playback_relpath:
                    reused_playback_src = self.storage.from_relpath(src.playback_relpath)
                elif reused_asr_from and reused_asr_from != base_result_job_id:
                    asr_src = s.get(Job, str(reused_asr_from))
                    if asr_src and asr_src.playback_relpath:
                        reused_playback_src = self.storage.from_relpath(asr_src.playback_relpath)

        if not claimed.input_relpath and not reused_asr_result_path:
            self.queue.fail_job(job_id, "INVALID_MEDIA", "Job has no input media path.")
            return

        input_path = self.storage.from_relpath(claimed.input_relpath) if claimed.input_relpath else None
        work_wav = self.storage.job_work_wav_path(job_id)
        result_path = self.storage.job_result_path(job_id)
        playback_path = self.storage.job_playback_path(job_id)
        ctx = multiprocessing.get_context("spawn")

        ladder = self._build_oom_ladder()
        final_outcome: dict[str, Any] | None = None

        for attempt_idx, (asr_mode, compute_type) in enumerate(ladder):
            ipc_queue = ctx.Queue()
            payload = {
                "job_id": job_id,
                "input_path": str(input_path) if input_path is not None else None,
                "work_wav": str(work_wav),
                "result_path": str(result_path),
                "playback_path": str(playback_path),
                "keep_playback_audio": self.settings.keep_playback_audio,
                "extract_video_frames": self.settings.extract_video_frames,
                "frames_dir": str(self.storage.job_frames_dir(job_id)),
                "models_dir": str(self.settings.resolved_models_dir),
                "options": claimed.options,
                "existing_warnings": claimed.existing_warnings,
                "reused_asr_result_path": reused_asr_result_path,
                "reused_asr_job_id": reused_asr_from,
                "reused_diarization_job_id": reused_diar_from,
                "known_media_type": known_media_type,
                "known_engine": known_engine,
                "max_media_duration_seconds": self.settings.max_media_duration_seconds,
                "asr_backend": self.settings.asr_backend,
                "diarization_backend": self.settings.diarization_backend,
                "default_diarization_model": self.settings.default_diarization_model,
                "diarization_cpu_fallback": self.settings.diarization_cpu_fallback,
                "aligner_backend": self.settings.aligner_backend,
                "hf_hub_offline": self.settings.hf_hub_offline,
                "hf_token": self.settings.hf_token,
                "default_whisper_model": self.settings.default_whisper_model,
                "asr_mode": asr_mode,
                "asr_batch_size": self.settings.asr_batch_size,
                "device": self.settings.device,
                "compute_type": compute_type,
                "translator_backend": self.settings.translator_backend,
                "translation_max_tokens": self.settings.translation_max_tokens,
                "allow_noncommercial_models": self.settings.allow_noncommercial_models,
                "argos_packages_dir": (
                    str(self.settings.argos_packages_dir)
                    if self.settings.argos_packages_dir is not None
                    else None
                ),
                "lang_detect_windows": self.settings.lang_detect_windows,
                "lang_confidence_warn": self.settings.lang_confidence_warn,
            }

            proc = ctx.Process(target=run_job_in_child, args=(payload, ipc_queue), daemon=False)
            proc.start()

            last_heartbeat = time.monotonic()
            last_progress_persist = 0.0
            last_progress_pct = -1
            last_stage = ""
            started_mono = time.monotonic()
            known_duration: float | None = None
            stopped_by: StopRequest | None = None
            timed_out = False
            outcome: dict[str, Any] | None = None

            while True:
                # Drain IPC messages
                while True:
                    try:
                        msg = ipc_queue.get_nowait()
                    except stdlib_queue.Empty:
                        break
                    msg_type = msg.get("type")
                    if msg_type == "progress":
                        stage = str(msg["stage"])
                        pct = int(msg["progress_pct"])
                        now_m = time.monotonic()
                        if msg.get("duration_seconds") is not None:
                            known_duration = float(msg["duration_seconds"])
                        if (
                            stage != last_stage
                            or abs(pct - last_progress_pct) >= 1
                            and (now_m - last_progress_persist) >= 2.0
                            or pct in {1, 5, 70, 85, 95, 100}
                        ):
                            self.queue.update_progress(
                                job_id=job_id,
                                stage=stage,
                                progress_pct=pct,
                                media_type=msg.get("media_type"),
                                duration_seconds=msg.get("duration_seconds"),
                            )
                            last_stage = stage
                            last_progress_pct = pct
                            last_progress_persist = now_m
                    elif msg_type in {"completed", "failed", "oom"}:
                        outcome = msg

                now_m = time.monotonic()
                if now_m - last_heartbeat >= self.settings.heartbeat_interval_seconds:
                    self.queue.renew_lease(job_id, self.worker_id)
                    last_heartbeat = now_m

                stop = self.queue.stop_requested(job_id)
                if stop == "pause":
                    # A job that has just ended is worth more than its pause
                    outcome = _pending_outcome(ipc_queue) or outcome
                    if outcome and outcome.get("type") in {"completed", "failed"}:
                        stop = None
                if stop is not None:
                    stopped_by = stop
                    proc.terminate()
                    proc.join(timeout=10)
                    if proc.is_alive():
                        proc.kill()
                        proc.join(timeout=5)
                    break

                timeout_limit = (
                    (known_duration or 600.0) * self.settings.job_timeout_factor
                    + self.settings.job_timeout_base_seconds
                )
                if (now_m - started_mono) > timeout_limit:
                    timed_out = True
                    proc.terminate()
                    proc.join(timeout=10)
                    if proc.is_alive():
                        proc.kill()
                        proc.join(timeout=5)
                    break

                if not proc.is_alive():
                    outcome = _pending_outcome(ipc_queue) or outcome
                    break

                time.sleep(0.1)

            proc.join(timeout=5)
            ipc_queue.close()

            if stopped_by is not None:
                self.storage.cleanup_work_dir(job_id)
                if stopped_by == "cancel":
                    self.queue.mark_cancelled(job_id)
                else:
                    self.queue.requeue_paused(job_id, self.worker_id)
                return

            if timed_out:
                self.storage.cleanup_work_dir(job_id)
                self.queue.fail_job(job_id, "JOB_TIMEOUT", "Job exceeded maximum allowed duration.")
                return

            if outcome and outcome.get("type") == "oom" and attempt_idx < len(ladder) - 1:
                logger.warning(
                    "CUDA OOM detected; retrying with reduced configuration",
                    extra={"job_id": job_id, "worker_id": self.worker_id},
                )
                continue

            final_outcome = outcome
            break

        self.storage.cleanup_work_dir(job_id)

        if final_outcome and final_outcome.get("type") == "completed":
            pb_rel = (
                self.storage.to_relpath(playback_path)
                if final_outcome.get("playback_generated") and playback_path.exists()
                else None
            )
            if (
                pb_rel is None
                and self.settings.keep_playback_audio
                and reused_playback_src is not None
                and reused_playback_src.exists()
            ):
                playback_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(reused_playback_src, playback_path)
                src_peaks = reused_playback_src.with_name("peaks.json")
                if src_peaks.is_file():
                    shutil.copy2(src_peaks, playback_path.with_name("peaks.json"))
                pb_rel = self.storage.to_relpath(playback_path)
            if base_result_job_id and not (self.storage.job_frames_dir(job_id) / "frames.json").is_file():
                copy_frames_if_available(self.storage, str(base_result_job_id), job_id)
            # The files first: once the database says "completed", the web may ask for them
            self.storage.sync.commit()
            self.queue.complete_job(
                job_id=job_id,
                result_relpath=self.storage.to_relpath(result_path),
                detected_language=str(final_outcome["detected_language"]),
                language_probability=float(final_outcome["language_probability"]),
                duration_seconds=float(final_outcome["duration_seconds"]),
                media_type=str(final_outcome["media_type"]),
                engine=dict(final_outcome["engine"]),
                metrics=dict(final_outcome["metrics"]),
                warnings=list(final_outcome["warnings"]),
                playback_relpath=pb_rel,
            )
            with create_session_factory(self.engine)() as session:
                completed_job = session.get(Job, job_id)
                if completed_job is not None:
                    record_completed_job_layers_and_unblock(
                        session=session,
                        job=completed_job,
                        settings=self.settings,
                        storage=self.storage,
                    )
                    self._save_search_text(session, job_id, result_path)
            if not self.settings.keep_original_media:
                self.storage.cleanup_input_dir(job_id)
        elif final_outcome and final_outcome.get("type") in {"failed", "oom"}:
            self.queue.fail_job(
                job_id=job_id,
                error_code=str(final_outcome["error_code"]),
                error_message=str(final_outcome["error_message"]),
                warnings=list(final_outcome.get("warnings") or []),
            )
        else:
            self.queue.fail_job(
                job_id=job_id,
                error_code="INTERNAL_ERROR",
                error_message="Worker child exited unexpectedly without reporting an outcome.",
            )

    def _translate_finished_job(self, claimed: ClaimedJob) -> None:
        """Translate a finished transcript from its saved text: no audio, no other stage.

        However it ends, the transcript is completed again: with the translation, or as it was
        and a warning that says why not.
        """
        job_id = claimed.job_id
        request = dict(claimed.options["_translate_existing"])
        result_path = self.storage.job_result_path(job_id)
        with create_session_factory(self.engine)() as s:
            job = s.get(Job, job_id)
            media_type = job.media_type if job is not None else None
        if not result_path.is_file():
            self.queue.end_translation(job_id, {"code": "TRANSLATION_FAILED", "message": "The transcript is missing."})
            return
        ctx = multiprocessing.get_context("spawn")
        outcome: dict[str, Any] | None = None
        stopped_by: StopRequest | None = None
        for attempt_idx, compute_type in enumerate(dict.fromkeys(c for _, c in self._build_oom_ladder())):
            ipc_queue = ctx.Queue()
            payload = {
                "job_id": job_id,
                "result_path": str(result_path),
                "translate_existing": request,
                "existing_warnings": claimed.existing_warnings,
                "known_media_type": media_type,
                "models_dir": str(self.settings.resolved_models_dir),
                "device": self.settings.device,
                "compute_type": compute_type,
                "hf_hub_offline": self.settings.hf_hub_offline,
                "translator_backend": self.settings.translator_backend,
                "translation_max_tokens": self.settings.translation_max_tokens,
                "allow_noncommercial_models": self.settings.allow_noncommercial_models,
                "argos_packages_dir": (
                    str(self.settings.argos_packages_dir) if self.settings.argos_packages_dir is not None else None
                ),
            }
            proc = ctx.Process(target=run_translation_in_child, args=(payload, ipc_queue), daemon=False)
            proc.start()
            outcome, stopped_by = self._follow_child(job_id, proc, ipc_queue)
            proc.join(timeout=5)
            ipc_queue.close()
            if stopped_by is not None or not (outcome and outcome.get("type") == "oom"):
                break
            if attempt_idx == 0:
                logger.warning("CUDA OOM while translating; retrying with less memory", extra={"job_id": job_id})

        if stopped_by == "pause":
            self.queue.requeue_paused(job_id, self.worker_id)
            return
        if stopped_by == "cancel":
            self.queue.end_translation(job_id, None)
            return
        if outcome and outcome.get("type") == "completed":
            self.storage.sync.commit()
            self.queue.complete_job(
                job_id=job_id,
                result_relpath=self.storage.to_relpath(result_path),
                detected_language=str(outcome["detected_language"]),
                language_probability=float(outcome["language_probability"]),
                duration_seconds=float(outcome["duration_seconds"]),
                media_type=str(outcome["media_type"]),
                engine=dict(outcome["engine"]),
                metrics=dict(outcome["metrics"]),
                warnings=list(outcome["warnings"]),
                options_update={"translate_to": request.get("translate_to"), "translator": request.get("translator")},
            )
            with create_session_factory(self.engine)() as session:
                self._save_search_text(session, job_id, result_path)
            return
        reason = (
            str(outcome.get("error_message") or "")
            if outcome
            else "The translation stopped without saying why."
        )
        code = str(outcome.get("error_code")) if outcome else "TRANSLATION_FAILED"
        if not code.startswith("TRANSLATION_"):
            code = "TRANSLATION_FAILED"
        self.queue.end_translation(job_id, {"code": code, "message": reason[:500]})

    def _follow_child(
        self, job_id: str, proc: Any, ipc_queue: Any
    ) -> tuple[dict[str, Any] | None, StopRequest | None]:
        """Pass on the child's progress until it ends, is stopped, or takes too long."""
        last_heartbeat = time.monotonic()
        started = last_heartbeat
        last_pct = -1
        outcome: dict[str, Any] | None = None
        # Only text: an hour of audio takes a few minutes; this is a limit, not an estimate
        limit = self.settings.job_timeout_base_seconds + 600.0 * self.settings.job_timeout_factor
        while True:
            while True:
                try:
                    msg = ipc_queue.get_nowait()
                except stdlib_queue.Empty:
                    break
                if msg.get("type") == "progress":
                    pct = int(msg["progress_pct"])
                    if pct != last_pct:
                        self.queue.update_progress(job_id=job_id, stage=str(msg["stage"]), progress_pct=pct)
                        last_pct = pct
                elif msg.get("type") in {"completed", "failed", "oom"}:
                    outcome = msg
            now = time.monotonic()
            if now - last_heartbeat >= self.settings.heartbeat_interval_seconds:
                self.queue.renew_lease(job_id, self.worker_id)
                last_heartbeat = now
            stop = self.queue.stop_requested(job_id)
            if stop == "pause":
                outcome = _pending_outcome(ipc_queue) or outcome
                if outcome and outcome.get("type") in {"completed", "failed"}:
                    stop = None
            timed_out = now - started > limit
            if stop is not None or timed_out:
                proc.terminate()
                proc.join(timeout=10)
                if proc.is_alive():
                    proc.kill()
                    proc.join(timeout=5)
                if timed_out and stop is None:
                    return {"type": "failed", "error_code": "TRANSLATION_FAILED", "error_message": "The translation took too long."}, None
                return None, stop
            if not proc.is_alive():
                return _pending_outcome(ipc_queue) or outcome, None
            time.sleep(0.1)

    def _save_search_text(self, session: Session, job_id: str, result_path: Path) -> None:
        try:
            save_search_text(session, job_id, read_result_json(result_path))
            session.commit()
        except Exception:  # noqa: BLE001 - the transcript is done; the maintenance adds it later
            session.rollback()
            logger.exception("Could not save the text to search", extra={"job_id": job_id})

    def process_one(self) -> bool:
        """Claim and execute a single queued job synchronously (useful for tests & CLI)."""
        self.storage.ensure_dirs()
        self.queue.reap_expired_leases(self.storage)
        claimed = self.queue.claim_next(self.worker_id)
        if claimed is None:
            return False
        self._execute_claimed_job(claimed)
        return True

    def run_until_empty(self, max_jobs: int | None = None) -> int:
        """Take jobs until the queue is empty and return how many ran (the GPU on Modal).

        The shared files are reloaded before each job, while nothing is open, and committed
        after it (also before it is marked completed, in ``_execute_claimed_job``).

        If the previous GPU was cut off, its job still looks taken until the lease expires:
        this waits for that and goes on with it, instead of leaving it to the periodic check.
        A lease that moves forward has a live worker (the other GPU): that one is not waited for.
        """
        done = 0
        first_seen: dict[str, datetime] | None = None
        give_up_at = 0.0
        while max_jobs is None or done < max_jobs:
            self.storage.sync.refresh()
            if self.process_one():
                self.storage.sync.commit()
                done += 1
                first_seen = None
                continue
            leases = self.queue.active_leases()
            if first_seen is None:
                first_seen = leases
                give_up_at = time.monotonic() + self.settings.lease_duration_seconds + 10
            maybe_lost = [until for job_id, until in leases.items() if first_seen.get(job_id) == until]
            if not maybe_lost or time.monotonic() >= give_up_at:
                break
            left = (min(maybe_lost) - datetime.now(timezone.utc)).total_seconds()
            self._stop_event.wait(
                timeout=max(
                    0.0,
                    min(
                        max(0.0, left) + 0.5,
                        self.settings.heartbeat_interval_seconds / 2,
                        give_up_at - time.monotonic(),
                    ),
                )
            )
        return done

    def _run_loop(self) -> None:
        self.storage.ensure_dirs()
        retention = RetentionService(self.settings, self.engine, self.storage)
        last_reap = 0.0
        while not self._stop_event.is_set():
            now_m = time.monotonic()
            if now_m - last_reap >= self.settings.reaper_interval_seconds:
                try:
                    self.queue.reap_expired_leases(self.storage)
                    retention.run_maintenance()
                except Exception:  # noqa: BLE001
                    logger.exception("Reaper/maintenance error", extra={"worker_id": self.worker_id})
                last_reap = now_m

            try:
                claimed = self.queue.claim_next(self.worker_id)
            except Exception:  # noqa: BLE001
                logger.exception("Claim error", extra={"worker_id": self.worker_id})
                claimed = None

            if claimed is not None:
                self._execute_claimed_job(claimed)
            else:
                self._stop_event.wait(timeout=self.settings.worker_poll_interval_seconds)

    def start_background(self) -> bool:
        if not self.lock.acquire():
            logger.info(
                "Another worker supervisor holds worker.lock; skipping embedded worker start.",
                extra={"worker_id": self.worker_id},
            )
            return False
        self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._run_loop, name=f"supervisor-{self.worker_id}", daemon=True
        )
        self._thread.start()
        return True

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=15)
            self._thread = None
        self.lock.release()

    def run_forever(self) -> None:
        if not self.lock.acquire():
            raise RuntimeError("Could not acquire worker.lock; another supervisor is running.")
        try:
            self._run_loop()
        finally:
            self.lock.release()
