"""Benchmark runner for Audio2text (§8 Nivel 2)."""
from __future__ import annotations

import argparse
import csv
import ctypes
import importlib.metadata
import inspect
import json
import platform
import subprocess
import sys
import tempfile
import time
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_BACKEND_ROOT = Path(__file__).resolve().parents[1]
_REPO_ROOT = _BACKEND_ROOT.parent
if str(_BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(_BACKEND_ROOT))

from app.bench.metrics import compute_cer, compute_chrf, compute_der, compute_wer, parse_rttm
from app.bench.resources import ResourceMonitor
from app.core.config import get_settings
from app.pipeline.asr import FasterWhisperEngine, TranscriptionRequest, flag_hallucinations
from app.pipeline.diarization import PyannoteDiarizationEngine, assign_speakers_to_segments
from app.pipeline.media import FFmpegMediaProcessor
from app.pipeline.translation import create_translation_engine, translate_segments
from app.pipeline.types import Segment, WordTiming


@dataclass
class BenchmarkRow:
    sample: str
    model: str
    device: str
    compute_type: str
    asr_mode: str
    duration_seconds: float
    cold_model_load_seconds: float
    warm_model_load_seconds: float
    extracting_seconds: float
    transcribing_seconds: float
    diarizing_seconds: float | None
    translating_seconds: float | None
    total_inference_seconds: float
    rtf: float
    peak_ram_mb: float
    peak_vram_mb: float | None
    detected_language: str
    language_probability: float
    wer: float | None
    cer: float | None
    der: float | None
    chrf: float | None
    warnings: str


def _pkg_version(name: str) -> str:
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return "not installed"


def _ffmpeg_version() -> str:
    try:
        proc = subprocess.run(
            ["ffmpeg", "-version"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout.splitlines()[0].strip()
    except Exception:  # noqa: BLE001
        pass
    return "unavailable"


def _windows_total_ram_gb() -> float | None:
    if sys.platform != "win32":
        return None
    try:
        class _MemoryStatusEx(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong),
                ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]

        mem = _MemoryStatusEx()
        mem.dwLength = ctypes.sizeof(_MemoryStatusEx)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(mem)):
            return round(mem.ullTotalPhys / (1024**3), 1)
    except Exception:  # noqa: BLE001
        pass
    return None


def _collect_hardware_info() -> dict[str, Any]:
    ram_gb: float | None = None
    try:
        import psutil  # noqa: PLC0415

        ram_gb = round(psutil.virtual_memory().total / (1024**3), 1)
    except ImportError:
        ram_gb = _windows_total_ram_gb()

    gpu_name = "None"
    driver_version = "N/A"
    try:
        import pynvml  # noqa: PLC0415

        pynvml.nvmlInit()
        if pynvml.nvmlDeviceGetCount() > 0:
            handle = pynvml.nvmlDeviceGetHandleByIndex(0)
            name = pynvml.nvmlDeviceGetName(handle)
            gpu_name = name.decode() if isinstance(name, bytes) else str(name)
            drv = pynvml.nvmlSystemGetDriverVersion()
            driver_version = drv.decode() if isinstance(drv, bytes) else str(drv)
        pynvml.nvmlShutdown()
    except Exception:  # noqa: BLE001
        pass

    return {
        "os": f"{platform.system()} {platform.release()} ({platform.machine()})",
        "cpu": platform.processor() or platform.machine(),
        "ram_gb": ram_gb,
        "gpu": gpu_name,
        "nvidia_driver": driver_version,
        "python": platform.python_version(),
        "ffmpeg": _ffmpeg_version(),
        "faster_whisper": _pkg_version("faster-whisper"),
        "ctranslate2": _pkg_version("ctranslate2"),
        "pyannote_audio": _pkg_version("pyannote.audio"),
        "argostranslate": _pkg_version("argostranslate"),
    }


def _default_manifest(samples_dir: Path) -> list[dict[str, Any]]:
    candidates = [
        {
            "name": "sample_es_short",
            "audio": samples_dir / "sample_es.wav",
            "ref_txt": samples_dir / "sample_es.ref.txt",
        },
        {
            "name": "sample_en_short",
            "audio": samples_dir / "sample_en.wav",
            "ref_txt": samples_dir / "sample_en.ref.txt",
        },
        {
            "name": "sample_long_es",
            "audio": samples_dir / "sample_long_es.wav",
            "ref_txt": samples_dir / "sample_long_es.ref.txt",
        },
    ]
    return [c for c in candidates if Path(c["audio"]).exists()]


def _run_asr_with_loaded_model(
    model_obj: Any,
    wav_path: Path,
    duration_seconds: float,
    request: TranscriptionRequest,
) -> tuple[str, float, list[Segment], list[dict[str, str]]]:
    from faster_whisper import BatchedInferencePipeline  # noqa: PLC0415

    condition_prev = duration_seconds <= 600.0
    common_kwargs: dict[str, Any] = {
        "language": request.language,
        "beam_size": request.beam_size,
        "word_timestamps": True,
        "vad_filter": True,
        "condition_on_previous_text": condition_prev,
        "initial_prompt": request.initial_prompt,
        "hotwords": request.hotwords,
    }

    if request.asr_mode == "batched" and request.device == "cuda":
        pipeline = BatchedInferencePipeline(model=model_obj)
        sig = inspect.signature(pipeline.transcribe)
        common_kwargs["batch_size"] = request.batch_size
        if "language_detection_segments" in sig.parameters:
            common_kwargs["language_detection_segments"] = request.lang_detect_windows
        filtered = {k: v for k, v in common_kwargs.items() if k in sig.parameters and v is not None}
        raw_segments, info = pipeline.transcribe(str(wav_path), **filtered)
    else:
        sig = inspect.signature(model_obj.transcribe)
        if "language_detection_segments" in sig.parameters:
            common_kwargs["language_detection_segments"] = request.lang_detect_windows
        filtered = {k: v for k, v in common_kwargs.items() if k in sig.parameters and v is not None}
        raw_segments, info = model_obj.transcribe(str(wav_path), **filtered)

    segments: list[Segment] = []
    for idx, seg in enumerate(raw_segments):
        words = [
            WordTiming(
                start=float(w.start),
                end=float(w.end),
                word=str(w.word).strip(),
                probability=float(getattr(w, "probability", 1.0) or 1.0),
            )
            for w in (getattr(seg, "words", None) or [])
        ]
        segments.append(
            Segment(
                id=idx,
                source_segment_id=idx,
                start=float(seg.start),
                end=float(seg.end),
                text=str(seg.text).strip(),
                avg_logprob=getattr(seg, "avg_logprob", None),
                no_speech_prob=getattr(seg, "no_speech_prob", None),
                words=words,
            )
        )

    chosen_lang = str(getattr(info, "language", request.language or "unknown"))
    lang_prob = float(getattr(info, "language_probability", 1.0))

    warnings: list[dict[str, str]] = []
    if request.language is None and lang_prob < request.lang_confidence_warn:
        warnings.append(
            {
                "code": "LOW_LANGUAGE_CONFIDENCE",
                "message": f"Language detection confidence {lang_prob:.2f} below {request.lang_confidence_warn:.2f}.",
            }
        )
    if flag_hallucinations(segments):
        warnings.append(
            {
                "code": "POSSIBLE_HALLUCINATIONS",
                "message": "Detected repetitive or low-confidence ASR segments.",
            }
        )
    return chosen_lang, round(lang_prob, 4), segments, warnings


def run_benchmark(
    *,
    samples: list[dict[str, Any]],
    models: list[str],
    device: str,
    compute_type: str,
    asr_mode: str,
    diarize: bool,
    translate_to: str | None,
    models_dir: Path,
    offline: bool,
    diarization_model: str = "pyannote-community-1",
) -> tuple[dict[str, Any], list[BenchmarkRow]]:
    from faster_whisper import WhisperModel  # noqa: PLC0415

    hw = _collect_hardware_info()
    media_proc = FFmpegMediaProcessor()
    rows: list[BenchmarkRow] = []

    resolver = FasterWhisperEngine(models_dir=models_dir, offline=offline)
    for model_alias in models:
        model_source = resolver._resolve_model_target(model_alias)

        # Measure cold model load, then reload once to measure warm cache load (§8 Nivel 2)
        t_cold = time.perf_counter()
        cold_model = WhisperModel(
            model_source,
            device=device,
            compute_type=compute_type,
            local_files_only=offline,
        )
        cold_load_s = round(time.perf_counter() - t_cold, 3)
        del cold_model

        t_warm = time.perf_counter()
        model_obj = WhisperModel(
            model_source,
            device=device,
            compute_type=compute_type,
            local_files_only=offline,
        )
        warm_load_s = round(time.perf_counter() - t_warm, 3)

        for sample in samples:
            sample_name = str(sample["name"])
            audio_path = Path(sample["audio"])
            ref_txt_path = Path(sample["ref_txt"]) if sample.get("ref_txt") else None
            ref_rttm_path = Path(sample["ref_rttm"]) if sample.get("ref_rttm") else None
            ref_trans_path = Path(sample["ref_translation"]) if sample.get("ref_translation") else None

            with tempfile.TemporaryDirectory() as td:
                work_wav = Path(td) / "work.wav"
                with ResourceMonitor() as mon:
                    t_ext = time.perf_counter()
                    media_info = media_proc.probe_and_extract(audio_path, work_wav)
                    extract_s = round(time.perf_counter() - t_ext, 3)

                    req = TranscriptionRequest(
                        audio_path=work_wav,
                        duration_seconds=media_info.duration_seconds,
                        model_size=model_alias,
                        language=sample.get("language"),
                        asr_mode=asr_mode,
                        device=device,
                        compute_type=compute_type,
                    )
                    t_asr = time.perf_counter()
                    det_lang, lang_prob, segments, warns = _run_asr_with_loaded_model(
                        model_obj,
                        work_wav,
                        media_info.duration_seconds,
                        req,
                    )
                    asr_s = round(time.perf_counter() - t_asr, 3)

                    diar_s: float | None = None
                    if diarize:
                        t_d = time.perf_counter()
                        turns = PyannoteDiarizationEngine(
                            models_dir=models_dir, offline=offline, model_alias=diarization_model
                        ).diarize(work_wav, device=device)
                        segments, _ = assign_speakers_to_segments(segments, turns)
                        diar_s = round(time.perf_counter() - t_d, 3)
                    else:
                        turns = []

                    trans_s: float | None = None
                    translated_full = ""
                    if translate_to and det_lang.lower() != translate_to.lower():
                        t_tr = time.perf_counter()
                        settings = get_settings()
                        tr_eng = create_translation_engine(
                            settings.translator_backend,
                            models_dir=models_dir,
                            device=device,
                            compute_type=compute_type,
                            offline=offline,
                            allow_noncommercial=settings.allow_noncommercial_models,
                            argos_packages_dir=settings.argos_packages_dir,
                        )
                        if tr_eng.supports_pair(det_lang, translate_to):
                            segments, translated_full = translate_segments(
                                tr_eng, segments, det_lang, translate_to
                            )
                            trans_s = round(time.perf_counter() - t_tr, 3)

                total_inf = round(extract_s + asr_s + (diar_s or 0.0) + (trans_s or 0.0), 3)
                rtf = round(total_inf / max(0.001, media_info.duration_seconds), 4)
                full_text = " ".join(s.text for s in segments if s.text)

                wer: float | None = None
                cer: float | None = None
                if ref_txt_path and ref_txt_path.exists():
                    ref_text = ref_txt_path.read_text(encoding="utf-8")
                    wer = round(compute_wer(ref_text, full_text), 4)
                    cer = round(compute_cer(ref_text, full_text), 4)

                der: float | None = None
                if diarize and ref_rttm_path and ref_rttm_path.exists():
                    ref_turns = parse_rttm(ref_rttm_path.read_text(encoding="utf-8"))
                    der = round(compute_der(ref_turns, turns), 4)

                chrf: float | None = None
                if translated_full and ref_trans_path and ref_trans_path.exists():
                    ref_tr = ref_trans_path.read_text(encoding="utf-8")
                    chrf = round(compute_chrf(ref_tr, translated_full), 2)

                rows.append(
                    BenchmarkRow(
                        sample=sample_name,
                        model=model_alias,
                        device=device,
                        compute_type=compute_type,
                        asr_mode=asr_mode,
                        duration_seconds=round(media_info.duration_seconds, 2),
                        cold_model_load_seconds=cold_load_s,
                        warm_model_load_seconds=warm_load_s,
                        extracting_seconds=extract_s,
                        transcribing_seconds=asr_s,
                        diarizing_seconds=diar_s,
                        translating_seconds=trans_s,
                        total_inference_seconds=total_inf,
                        rtf=rtf,
                        peak_ram_mb=mon.peak_ram_mb,
                        peak_vram_mb=mon.peak_vram_mb,
                        detected_language=det_lang,
                        language_probability=lang_prob,
                        wer=wer,
                        cer=cer,
                        der=der,
                        chrf=chrf,
                        warnings=",".join(w["code"] for w in warns) or "-",
                    )
                )

        del model_obj

    return hw, rows


def write_reports(
    hw: dict[str, Any],
    rows: list[BenchmarkRow],
    out_dir: Path,
    report_name: str,
) -> tuple[Path, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    csv_path = out_dir / f"{report_name}.csv"
    md_path = out_dir / f"{report_name}.md"

    fieldnames = list(BenchmarkRow.__dataclass_fields__.keys())
    with csv_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for row in rows:
            writer.writerow(asdict(row))

    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    lines = [
        f"# Audio2text Benchmark Report — {report_name}",
        "",
        f"- **Generated:** {now_iso}",
        f"- **OS:** {hw['os']}",
        f"- **CPU:** {hw['cpu']} (RAM: {hw['ram_gb']} GB)",
        f"- **GPU:** {hw['gpu']} (Driver: {hw['nvidia_driver']})",
        f"- **FFmpeg:** `{hw['ffmpeg']}`",
        (
            f"- **Libraries:** Python `{hw['python']}` · faster-whisper `{hw['faster_whisper']}` "
            f"· ctranslate2 `{hw['ctranslate2']}` · pyannote `{hw['pyannote_audio']}` · argos `{hw['argostranslate']}`"
        ),
        "",
        "| Sample | Model | Device / Type | Dur (s) | Cold Load (s) | Warm Load (s) | ASR (s) | Total Inf (s) | RTF | Peak RAM (MB) | Peak VRAM (MB) | Lang (Prob) | WER | CER | DER | chrF | Warnings |",
        "|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---|",
    ]
    for r in rows:
        lines.append(
            f"| `{r.sample}` | `{r.model}` | {r.device}/{r.compute_type} ({r.asr_mode}) "
            f"| {r.duration_seconds:.2f} | {r.cold_model_load_seconds:.3f} | {r.warm_model_load_seconds:.3f} "
            f"| {r.transcribing_seconds:.3f} | {r.total_inference_seconds:.3f} | **{r.rtf:.4f}** "
            f"| {r.peak_ram_mb:.1f} | {r.peak_vram_mb if r.peak_vram_mb is not None else '-'} "
            f"| {r.detected_language} ({r.language_probability:.2f}) "
            f"| {f'{r.wer:.4f}' if r.wer is not None else '-'} "
            f"| {f'{r.cer:.4f}' if r.cer is not None else '-'} "
            f"| {f'{r.der:.4f}' if r.der is not None else '-'} "
            f"| {f'{r.chrf:.2f}' if r.chrf is not None else '-'} | {r.warnings} |"
        )
    md_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return md_path, csv_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Audio2text quality & performance benchmark suite.")
    parser.add_argument("--manifest", type=Path, default=None, help="JSON manifest of samples.")
    parser.add_argument("--models", nargs="+", default=["tiny", "small"], help="Whisper models to test.")
    parser.add_argument("--device", default="cpu", help="cpu or cuda")
    parser.add_argument("--compute-type", default="int8", help="int8, float16, int8_float16, float32")
    parser.add_argument("--asr-mode", default="sequential", choices=["sequential", "batched"])
    parser.add_argument("--diarize", action="store_true", help="Enable diarization benchmark.")
    parser.add_argument(
        "--diarization-model",
        default=None,
        help="pyannote model alias (default: DEFAULT_DIARIZATION_MODEL, the same one the app uses).",
    )
    parser.add_argument("--translate-to", default=None, help="Enable translation target language.")
    parser.add_argument("--out-dir", type=Path, default=_REPO_ROOT / "docs" / "benchmarks")
    parser.add_argument(
        "--report-name",
        default=datetime.now(timezone.utc).strftime("%Y-%m-%d-benchmark"),
    )
    args = parser.parse_args(argv)

    settings = get_settings()
    if args.manifest is not None:
        samples = json.loads(args.manifest.read_text(encoding="utf-8"))
    else:
        samples = _default_manifest(_BACKEND_ROOT / "data" / "test_samples")

    if not samples:
        print("No benchmark samples found.", file=sys.stderr)
        return 2

    hw, rows = run_benchmark(
        samples=samples,
        models=args.models,
        device=args.device,
        compute_type=args.compute_type,
        asr_mode=args.asr_mode,
        diarize=args.diarize,
        translate_to=args.translate_to,
        models_dir=settings.resolved_models_dir,
        offline=settings.hf_hub_offline,
        diarization_model=args.diarization_model or settings.default_diarization_model,
    )
    md_path, csv_path = write_reports(hw, rows, args.out_dir, args.report_name)
    print(f"Benchmark complete:\n  Markdown: {md_path}\n  CSV:      {csv_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
