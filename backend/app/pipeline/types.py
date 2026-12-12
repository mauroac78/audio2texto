from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass
class MediaInfo:
    media_type: str  # "audio" | "video"
    duration_seconds: float
    audio_tracks: int
    format_name: str
    warnings: list[dict[str, str]] = field(default_factory=list)


@dataclass
class WordTiming:
    start: float
    end: float
    word: str
    probability: float = 1.0
    speaker: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class Segment:
    id: int
    source_segment_id: int
    start: float
    end: float
    text: str
    speaker: str | None = None
    translated_text: str | None = None
    avg_logprob: float | None = None
    no_speech_prob: float | None = None
    flags: list[str] = field(default_factory=list)
    words: list[WordTiming] = field(default_factory=list)
    # Manual corrections (F42). `original` holds what the pipeline produced, set on the
    # first edit and never overwritten, so "back to the original" is always possible.
    original: dict[str, Any] | None = None
    edited_at: str | None = None
    discarded: bool = False
    # Part of a fragment split by hand ("Lo dice…"): the id of the fragment it came from.
    # Every part carries that fragment's `original`, so reverting any part rejoins them.
    split_of: int | None = None

    def to_dict(self, include_words: bool = True) -> dict[str, Any]:
        data: dict[str, Any] = {
            "id": self.id,
            "source_segment_id": self.source_segment_id,
            "start": round(self.start, 3),
            "end": round(self.end, 3),
            "speaker": self.speaker,
            "text": self.text,
            "translated_text": self.translated_text,
            "avg_logprob": self.avg_logprob,
            "no_speech_prob": self.no_speech_prob,
            "flags": list(self.flags),
        }
        if include_words:
            data["words"] = [w.to_dict() for w in self.words]
        if self.original is not None:
            original = {k: v for k, v in self.original.items() if include_words or k != "words"}
            data["original"] = original
        if self.edited_at is not None:
            data["edited_at"] = self.edited_at
        if self.discarded:
            data["discarded"] = True
        if self.split_of is not None:
            data["split_of"] = self.split_of
        return data


@dataclass
class TranscriptionOutput:
    detected_language: str
    language_probability: float
    segments: list[Segment]
    warnings: list[dict[str, str]] = field(default_factory=list)
    engine_info: dict[str, Any] = field(default_factory=dict)
    model_load_seconds: float = 0.0


@dataclass
class JobResultPayload:
    job_id: str
    detected_language: str
    language_probability: float
    duration_seconds: float
    full_text: str
    segments: list[Segment]
    schema_version: int = 1
    translated_to: str | None = None
    translation_backend: str | None = None
    translated_full_text: str | None = None
    speakers: list[dict[str, Any]] = field(default_factory=list)
    speaker_names: dict[str, str] = field(default_factory=dict)
    warnings: list[dict[str, str]] = field(default_factory=list)
    reused_from: dict[str, str | None] = field(default_factory=dict)
    options: dict[str, Any] | None = None
    engine: dict[str, Any] | None = None
    metrics: dict[str, Any] | None = None
    # Bumped on every manual change (speaker names, segment edits) for optimistic concurrency.
    revision: int = 0
    # Voices joined by hand: {"from", "into", "name", "entry", "segment_ids", "at"}, oldest first
    speaker_merges: list[dict[str, Any]] = field(default_factory=list)

    def resolve_speaker_name(self, speaker_id: str | None) -> str | None:
        if not speaker_id:
            return None
        return self.speaker_names.get(speaker_id) or speaker_id

    def to_dict(self, include_words: bool = True) -> dict[str, Any]:
        speakers_out: list[dict[str, Any]] = []
        for spk in self.speakers:
            entry = dict(spk)
            sid = entry.get("id")
            if sid and self.speaker_names.get(str(sid)):
                entry["name"] = self.speaker_names[str(sid)]
            else:
                entry.pop("name", None)
            speakers_out.append(entry)

        payload: dict[str, Any] = {
            "schema_version": self.schema_version,
            "revision": self.revision,
            "job_id": self.job_id,
            "detected_language": self.detected_language,
            "language_probability": round(self.language_probability, 4),
            "duration_seconds": round(self.duration_seconds, 3),
            "translated_to": self.translated_to,
            "translation_backend": self.translation_backend,
            "full_text": self.full_text,
            "translated_full_text": self.translated_full_text,
            "speakers": speakers_out,
            "speaker_names": dict(self.speaker_names),
            "warnings": list(self.warnings),
            "segments": [s.to_dict(include_words=include_words) for s in self.segments],
        }
        if self.options is not None:
            payload["options"] = {
                k: v for k, v in self.options.items() if not str(k).startswith("_")
            }
        if self.engine is not None:
            payload["engine"] = dict(self.engine)
        if self.metrics is not None:
            payload["metrics"] = dict(self.metrics)
        if self.reused_from:
            payload["reused_from"] = dict(self.reused_from)
        if self.speaker_merges:
            payload["speaker_merges"] = [dict(m) for m in self.speaker_merges]
        return payload

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> JobResultPayload:
        segments: list[Segment] = []
        for s in data.get("segments", []):
            words = [
                WordTiming(
                    start=float(w["start"]),
                    end=float(w["end"]),
                    word=str(w["word"]),
                    probability=float(w.get("probability", 1.0)),
                    speaker=w.get("speaker"),
                )
                for w in s.get("words", [])
            ]
            segments.append(
                Segment(
                    id=int(s["id"]),
                    source_segment_id=int(s.get("source_segment_id", s["id"])),
                    start=float(s["start"]),
                    end=float(s["end"]),
                    text=str(s["text"]),
                    speaker=s.get("speaker"),
                    translated_text=s.get("translated_text"),
                    avg_logprob=s.get("avg_logprob"),
                    no_speech_prob=s.get("no_speech_prob"),
                    flags=list(s.get("flags", [])),
                    words=words,
                    original=dict(s["original"]) if isinstance(s.get("original"), dict) else None,
                    edited_at=s.get("edited_at"),
                    split_of=int(s["split_of"]) if s.get("split_of") is not None else None,
                    discarded=bool(s.get("discarded", False)),
                )
            )
        raw_names = data.get("speaker_names") or {}
        speaker_names = {
            str(k): str(v).strip()
            for k, v in raw_names.items()
            if str(k).strip() and str(v).strip()
        }
        return cls(
            schema_version=int(data.get("schema_version", 1)),
            job_id=str(data["job_id"]),
            detected_language=str(data["detected_language"]),
            language_probability=float(data["language_probability"]),
            duration_seconds=float(data["duration_seconds"]),
            translated_to=data.get("translated_to"),
            translation_backend=data.get("translation_backend"),
            full_text=str(data["full_text"]),
            translated_full_text=data.get("translated_full_text"),
            speakers=[dict(s) for s in data.get("speakers", [])],
            speaker_names=speaker_names,
            warnings=list(data.get("warnings", [])),
            segments=segments,
            reused_from=dict(data.get("reused_from", {})),
            options=data.get("options"),
            engine=data.get("engine"),
            metrics=data.get("metrics"),
            revision=int(data.get("revision", 0) or 0),
            speaker_merges=[dict(m) for m in data.get("speaker_merges") or [] if isinstance(m, dict)],
        )
