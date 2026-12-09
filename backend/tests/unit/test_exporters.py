import json

import pytest

from app.core.errors import AppError
from app.pipeline.exporters import export_result
from app.pipeline.subtitles import build_subtitle_cues
from app.pipeline.types import JobResultPayload, Segment, WordTiming


def _sample_result() -> JobResultPayload:
    words_s0 = [
        WordTiming(0.0, 0.4, "Hello", 0.99, "SPEAKER_00"),
        WordTiming(0.45, 0.9, "everyone,", 0.98, "SPEAKER_00"),
        WordTiming(1.0, 1.4, "welcome", 0.97, "SPEAKER_00"),
        WordTiming(1.45, 1.9, "to", 0.99, "SPEAKER_00"),
        WordTiming(1.95, 2.5, "Audio2text.", 0.99, "SPEAKER_00"),
    ]
    words_s1 = [
        WordTiming(3.0, 3.5, "Thanks", 0.98, "SPEAKER_01"),
        WordTiming(3.55, 4.1, "for", 0.99, "SPEAKER_01"),
        WordTiming(4.15, 4.8, "having", 0.96, "SPEAKER_01"),
        WordTiming(4.85, 5.4, "me!", 0.99, "SPEAKER_01"),
    ]
    return JobResultPayload(
        job_id="job-exp-1",
        detected_language="en",
        language_probability=0.98,
        duration_seconds=5.5,
        translated_to="es",
        translation_backend="argos",
        full_text="Hello everyone, welcome to Audio2text. Thanks for having me!",
        translated_full_text="Hola a todos, bienvenidos a Audio2text. ¡Gracias por invitarme!",
        speakers=[
            {"id": "SPEAKER_00", "total_speech_seconds": 2.5},
            {"id": "SPEAKER_01", "total_speech_seconds": 2.4},
        ],
        segments=[
            Segment(
                id=0,
                source_segment_id=0,
                start=0.0,
                end=2.5,
                speaker="SPEAKER_00",
                text="Hello everyone, welcome to Audio2text.",
                translated_text="Hola a todos, bienvenidos a Audio2text.",
                words=words_s0,
            ),
            Segment(
                id=1,
                source_segment_id=1,
                start=3.0,
                end=5.4,
                speaker="SPEAKER_01",
                text="Thanks for having me!",
                translated_text="¡Gracias por invitarme!",
                words=words_s1,
            ),
        ],
    )


def test_subtitle_cues_respect_line_limits_duration_and_speaker_changes():
    # Long single-speaker word sequence > 84 chars and > 7s must split cleanly
    long_words = [
        WordTiming(i * 0.6, i * 0.6 + 0.5, f"word{i:02d}", 0.95, "SPEAKER_00")
        for i in range(25)
    ]
    res = JobResultPayload(
        job_id="job-long",
        detected_language="en",
        language_probability=0.99,
        duration_seconds=16.0,
        full_text=" ".join(w.word for w in long_words),
        segments=[
            Segment(
                id=0,
                source_segment_id=0,
                start=0.0,
                end=15.0,
                speaker="SPEAKER_00",
                text=" ".join(w.word for w in long_words),
                words=long_words,
            )
        ],
    )
    cues = build_subtitle_cues(res, max_chars_per_line=42, max_lines=2, min_duration=1.0, max_duration=7.0)
    assert len(cues) >= 3
    for cue in cues:
        assert len(cue.lines) <= 2
        assert all(len(line) <= 42 for line in cue.lines)
        assert cue.end - cue.start <= 7.0 + 0.6


def test_export_txt_srt_vtt_json_with_and_without_speakers():
    result = _sample_result()

    txt_plain, mt = export_result(result, "txt", variant="original", include_speakers=False)
    assert mt.startswith("text/plain")
    assert "Hello everyone" in txt_plain
    assert "[SPEAKER_00]" not in txt_plain

    txt_spk, _ = export_result(result, "txt", variant="original", include_speakers=True)
    assert "[SPEAKER_00]" in txt_spk
    assert "[SPEAKER_01]" in txt_spk

    srt, mt_srt = export_result(result, "srt", variant="original", include_speakers=True)
    assert "00:00:00,000 --> 00:00:02,500" in srt
    assert "[SPEAKER_00]" in srt
    assert mt_srt.startswith("application/x-subrip")

    vtt, mt_vtt = export_result(result, "vtt", variant="original", include_speakers=True)
    assert vtt.startswith("WEBVTT")
    assert "00:00:00.000 --> 00:00:02.500" in vtt
    assert "<v SPEAKER_00>" in vtt
    assert mt_vtt.startswith("text/vtt")

    srt_tr, _ = export_result(result, "srt", variant="translated", include_speakers=False)
    assert "Hola a todos" in srt_tr
    assert "¡Gracias por invitarme!" in srt_tr

    raw_json, mt_json = export_result(result, "json", variant="original", include_speakers=True)
    assert mt_json.startswith("application/json")
    parsed = json.loads(raw_json)
    assert parsed["job_id"] == "job-exp-1"


def test_export_translated_raises_409_when_translation_missing():
    result = _sample_result()
    result.translated_to = None
    result.translated_full_text = None
    for seg in result.segments:
        seg.translated_text = None

    with pytest.raises(AppError) as exc_info:
        export_result(result, "srt", variant="translated")
    assert exc_info.value.code == "TRANSLATION_NOT_AVAILABLE"
    assert exc_info.value.status_code == 409


def test_export_uses_custom_speaker_names_and_falls_back_when_cleared():
    result = _sample_result()
    result.speaker_names = {"SPEAKER_00": "Ana"}

    txt_named, _ = export_result(result, "txt", variant="original", include_speakers=True)
    assert "[Ana] Hello everyone, welcome to Audio2text." in txt_named
    assert "[SPEAKER_01] Thanks for having me!" in txt_named

    srt_named, _ = export_result(result, "srt", variant="original", include_speakers=True)
    assert "[Ana] Hello everyone" in srt_named
    assert "[SPEAKER_01] Thanks for having me!" in srt_named

    vtt_named, _ = export_result(result, "vtt", variant="original", include_speakers=True)
    assert "<v Ana>Hello everyone" in vtt_named
    assert "<v SPEAKER_01>Thanks for having me!" in vtt_named

    raw_json, _ = export_result(result, "json", variant="original", include_speakers=True)
    parsed = json.loads(raw_json)
    assert parsed["speaker_names"] == {"SPEAKER_00": "Ana"}
    assert parsed["speakers"][0]["name"] == "Ana"
    assert "name" not in parsed["speakers"][1]

    result.speaker_names.clear()
    txt_reset, _ = export_result(result, "txt", variant="original", include_speakers=True)
    assert "[SPEAKER_00] Hello everyone" in txt_reset
