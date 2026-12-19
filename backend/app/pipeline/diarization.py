from __future__ import annotations

import contextlib
import inspect
import os
import wave
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from app.pipeline.types import Segment, WordTiming


@dataclass(frozen=True)
class SpeakerTurn:
    """Contiguous time interval attributed to a raw speaker label."""

    start: float
    end: float
    speaker: str


# How far along the whole identification each step of pyannote goes (from, to); grouping the
# voices comes last and does not report how it advances
_STEP_SPANS = {"segmentation": (0.0, 0.15), "embeddings": (0.15, 0.95)}


def progress_hook(on_progress: Callable[[float], None]) -> Callable[..., None]:
    """A pyannote ``hook`` that turns the progress of each step into one fraction from 0 to 1."""

    def hook(
        step_name: str,
        step_artifact: Any = None,
        file: Any = None,
        total: int | None = None,
        completed: int | None = None,
    ) -> None:
        span = _STEP_SPANS.get(step_name)
        if span is None or not total or completed is None:
            return
        start, end = span
        on_progress(start + (end - start) * max(0.0, min(1.0, completed / total)))

    return hook


class DiarizationEngine(Protocol):
    """Protocol implemented by speaker diarization engines."""

    def diarize(
        self,
        audio_path: Path,
        *,
        num_speakers: int | None = None,
        min_speakers: int | None = None,
        max_speakers: int | None = None,
        device: str = "cpu",
        on_progress: Callable[[float], None] | None = None,
    ) -> list[SpeakerTurn]: ...


def _best_speaker_for_interval(
    start: float,
    end: float,
    sorted_turns: list[SpeakerTurn],
) -> str:
    """Return raw speaker label with maximum overlap, or nearest turn when disjoint."""
    best_overlap = -1.0
    best_speaker = sorted_turns[0].speaker
    for turn in sorted_turns:
        overlap = min(end, turn.end) - max(start, turn.start)
        if overlap > best_overlap:
            best_overlap = overlap
            best_speaker = turn.speaker
    if best_overlap > 0.0:
        return best_speaker

    best_dist = float("inf")
    nearest_speaker = sorted_turns[0].speaker
    for turn in sorted_turns:
        dist = max(0.0, turn.start - end, start - turn.end)
        if dist < best_dist:
            best_dist = dist
            nearest_speaker = turn.speaker
    return nearest_speaker


_SENTENCE_END_PUNCT = (".", "!", "?", "…")


def _smooth_raw_word_labels(
    items: list[tuple[str, WordTiming]],
) -> list[tuple[str, WordTiming]]:
    """Reduce Whisper/diarization edge jitter: absorb micro-islands and align sentence endings."""
    if len(items) < 3:
        return list(items)

    labels = [spk for spk, _ in items]
    words = [wt for _, wt in items]

    # Pass 1: absorb 1-2 word mid-sentence micro-islands surrounded by the same speaker
    runs: list[tuple[str, int, int]] = []
    r_start = 0
    for i in range(1, len(labels)):
        if labels[i] != labels[r_start]:
            runs.append((labels[r_start], r_start, i))
            r_start = i
    runs.append((labels[r_start], r_start, len(labels)))

    for idx in range(1, len(runs) - 1):
        prev_spk, _ps, prev_end = runs[idx - 1]
        cur_spk, cur_start, cur_end = runs[idx]
        next_spk, next_start, _ne = runs[idx + 1]
        if prev_spk != next_spk or cur_spk == prev_spk:
            continue
        if (cur_end - cur_start) > 2:
            continue
        cur_dur = words[cur_end - 1].end - words[cur_start].start
        gap_before = words[cur_start].start - words[prev_end - 1].end
        gap_after = words[next_start].start - words[cur_end - 1].end
        prev_text = words[prev_end - 1].word.strip()
        cur_text = words[cur_end - 1].word.strip()
        if (
            cur_dur < 0.45
            and gap_before < 0.35
            and gap_after < 0.35
            and not prev_text.endswith(_SENTENCE_END_PUNCT)
            and not cur_text.endswith(_SENTENCE_END_PUNCT)
        ):
            for k in range(cur_start, cur_end):
                labels[k] = prev_spk

    # Pass 2: align terminal sentence punctuation bleed (A -> B on a single closing word)
    for i in range(1, len(labels) - 1):
        if labels[i] != labels[i - 1] and labels[i + 1] == labels[i]:
            cur_text = words[i].word.strip()
            prev_text = words[i - 1].word.strip()
            gap_prev = words[i].start - words[i - 1].end
            if (
                cur_text.endswith(_SENTENCE_END_PUNCT)
                and not prev_text.endswith(_SENTENCE_END_PUNCT)
                and gap_prev < 0.25
            ):
                labels[i] = labels[i - 1]

    return [(labels[i], words[i]) for i in range(len(items))]


def assign_speakers_to_segments(
    segments: list[Segment],
    turns: list[SpeakerTurn],
) -> tuple[list[Segment], list[dict[str, Any]]]:
    """Assign word/segment speakers by turn overlap, smooth edge jitter, and re-segment (§3.2-3)."""
    if not segments or not turns:
        return list(segments), []

    sorted_turns = sorted(turns, key=lambda t: (t.start, t.end))
    raw_words_by_seg: dict[int, list[tuple[str, WordTiming]]] = {}
    flat_words: list[tuple[int, str, WordTiming]] = []

    for seg_idx, seg in enumerate(segments):
        if not seg.words:
            continue
        for word in seg.words:
            raw = _best_speaker_for_interval(word.start, word.end, sorted_turns)
            flat_words.append((seg_idx, raw, word))

    if flat_words:
        smoothed = _smooth_raw_word_labels([(raw, wt) for _, raw, wt in flat_words])
        for idx, (smoothed_spk, wt) in enumerate(smoothed):
            seg_idx = flat_words[idx][0]
            raw_words_by_seg.setdefault(seg_idx, []).append((smoothed_spk, wt))

    speaker_map: dict[str, str] = {}

    def _normalize(raw_label: str) -> str:
        if raw_label not in speaker_map:
            speaker_map[raw_label] = f"SPEAKER_{len(speaker_map):02d}"
        return speaker_map[raw_label]

    resegmented: list[Segment] = []
    speech_totals: dict[str, float] = {}

    for seg_idx, seg in enumerate(segments):
        if not seg.words:
            raw = _best_speaker_for_interval(seg.start, seg.end, sorted_turns)
            norm = _normalize(raw)
            speech_totals[norm] = speech_totals.get(norm, 0.0) + max(0.0, seg.end - seg.start)
            resegmented.append(
                Segment(
                    id=len(resegmented),
                    source_segment_id=seg.source_segment_id,
                    start=seg.start,
                    end=seg.end,
                    text=seg.text,
                    speaker=norm,
                    translated_text=seg.translated_text,
                    avg_logprob=seg.avg_logprob,
                    no_speech_prob=seg.no_speech_prob,
                    flags=list(seg.flags),
                    words=[],
                )
            )
            continue

        labeled_words: list[tuple[str, WordTiming]] = []
        for raw, word in raw_words_by_seg.get(seg_idx, []):
            norm = _normalize(raw)
            labeled_words.append(
                (
                    norm,
                    WordTiming(
                        start=word.start,
                        end=word.end,
                        word=word.word,
                        probability=word.probability,
                        speaker=norm,
                    ),
                )
            )

        run_speaker = labeled_words[0][0]
        run_words: list[WordTiming] = []

        def _flush_run(spk: str, words_run: list[WordTiming]) -> None:
            if not words_run:
                return
            run_text = " ".join(w.word.strip() for w in words_run if w.word.strip())
            if not run_text:
                run_text = seg.text.strip()
            run_start = words_run[0].start
            run_end = words_run[-1].end
            speech_totals[spk] = speech_totals.get(spk, 0.0) + max(0.0, run_end - run_start)
            resegmented.append(
                Segment(
                    id=len(resegmented),
                    source_segment_id=seg.source_segment_id,
                    start=run_start,
                    end=run_end,
                    text=run_text,
                    speaker=spk,
                    translated_text=None,
                    avg_logprob=seg.avg_logprob,
                    no_speech_prob=seg.no_speech_prob,
                    flags=list(seg.flags),
                    words=list(words_run),
                )
            )

        for spk, wt in labeled_words:
            if spk != run_speaker:
                _flush_run(run_speaker, run_words)
                run_speaker = spk
                run_words = [wt]
            else:
                run_words.append(wt)
        _flush_run(run_speaker, run_words)

    speakers = [
        {"id": spk_id, "total_speech_seconds": round(speech_totals[spk_id], 3)}
        for spk_id in sorted(speech_totals.keys())
    ]
    return resegmented, speakers


def _wav_duration_seconds(audio_path: Path, default: float = 10.0) -> float:
    try:
        with contextlib.closing(wave.open(str(audio_path), "rb")) as wf:
            frames = wf.getnframes()
            rate = wf.getframerate()
            if rate > 0 and frames > 0:
                return frames / float(rate)
    except Exception:  # noqa: BLE001
        pass
    return default


class FakeDiarizationEngine:
    """Deterministic zero-ML diarization engine for fast unit, contract & integration tests."""

    def __init__(self, fail_mode: str | None = None) -> None:
        self.fail_mode = fail_mode

    def diarize(
        self,
        audio_path: Path,
        *,
        num_speakers: int | None = None,
        min_speakers: int | None = None,
        max_speakers: int | None = None,
        device: str = "cpu",
        on_progress: Callable[[float], None] | None = None,
    ) -> list[SpeakerTurn]:
        if self.fail_mode == "error":
            raise RuntimeError("Simulated diarization backend failure.")
        if self.fail_mode == "oom_once" and device == "cuda":
            raise RuntimeError("CUDA out of memory while running diarization.")

        if on_progress is not None:
            hook = progress_hook(on_progress)
            for step in ("segmentation", "embeddings"):
                for done in range(5):
                    hook(step, total=4, completed=done)

        duration = max(1.0, _wav_duration_seconds(audio_path))
        if num_speakers is not None:
            k = max(1, min(20, num_speakers))
        else:
            k = 2
            if min_speakers is not None:
                k = max(k, min_speakers)
            if max_speakers is not None:
                k = min(k, max_speakers)
            k = max(1, k)

        turns: list[SpeakerTurn] = []
        slice_sec = duration / float(k)
        for idx in range(k):
            t_start = round(idx * slice_sec, 3)
            t_end = round(duration if idx == k - 1 else (idx + 1) * slice_sec, 3)
            if t_end > t_start:
                turns.append(SpeakerTurn(start=t_start, end=t_end, speaker=f"RAW_SPK_{idx}"))
        return turns


def _ensure_torchaudio_compat() -> None:
    """Restore torchaudio 2.x audio IO shims removed in torchaudio >=2.9 for pyannote/speechbrain."""
    import dataclasses  # noqa: PLC0415
    import soundfile as sf  # noqa: PLC0415
    import torch  # noqa: PLC0415
    import torchaudio  # noqa: PLC0415

    if not hasattr(torchaudio, "AudioMetaData"):
        @dataclasses.dataclass
        class _AudioMetaData:
            sample_rate: int
            num_frames: int
            num_channels: int
            bits_per_sample: int = 16
            encoding: str = "PCM_S"

        torchaudio.AudioMetaData = _AudioMetaData  # type: ignore[attr-defined]

    if not hasattr(torchaudio, "list_audio_backends"):
        torchaudio.list_audio_backends = lambda: ["soundfile"]  # type: ignore[attr-defined]
    if not hasattr(torchaudio, "get_audio_backend"):
        torchaudio.get_audio_backend = lambda: "soundfile"  # type: ignore[attr-defined]
    if not hasattr(torchaudio, "set_audio_backend"):
        torchaudio.set_audio_backend = lambda _b: None  # type: ignore[attr-defined]

    if not hasattr(torchaudio, "info"):
        def _sf_info(uri: Any, backend: str | None = None) -> Any:
            target = uri if hasattr(uri, "read") else str(uri)
            info = sf.info(target)
            return torchaudio.AudioMetaData(  # type: ignore[attr-defined]
                sample_rate=int(info.samplerate),
                num_frames=int(info.frames),
                num_channels=int(info.channels),
            )

        torchaudio.info = _sf_info  # type: ignore[attr-defined]


def _extract_turns_from_output(diarization: Any) -> list[SpeakerTurn]:
    """Extract contiguous turns from pyannote 3.x Annotation or 4.x DiarizeOutput."""
    annotation = getattr(diarization, "exclusive_speaker_diarization", None)
    if annotation is None:
        annotation = getattr(diarization, "speaker_diarization", None)
    if annotation is None:
        annotation = diarization

    turns: list[SpeakerTurn] = []
    if hasattr(annotation, "itertracks"):
        for turn, _, speaker in annotation.itertracks(yield_label=True):
            if float(turn.end) > float(turn.start):
                turns.append(
                    SpeakerTurn(
                        start=float(turn.start),
                        end=float(turn.end),
                        speaker=str(speaker),
                    )
                )
        return turns

    for item in annotation:
        turn, speaker = item[0], item[-1]
        if float(turn.end) > float(turn.start):
            turns.append(
                SpeakerTurn(
                    start=float(turn.start),
                    end=float(turn.end),
                    speaker=str(speaker),
                )
            )
    return turns


class PyannoteDiarizationEngine:
    """Offline-capable pyannote.audio diarization engine supporting 3.1 and community-1."""

    MODEL_MAP: dict[str, tuple[str, str]] = {
        "pyannote-3.1": (
            "pyannote-speaker-diarization-3.1",
            "pyannote/speaker-diarization-3.1",
        ),
        "pyannote-community-1": (
            "pyannote-speaker-diarization-community-1",
            "pyannote/speaker-diarization-community-1",
        ),
    }

    MODEL_ID = "pyannote-speaker-diarization-3.1"
    REPO_ID = "pyannote/speaker-diarization-3.1"

    def __init__(
        self,
        models_dir: Path,
        offline: bool = True,
        hf_token: str | None = None,
        model_alias: str = "pyannote-3.1",
    ) -> None:
        resolved = self.MODEL_MAP.get(model_alias)
        if resolved is None:
            for alias, pair in self.MODEL_MAP.items():
                if model_alias in pair:
                    model_alias = alias
                    resolved = pair
                    break
        if resolved is None:
            raise ValueError(f"Unsupported pyannote diarization model '{model_alias}'.")

        self.models_dir = models_dir
        self.offline = offline
        self.hf_token = hf_token
        self.model_alias = model_alias
        self.model_id, self.repo_id = resolved

    def _resolve_model_source(self) -> str:
        local_dir = self.models_dir / "diarization" / self.model_id
        if self.model_alias == "pyannote-3.1":
            config_file = local_dir / "config.yaml"
            if config_file.exists():
                return str(config_file)
        if local_dir.exists() and any(local_dir.iterdir()):
            return str(local_dir)
        return self.repo_id

    def diarize(
        self,
        audio_path: Path,
        *,
        num_speakers: int | None = None,
        min_speakers: int | None = None,
        max_speakers: int | None = None,
        device: str = "cpu",
        on_progress: Callable[[float], None] | None = None,
    ) -> list[SpeakerTurn]:
        if self.offline:
            os.environ.setdefault("PYANNOTE_METRICS_ENABLED", "0")

        import soundfile as sf  # noqa: PLC0415
        import torch  # noqa: PLC0415

        _ensure_torchaudio_compat()
        from pyannote.audio import Pipeline  # noqa: PLC0415

        safe_cls: list[Any] = [torch.torch_version.TorchVersion]
        try:
            from pyannote.audio.core.task import Problem, Resolution, Specifications  # noqa: PLC0415

            safe_cls.extend([Problem, Specifications, Resolution])
        except ImportError:
            pass

        source = self._resolve_model_source()
        load_kwargs: dict[str, Any] = {}
        sig = inspect.signature(Pipeline.from_pretrained)
        is_local_path = Path(source).exists()
        if not is_local_path:
            if "token" in sig.parameters:
                load_kwargs["token"] = self.hf_token
            elif "use_auth_token" in sig.parameters:
                load_kwargs["use_auth_token"] = self.hf_token
            if "local_files_only" in sig.parameters and self.offline:
                load_kwargs["local_files_only"] = True

        safe_ctx = (
            torch.serialization.safe_globals(safe_cls)
            if hasattr(torch.serialization, "safe_globals")
            else contextlib.nullcontext()
        )
        source_arg: Any = source
        if is_local_path and Path(source).is_file():
            import yaml  # noqa: PLC0415

            cfg = yaml.safe_load(Path(source).read_text(encoding="utf-8"))
            p_params = cfg.get("pipeline", {}).get("params", {}) if isinstance(cfg, dict) else {}
            if (
                isinstance(p_params, dict)
                and p_params.get("clustering") != "VBxClustering"
                and "plda" not in p_params
            ):
                from pyannote.audio.core.plda import PLDA  # noqa: PLC0415

                # pyannote.audio 4.x eagerly fetches HF community-1 PLDA when plda is omitted,
                # even though AgglomerativeClustering (3.1) never uses self._plda.
                p_params["plda"] = PLDA.__new__(PLDA)
            source_arg = cfg

        with safe_ctx:
            pipeline = Pipeline.from_pretrained(source_arg, **load_kwargs)
        if pipeline is None:
            raise RuntimeError(f"Failed to load pyannote pipeline from '{source}'.")

        try:
            pipeline.to(torch.device(device))
            infer_kwargs: dict[str, Any] = {}
            if num_speakers is not None:
                infer_kwargs["num_speakers"] = num_speakers
            else:
                if min_speakers is not None:
                    infer_kwargs["min_speakers"] = min_speakers
                if max_speakers is not None:
                    infer_kwargs["max_speakers"] = max_speakers
            if on_progress is not None:
                infer_kwargs["hook"] = progress_hook(on_progress)

            data, sample_rate = sf.read(str(audio_path), dtype="float32", always_2d=True)
            waveform = torch.from_numpy(data.T.copy())
            diarization = pipeline(
                {"waveform": waveform, "sample_rate": int(sample_rate)}, **infer_kwargs
            )
            return _extract_turns_from_output(diarization)
        finally:
            del pipeline
            if device == "cuda" and torch.cuda.is_available():
                torch.cuda.empty_cache()
