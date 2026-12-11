# Review Package Task 1 (2a2e0b0..f29de33)

## Commits
f29de33 feat(api,peaks): add streaming FFmpeg audio peaks endpoint and summary metrics on JobSummary

## Stat
 backend/app/api/routes/jobs.py                     |  32 +++++
 backend/app/api/schemas.py                         |  15 ++-
 backend/app/pipeline/peaks.py                      | 142 +++++++++++++++++++++
 backend/app/services/dedup.py                      |   3 +
 backend/app/services/jobs.py                       |  24 +++-
 backend/app/services/storage.py                    |   5 +
 backend/app/worker/child.py                        |  10 +-
 backend/app/worker/supervisor.py                   |   3 +
 .../integration/test_speaker_names_and_playback.py |  40 ++++++
 backend/tests/unit/test_peaks.py                   |  79 ++++++++++++
 10 files changed, 347 insertions(+), 6 deletions(-)

## Diff
```diff
diff --git a/backend/app/api/routes/jobs.py b/backend/app/api/routes/jobs.py
index a5b4d1d..dca339e 100644
--- a/backend/app/api/routes/jobs.py
+++ b/backend/app/api/routes/jobs.py
@@ -11,32 +11,34 @@ from sqlalchemy.orm import Session
 
 from app.api.deps import (
     get_app_settings,
     get_db,
     get_job_queue,
     get_model_manager,
     get_storage,
     require_api_key,
 )
 from app.api.schemas import (
+    AudioPeaksResponse,
     JobDetail,
     JobListResponse,
     JobOptions,
     JobSummary,
     SpeakerNamesUpdateRequest,
     SpeakerNamesUpdateResponse,
 )
 from app.core.config import Settings
 from app.core.errors import AppError
 from app.db.models import ApiKey
 from app.models.manager import ModelManager
 from app.pipeline.exporters import export_result
+from app.pipeline.peaks import compute_audio_peaks, read_peaks_json, write_peaks_json
 from app.pipeline.result_store import read_result_json, write_result_json
 from app.queue.base import JobQueue
 from app.services.jobs import (
     cancel_job,
     create_direct_upload_job,
     delete_terminal_job,
     get_job_or_404,
     job_to_detail,
     job_to_summary,
     list_jobs,
@@ -337,20 +339,50 @@ def stream_playback(
         status_code=206,
         media_type="audio/ogg",
         headers={
             "Accept-Ranges": "bytes",
             "Content-Range": f"bytes {start}-{end}/{file_size}",
             "Content-Length": str(length),
         },
     )
 
 
+@router.get("/{job_id}/peaks", response_model=AudioPeaksResponse)
+def get_job_peaks(
+    job_id: str,
+    owner: ApiKey = Depends(require_api_key),
+    session: Session = Depends(get_db),
+    settings: Settings = Depends(get_app_settings),
+    storage: StorageService = Depends(get_storage),
+) -> AudioPeaksResponse:
+    job = get_job_or_404(session, job_id, owner, settings)
+    peaks_path = storage.job_peaks_path(job_id)
+    if peaks_path.is_file():
+        return AudioPeaksResponse.model_validate(read_peaks_json(peaks_path))
+    if not job.playback_relpath:
+        raise AppError(
+            "NOT_FOUND",
+            f"Playback audio for job '{job_id}' is not available.",
+            status_code=404,
+        )
+    pb_path = storage.from_relpath(job.playback_relpath)
+    if not pb_path.is_file():
+        raise AppError(
+            "NOT_FOUND",
+            f"Playback audio file for job '{job_id}' is missing.",
+            status_code=404,
+        )
+    payload = compute_audio_peaks(pb_path, duration_hint=job.duration_seconds)
+    write_peaks_json(peaks_path, payload)
+    return AudioPeaksResponse.model_validate(payload)
+
+
 @router.post("/{job_id}/cancel", response_model=JobSummary)
 def cancel_job_endpoint(
     job_id: str,
     owner: ApiKey = Depends(require_api_key),
     session: Session = Depends(get_db),
     settings: Settings = Depends(get_app_settings),
     storage: StorageService = Depends(get_storage),
 ) -> JobSummary:
     job = get_job_or_404(session, job_id, owner, settings)
     updated = cancel_job(session, job, storage)
diff --git a/backend/app/api/schemas.py b/backend/app/api/schemas.py
index e1891cd..3cc8fe4 100644
--- a/backend/app/api/schemas.py
+++ b/backend/app/api/schemas.py
@@ -49,45 +49,49 @@ class JobSummary(BaseModel):
     model_size: str | None = None
     detected_language: str | None = None
     requested_language: str | None = None
     enable_diarization: bool = False
     translate_to: str | None = None
     device: str | None = None
     compute_type: str | None = None
     created_at: datetime
     updated_at: datetime
     duplicate_of_active: bool = False
+    duration_seconds: float | None = None
+    has_playback: bool = False
+    word_count: int | None = None
+    speaker_count: int | None = None
+    rtf: float | None = None
+    processing_seconds: float | None = None
 
 
 class JobErrorInfo(BaseModel):
     code: str
     message: str
 
 
 class JobDetail(JobSummary):
     options: dict[str, Any]
     file_size_bytes: int
-    duration_seconds: float | None = None
     language_probability: float | None = None
     queue_position: int | None = None
     eta_seconds: float | None = None
     attempts: int
     engine: dict[str, Any] | None = None
     metrics: dict[str, Any] | None = None
     warnings: list[dict[str, Any]] = Field(default_factory=list)
     error: JobErrorInfo | None = None
     started_at: datetime | None = None
     completed_at: datetime | None = None
     input_sha256: str | None = None
     reuse: dict[str, Any] | None = None
     depends_on_job_id: str | None = None
-    has_playback: bool = False
 
 
 class JobListResponse(BaseModel):
     items: list[JobSummary]
     total: int
 
 
 class HealthResponse(BaseModel):
     status: str = "ok"
 
@@ -159,10 +163,17 @@ class CreateFromExistingRequest(BaseModel):
 
 
 class SpeakerNamesUpdateRequest(BaseModel):
     speaker_names: dict[str, str] = Field(default_factory=dict)
 
 
 class SpeakerNamesUpdateResponse(BaseModel):
     job_id: str
     speaker_names: dict[str, str]
     speakers: list[dict[str, Any]]
+
+
+class AudioPeaksResponse(BaseModel):
+    version: int = 1
+    peaks_per_second: float
+    duration_seconds: float
+    peaks: list[float]
diff --git a/backend/app/pipeline/peaks.py b/backend/app/pipeline/peaks.py
new file mode 100644
index 0000000..a0a6b09
--- /dev/null
+++ b/backend/app/pipeline/peaks.py
@@ -0,0 +1,142 @@
+from __future__ import annotations
+
+import array
+import json
+import math
+import os
+import subprocess
+import sys
+from pathlib import Path
+from typing import Any
+
+_SAMPLE_RATE = 8000
+
+
+def compute_audio_peaks(
+    media_path: Path,
+    peaks_per_second: int = 25,
+    max_peaks: int = 18000,
+    duration_hint: float | None = None,
+) -> dict[str, Any]:
+    """Extract normalized [0..1] amplitude peaks by streaming 8 kHz s16le PCM from FFmpeg."""
+    eff_pps = float(max(1, peaks_per_second))
+    if duration_hint and duration_hint > 0 and (duration_hint * eff_pps) > max_peaks:
+        eff_pps = max(1.0, round(max_peaks / duration_hint, 2))
+
+    samples_per_window = max(1, int(round(_SAMPLE_RATE / eff_pps)))
+    actual_pps = round(_SAMPLE_RATE / samples_per_window, 4)
+
+    proc = subprocess.Popen(
+        [
+            "ffmpeg",
+            "-nostdin",
+            "-hide_banner",
+            "-loglevel",
+            "error",
+            "-i",
+            str(media_path),
+            "-vn",
+            "-ac",
+            "1",
+            "-ar",
+            str(_SAMPLE_RATE),
+            "-f",
+            "s16le",
+            "-",
+        ],
+        stdin=subprocess.DEVNULL,
+        stdout=subprocess.PIPE,
+        stderr=subprocess.PIPE,
+    )
+
+    raw_maxima: list[int] = []
+    cur_max = 0
+    cur_count = 0
+    total_samples = 0
+    leftover = b""
+
+    try:
+        assert proc.stdout is not None
+        while True:
+            chunk = proc.stdout.read(65536)
+            if not chunk:
+                break
+            buf = leftover + chunk
+            usable_len = len(buf) - (len(buf) % 2)
+            leftover = buf[usable_len:]
+            if usable_len == 0:
+                continue
+
+            samples = array.array("h")
+            samples.frombytes(buf[:usable_len])
+            if sys.byteorder != "little":
+                samples.byteswap()
+
+            total_samples += len(samples)
+            idx = 0
+            n = len(samples)
+            while idx < n:
+                need = samples_per_window - cur_count
+                take = min(need, n - idx)
+                window_slice = samples[idx : idx + take]
+                if window_slice:
+                    hi = max(window_slice)
+                    lo = -min(window_slice)
+                    peak_val = hi if hi >= lo else lo
+                    if peak_val > cur_max:
+                        cur_max = peak_val
+                cur_count += take
+                idx += take
+                if cur_count >= samples_per_window:
+                    raw_maxima.append(cur_max)
+                    cur_max = 0
+                    cur_count = 0
+
+        if cur_count > 0:
+            raw_maxima.append(cur_max)
+
+        stderr_bytes = proc.stderr.read() if proc.stderr else b""
+        rc = proc.wait(timeout=120)
+    finally:
+        if proc.stdout:
+            proc.stdout.close()
+        if proc.stderr:
+            proc.stderr.close()
+
+    if rc != 0:
+        err_msg = stderr_bytes.decode("utf-8", errors="replace").strip()
+        raise RuntimeError(f"FFmpeg peak extraction failed (code {rc}): {err_msg}")
+
+    if len(raw_maxima) > max_peaks:
+        stride = math.ceil(len(raw_maxima) / max_peaks)
+        raw_maxima = [
+            max(raw_maxima[i : i + stride]) for i in range(0, len(raw_maxima), stride)
+        ]
+        actual_pps = round(actual_pps / stride, 4)
+
+    global_peak = max(raw_maxima, default=0)
+    scale = float(global_peak) if global_peak > 0 else 1.0
+    normalized = [round(min(1.0, v / scale), 3) for v in raw_maxima]
+    duration_seconds = round(total_samples / _SAMPLE_RATE, 3)
+
+    return {
+        "version": 1,
+        "peaks_per_second": actual_pps,
+        "duration_seconds": duration_seconds,
+        "peaks": normalized,
+    }
+
+
+def write_peaks_json(path: Path, payload: dict[str, Any]) -> None:
+    path.parent.mkdir(parents=True, exist_ok=True)
+    tmp_path = path.with_suffix(".json.tmp")
+    serialized = json.dumps(payload, separators=(",", ":")) + "\n"
+    with tmp_path.open("w", encoding="utf-8") as fh:
+        fh.write(serialized)
+        fh.flush()
+        os.fsync(fh.fileno())
+    os.replace(tmp_path, path)
+
+
+def read_peaks_json(path: Path) -> dict[str, Any]:
+    return json.loads(path.read_text(encoding="utf-8"))
diff --git a/backend/app/services/dedup.py b/backend/app/services/dedup.py
index bf2330c..251a247 100644
--- a/backend/app/services/dedup.py
+++ b/backend/app/services/dedup.py
@@ -324,20 +324,23 @@ def copy_playback_if_available(
     if not source_job.playback_relpath:
         return None
     try:
         src = storage.from_relpath(source_job.playback_relpath)
     except ValueError:
         return None
     if not src.exists():
         return None
     dst = storage.job_playback_path(new_job_id)
     shutil.copy2(src, dst)
+    src_peaks = src.with_name("peaks.json")
+    if src_peaks.is_file():
+        shutil.copy2(src_peaks, dst.with_name("peaks.json"))
     return storage.to_relpath(dst)
 
 
 def record_job_layers(
     session: Session,
     job_id: str,
     layer_keys: dict[str, tuple[str, dict[str, Any]]],
     stage_seconds: dict[str, float] | None = None,
     reused_sources: dict[str, tuple[str, float]] | None = None,
 ) -> None:
diff --git a/backend/app/services/jobs.py b/backend/app/services/jobs.py
index 137ec9e..c408a30 100644
--- a/backend/app/services/jobs.py
+++ b/backend/app/services/jobs.py
@@ -92,29 +92,43 @@ def validate_job_options(
                     )
     data = options.model_dump()
     if data.get("hotwords") is not None:
         data["hotwords"] = " ".join(data["hotwords"])
     return data
 
 
 def _extract_summary_config(job: Job) -> dict[str, Any]:
     opts = job.options or {}
     eng = job.engine or {}
-    eff = (job.metrics or {}).get("effective_config") or {}
+    metrics = job.metrics or {}
+    eff = metrics.get("effective_config") or {}
+    stage_secs = metrics.get("stage_seconds")
+    proc_sec: float | None = None
+    if isinstance(stage_secs, dict) and stage_secs:
+        proc_sec = round(
+            sum(float(v) for v in stage_secs.values() if isinstance(v, (int, float))),
+            3,
+        )
     return {
         "model_size": eng.get("model") or eff.get("model_size") or opts.get("model_size"),
         "detected_language": job.detected_language,
         "requested_language": opts.get("language"),
         "enable_diarization": bool(opts.get("enable_diarization", False)),
         "translate_to": opts.get("translate_to"),
         "device": eng.get("device") or eff.get("device"),
         "compute_type": eng.get("compute_type") or eff.get("compute_type"),
+        "duration_seconds": job.duration_seconds,
+        "has_playback": bool(job.playback_relpath),
+        "word_count": metrics.get("word_count"),
+        "speaker_count": metrics.get("speaker_count"),
+        "rtf": metrics.get("rtf"),
+        "processing_seconds": proc_sec,
     }
 
 
 def job_to_summary(job: Job, duplicate_of_active: bool = False) -> JobSummary:
     return JobSummary(
         id=job.id,
         status=job.status,
         stage=job.stage,
         progress_pct=job.progress_pct,
         original_filename=job.original_filename,
@@ -137,35 +151,33 @@ def job_to_detail(job: Job, queue: JobQueue, session: Session | None = None) ->
         id=job.id,
         status=job.status,
         stage=job.stage,
         progress_pct=job.progress_pct,
         original_filename=job.original_filename,
         media_type=job.media_type,
         created_at=job.created_at,
         updated_at=job.updated_at,
         options=dict(job.options or {}),
         file_size_bytes=job.file_size_bytes,
-        duration_seconds=job.duration_seconds,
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
-        has_playback=bool(job.playback_relpath),
         **cfg,
     )
 
 
 def create_job_with_dedup(
     *,
     job_id: str,
     original_filename: str,
     file_size_bytes: int,
     input_relpath: str | None,
@@ -514,39 +526,45 @@ def create_job_from_existing(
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
+        playback_relpath = (
+            copy_playback_if_available(storage, plan.source_job, job_id)
+            if settings.keep_playback_audio
+            else None
+        )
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
             metrics=reuse_metrics,
             input_relpath=None,
             result_relpath=result_relpath,
+            playback_relpath=playback_relpath,
             input_size_bytes=plan.source_job.input_size_bytes,
             input_quick_hash=plan.source_job.input_quick_hash,
             input_sha256=norm_sha,
             reuse_mode="auto",
             started_at=now,
             completed_at=now,
         )
         session.add(job)
         record_job_layers(
             session=session,
diff --git a/backend/app/services/storage.py b/backend/app/services/storage.py
index 220abce..9e3ef4e 100644
--- a/backend/app/services/storage.py
+++ b/backend/app/services/storage.py
@@ -58,20 +58,25 @@ class StorageService:
     def job_result_path(self, job_id: str) -> Path:
         path = self.job_dir(job_id) / "result.json"
         path.parent.mkdir(parents=True, exist_ok=True)
         return path
 
     def job_playback_path(self, job_id: str) -> Path:
         path = self.job_dir(job_id) / "playback.opus"
         path.parent.mkdir(parents=True, exist_ok=True)
         return path
 
+    def job_peaks_path(self, job_id: str) -> Path:
+        path = self.job_dir(job_id) / "peaks.json"
+        path.parent.mkdir(parents=True, exist_ok=True)
+        return path
+
     def upload_part_path(self, upload_id: str) -> Path:
         path = self.data_dir / "uploads" / f"{upload_id}.part"
         path.parent.mkdir(parents=True, exist_ok=True)
         return path
 
     def cleanup_work_dir(self, job_id: str) -> None:
         work_dir = self.job_dir(job_id) / "work"
         if work_dir.exists():
             shutil.rmtree(work_dir, ignore_errors=True)
 
diff --git a/backend/app/worker/child.py b/backend/app/worker/child.py
index f467799..94c32d4 100644
--- a/backend/app/worker/child.py
+++ b/backend/app/worker/child.py
@@ -11,20 +11,21 @@ from app.pipeline.asr import (
     FakeTranscriptionEngine,
     FasterWhisperEngine,
     TranscriptionRequest,
 )
 from app.pipeline.diarization import (
     FakeDiarizationEngine,
     PyannoteDiarizationEngine,
     assign_speakers_to_segments,
 )
 from app.pipeline.media import FFmpegMediaProcessor
+from app.pipeline.peaks import compute_audio_peaks, write_peaks_json
 from app.pipeline.result_store import read_result_json, write_result_json
 from app.pipeline.translation import create_translation_engine, translate_segments
 from app.pipeline.types import JobResultPayload, Segment, WordTiming
 
 
 def _encode_playback_opus(wav_path: Path, output_opus: Path) -> bool:
     output_opus.parent.mkdir(parents=True, exist_ok=True)
     proc = subprocess.run(
         [
             "ffmpeg",
@@ -496,21 +497,28 @@ def run_job_in_child(payload: dict[str, Any], event_queue: Any) -> None:
             translated_full_text=translated_full_text,
             warnings=warnings,
             reused_from=reused_from,
             public_options=public_options,
             engine_info=engine_info,
             metrics=final_metrics,
         )
 
         playback_generated = False
         if payload.get("keep_playback_audio") and payload.get("playback_path") and work_wav.exists():
-            playback_generated = _encode_playback_opus(work_wav, Path(payload["playback_path"]))
+            playback_out = Path(payload["playback_path"])
+            playback_generated = _encode_playback_opus(work_wav, playback_out)
+            if playback_generated:
+                try:
+                    peaks_payload = compute_audio_peaks(playback_out, duration_hint=duration_seconds)
+                    write_peaks_json(playback_out.with_name("peaks.json"), peaks_payload)
+                except Exception:  # noqa: BLE001
+                    pass
 
         event_queue.put(
             {
                 "type": "completed",
                 "detected_language": detected_language,
                 "language_probability": language_probability,
                 "duration_seconds": duration_seconds,
                 "media_type": media_type,
                 "engine": engine_info,
                 "metrics": final_metrics,
diff --git a/backend/app/worker/supervisor.py b/backend/app/worker/supervisor.py
index 6fc9eef..22b58c0 100644
--- a/backend/app/worker/supervisor.py
+++ b/backend/app/worker/supervisor.py
@@ -256,20 +256,23 @@ class WorkerSupervisor:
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
+                src_peaks = reused_playback_src.with_name("peaks.json")
+                if src_peaks.is_file():
+                    shutil.copy2(src_peaks, playback_path.with_name("peaks.json"))
                 pb_rel = self.storage.to_relpath(playback_path)
             self.queue.complete_job(
                 job_id=job_id,
                 result_relpath=self.storage.to_relpath(result_path),
                 detected_language=str(final_outcome["detected_language"]),
                 language_probability=float(final_outcome["language_probability"]),
                 duration_seconds=float(final_outcome["duration_seconds"]),
                 media_type=str(final_outcome["media_type"]),
                 engine=dict(final_outcome["engine"]),
                 metrics=dict(final_outcome["metrics"]),
diff --git a/backend/tests/integration/test_speaker_names_and_playback.py b/backend/tests/integration/test_speaker_names_and_playback.py
index 578d371..0766e52 100644
--- a/backend/tests/integration/test_speaker_names_and_playback.py
+++ b/backend/tests/integration/test_speaker_names_and_playback.py
@@ -200,10 +200,50 @@ def test_speaker_names_metrics_and_default_playback_with_dedup(tmp_path: Path) -
                 )
             },
         )
         assert r3.status_code == 201
         dup_job_id = r3.json()["id"]
         dup_detail = client.get(f"/api/v1/jobs/{dup_job_id}", headers=headers).json()
         assert dup_detail["has_playback"] is True
         dup_pb = client.get(f"/api/v1/jobs/{dup_job_id}/playback", headers=headers)
         assert dup_pb.status_code == 200
         assert dup_pb.content.startswith(b"OggS")
+
+        # 4. Audio peaks endpoint (precomputed, on-demand regeneration, and dedup copy)
+        peaks_resp = client.get(f"/api/v1/jobs/{diar_job_id}/peaks", headers=headers)
+        assert peaks_resp.status_code == 200
+        peaks_data = peaks_resp.json()
+        assert peaks_data["version"] == 1
+        assert peaks_data["peaks_per_second"] > 0
+        assert len(peaks_data["peaks"]) >= 10
+
+        # Delete peaks.json on disk to simulate legacy job with playback.opus -> regenerated on demand
+        peaks_file = app.state.storage.job_peaks_path(diar_job_id)
+        assert peaks_file.exists()
+        peaks_file.unlink()
+        regen_resp = client.get(f"/api/v1/jobs/{diar_job_id}/peaks", headers=headers)
+        assert regen_resp.status_code == 200
+        assert peaks_file.exists()
+        assert len(regen_resp.json()["peaks"]) == len(peaks_data["peaks"])
+
+        # Deduplicated job also serves peaks
+        dup_peaks = client.get(f"/api/v1/jobs/{dup_job_id}/peaks", headers=headers)
+        assert dup_peaks.status_code == 200
+        assert len(dup_peaks.json()["peaks"]) == len(peaks_data["peaks"])
+
+        # Missing playback + peaks on disk returns 404 NOT_FOUND
+        app.state.storage.job_peaks_path(dup_job_id).unlink(missing_ok=True)
+        app.state.storage.job_playback_path(dup_job_id).unlink(missing_ok=True)
+        missing_pb_peaks = client.get(f"/api/v1/jobs/{dup_job_id}/peaks", headers=headers)
+        assert missing_pb_peaks.status_code == 404
+        assert missing_pb_peaks.json()["error"]["code"] == "NOT_FOUND"
+
+        # 5. Enriched JobSummary in GET /api/v1/jobs includes duration and quick metrics
+        jobs_list = client.get("/api/v1/jobs", headers=headers).json()["items"]
+        by_id = {item["id"]: item for item in jobs_list}
+        diar_summary = by_id[diar_job_id]
+        assert diar_summary["has_playback"] is True
+        assert diar_summary["duration_seconds"] is not None and diar_summary["duration_seconds"] > 1.0
+        assert diar_summary["word_count"] >= 3
+        assert diar_summary["speaker_count"] == 2
+        assert diar_summary["rtf"] is not None
+        assert diar_summary["processing_seconds"] is not None
diff --git a/backend/tests/unit/test_peaks.py b/backend/tests/unit/test_peaks.py
new file mode 100644
index 0000000..6749c5d
--- /dev/null
+++ b/backend/tests/unit/test_peaks.py
@@ -0,0 +1,79 @@
+from __future__ import annotations
+
+import subprocess
+from pathlib import Path
+
+import pytest
+
+from app.pipeline.peaks import compute_audio_peaks, read_peaks_json, write_peaks_json
+
+
+def test_compute_audio_peaks_normalizes_and_persists_atomically(tmp_path: Path) -> None:
+    wav_path = tmp_path / "tone_and_silence.wav"
+    proc = subprocess.run(
+        [
+            "ffmpeg",
+            "-y",
+            "-hide_banner",
+            "-loglevel",
+            "error",
+            "-f",
+            "lavfi",
+            "-i",
+            "sine=frequency=440:duration=1",
+            "-af",
+            "apad=pad_dur=1",
+            str(wav_path),
+        ],
+        capture_output=True,
+        text=True,
+        check=False,
+    )
+    assert proc.returncode == 0, proc.stderr
+
+    data = compute_audio_peaks(wav_path, peaks_per_second=20)
+    assert data["version"] == 1
+    assert data["peaks_per_second"] == 20.0
+    assert 1.8 <= data["duration_seconds"] <= 2.3
+    peaks = data["peaks"]
+    assert 35 <= len(peaks) <= 46
+    assert all(0.0 <= p <= 1.0 for p in peaks)
+    # First second has sine wave (high amplitude), second half is padded silence (near zero)
+    assert max(peaks[:15]) >= 0.9
+    assert max(peaks[-10:]) <= 0.05
+
+    out_json = tmp_path / "peaks.json"
+    write_peaks_json(out_json, data)
+    assert out_json.is_file()
+    assert not list(tmp_path.glob("*.tmp"))
+    loaded = read_peaks_json(out_json)
+    assert loaded == data
+
+
+def test_compute_audio_peaks_respects_max_peaks_and_raises_on_bad_input(tmp_path: Path) -> None:
+    wav_path = tmp_path / "two_sec.wav"
+    proc = subprocess.run(
+        [
+            "ffmpeg",
+            "-y",
+            "-hide_banner",
+            "-loglevel",
+            "error",
+            "-f",
+            "lavfi",
+            "-i",
+            "sine=frequency=440:duration=2",
+            str(wav_path),
+        ],
+        capture_output=True,
+        text=True,
+        check=False,
+    )
+    assert proc.returncode == 0, proc.stderr
+
+    capped = compute_audio_peaks(wav_path, peaks_per_second=25, max_peaks=15)
+    assert len(capped["peaks"]) <= 15
+    assert capped["peaks_per_second"] < 25.0
+
+    with pytest.raises(RuntimeError, match="FFmpeg peak extraction failed"):
+        compute_audio_peaks(tmp_path / "nonexistent_file.wav")

```
