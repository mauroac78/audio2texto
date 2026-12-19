from __future__ import annotations

import json
import logging

import httpx
import pytest

from app.core.config import Settings
from app.core.errors import AppError
from app.pipeline.types import JobResultPayload, Segment
from app.services.summary import (
    generate_summary,
    one_summary_at_a_time,
    parse_summary,
    read_summary,
    source_hash,
    summary_provider,
    timed_transcript,
    transcript_for_summary,
)

KEY = "sk-clave-de-prueba"
GOOD = {
    "resumen": "Se habló del presupuesto.",
    "puntos": [{"punto": "Primero", "minuto": "0:00"}, "  ", 7, "Segundo", {"punto": "Tercero", "minuto": "9:59"}],
    "respuesta": "**Tareas**\n* [1:02:05] Ana manda el informe [9:59]\n\n\n\n- Nada más",
    "descripcion": "Reunión de presupuesto.",
}


def _settings(**kw) -> Settings:
    return Settings(_env_file=None, **{"deepseek_api_key": KEY, **kw})


def _answer(content: str, status: int = 200) -> httpx.Response:
    return httpx.Response(
        status,
        json={"choices": [{"message": {"content": content}}], "usage": {"prompt_tokens": 100, "completion_tokens": 20}},
    )


def _result(segments: list[Segment], names: dict[str, str] | None = None) -> JobResultPayload:
    return JobResultPayload(
        job_id="j", detected_language="es", language_probability=1.0, duration_seconds=10,
        full_text="", segments=segments, speaker_names=names or {},
    )


def _seg(i: int, text: str, speaker: str | None = None, **kw) -> Segment:
    return Segment(id=i, source_segment_id=i, start=i, end=i + 1, text=text, speaker=speaker, **kw)


HOLA = _result([_seg(0, "Hola", "SPEAKER_00")], {"SPEAKER_00": "Ana"})


def test_the_transcript_uses_the_names_on_screen_and_joins_each_turn() -> None:
    text = transcript_for_summary(
        _result(
            [
                _seg(0, "Hola a todos.", "SPEAKER_00"),
                _seg(1, "Empecemos.", "SPEAKER_00"),
                _seg(2, "Dale.", "SPEAKER_01"),
                _seg(3, "Suscribite al canal.", "SPEAKER_01", flags=["possible_hallucination"]),
                _seg(4, "Esto se descartó.", "SPEAKER_01", discarded=True),
            ],
            {"SPEAKER_00": "Ana"},
        )
    )
    assert text == "Ana: Hola a todos. Empecemos.\nVoz 2: Dale.\nVoz 2: [dudoso] Suscribite al canal."


def test_changing_a_name_or_a_word_changes_the_hash() -> None:
    base = [_seg(0, "Hola", "SPEAKER_00")]
    before = source_hash(transcript_for_summary(_result(base)))
    assert before == source_hash(transcript_for_summary(_result(base)))
    assert before != source_hash(transcript_for_summary(_result(base, {"SPEAKER_00": "Ana"})))
    assert before != source_hash(transcript_for_summary(_result([_seg(0, "Chau", "SPEAKER_00")])))


def test_parse_keeps_only_what_is_usable() -> None:
    # A mark the transcript does not have (9:59) is dropped, not guessed
    assert parse_summary(json.dumps(GOOD), {"0:00": 0.4, "1:02:05": 3725.8}) == {
        "brief": "Reunión de presupuesto.",
        "overview": "Se habló del presupuesto.",
        "points": [{"text": "Primero", "start": 0.4}, {"text": "Segundo", "start": None}, {"text": "Tercero", "start": None}],
        "answer": "Tareas\n- [1:02:05] Ana manda el informe\n\n- Nada más",
    }
    for bad in ("", "   ", "no es json", "[]", '{"resumen": ""}', '{"resumen": "Cortado', '{"puntos": ["a"]}'):
        assert parse_summary(bad, {}) is None
    assert parse_summary('{"resumen": "Algo", "puntos": null, "respuesta": ["Uno", 7, "Dos"]}', {}) == {
        "brief": "Algo", "overview": "Algo", "points": [], "answer": "- Uno\n- Dos",
    }


def test_a_long_brief_is_cut_between_words() -> None:
    parsed = parse_summary(json.dumps({"resumen": "palabra " * 100}), {})
    assert parsed is not None
    assert len(parsed["brief"]) <= 300 and parsed["brief"].endswith("palabra…")


def test_the_text_sent_has_time_marks_also_inside_a_long_turn() -> None:
    segs = [_seg(i, f"frase {i}", "SPEAKER_00") for i in (0, 10, 29, 31, 3700)] + [_seg(3705, "chau", "SPEAKER_01")]
    text, marks = timed_transcript(_result(segs))
    assert text.split("\n") == [
        "[0:00] Voz 1: frase 0 frase 10 frase 29",
        "[0:31] Voz 1: frase 31",
        "[1:01:40] Voz 1: frase 3700",
        "[1:01:45] Voz 2: chau",
    ]
    assert marks["1:01:45"] == 3705


def test_a_summary_from_0_8_0_is_still_good(tmp_path) -> None:
    path = tmp_path / "summary.json"
    old = {"schema_version": 1, "overview": "Algo.", "points": ["Uno"], "actions": [{"text": "T", "owner": None, "due": None}]}
    path.write_text(json.dumps(old), encoding="utf-8")
    saved = read_summary(path)
    assert saved is not None
    assert saved["brief"] == "Algo." and saved["points"] == [{"text": "Uno", "start": None}]
    path.write_text('{"schema_version": 99}', encoding="utf-8")
    assert read_summary(path) is None


def test_the_request_sends_the_text_and_asks_not_to_reason() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _answer(json.dumps(GOOD))

    out = generate_summary(_settings(), HOLA, transport=httpx.MockTransport(handler))
    assert str(seen[0].url) == "https://api.deepseek.com/chat/completions"
    assert seen[0].headers["Authorization"] == f"Bearer {KEY}"
    body = json.loads(seen[0].content)
    assert body["model"] == "deepseek-flash"
    assert body["thinking"] == {"type": "disabled"}
    assert body["response_format"] == {"type": "json_object"}
    assert "[0:00] Ana: Hola" in body["messages"][1]["content"]
    assert out["provider"] == "DeepSeek"
    assert out["usage"] == {"input_tokens": 100, "output_tokens": 20}
    assert out["source_hash"] == source_hash("Ana: Hola")  # without the marks, as in 0.8.0
    assert KEY not in json.dumps(out)


def test_what_the_person_asks_goes_before_the_transcript_and_comes_back_answered() -> None:
    bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return _answer(json.dumps({**GOOD, "respuesta": "" if len(bodies) == 1 else "- [0:00] Saludó"}))

    # An answer without what was asked is asked once more
    out = generate_summary(_settings(), HOLA, "¿Quién saluda?", httpx.MockTransport(handler))
    assert bodies[0]["messages"][1]["content"].startswith("Pedido adicional: ¿Quién saluda?\n\nTranscripción:")
    assert len(bodies) == 2
    assert (out["request"], out["answer"], out["overview"]) == ("¿Quién saluda?", "- [0:00] Saludó", GOOD["resumen"])

    # Nothing asked: nothing extra is kept, whatever comes back
    out = generate_summary(_settings(), HOLA, "", httpx.MockTransport(handler))
    assert "Pedido adicional: ninguno" in bodies[2]["messages"][1]["content"]
    assert (out["request"], out["answer"], len(bodies)) == ("", None, 3)


def test_an_answer_that_does_not_fit_is_not_paid_twice() -> None:
    calls: list[int] = []

    def handler(_r: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(200, json={"choices": [{"finish_reason": "length", "message": {"content": '{"resumen": "Se'}}]})

    with pytest.raises(AppError) as exc:
        generate_summary(_settings(), HOLA, "Traducí todo", httpx.MockTransport(handler))
    assert (exc.value.code, len(calls)) == ("SUMMARY_TOO_LONG", 1)


def test_another_service_does_not_get_the_deepseek_option() -> None:
    bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return _answer(json.dumps(GOOD))

    settings = _settings(summary_base_url="https://modelos.ejemplo.org/v1/")
    generate_summary(settings, HOLA, transport=httpx.MockTransport(handler))
    assert "thinking" not in bodies[0]
    assert summary_provider(settings) == "modelos.ejemplo.org"
    assert summary_provider(_settings(deepseek_api_key="  ")) is None


def test_a_blank_answer_is_asked_once_more() -> None:
    answers = iter([_answer("    "), _answer(json.dumps(GOOD))])
    out = generate_summary(_settings(), HOLA, transport=httpx.MockTransport(lambda _r: next(answers)))
    assert out["overview"] == "Se habló del presupuesto."
    assert out["usage"]["input_tokens"] == 200

    with pytest.raises(AppError) as exc:
        generate_summary(_settings(), HOLA, transport=httpx.MockTransport(lambda _r: _answer(" ")))
    assert exc.value.code == "SUMMARY_FAILED"


@pytest.mark.parametrize(
    ("status", "code", "ours"),
    [
        (401, "SUMMARY_KEY_REJECTED", 502),
        (402, "SUMMARY_NO_BALANCE", 502),
        (429, "SUMMARY_PROVIDER_BUSY", 503),
        (503, "SUMMARY_PROVIDER_BUSY", 503),
        (504, "SUMMARY_TIMEOUT", 504),
        (400, "SUMMARY_FAILED", 502),
        (500, "SUMMARY_FAILED", 502),
    ],
)
def test_provider_errors_never_show_the_key(status: int, code: str, ours: int, caplog: pytest.LogCaptureFixture) -> None:
    leaky = httpx.MockTransport(lambda _r: httpx.Response(status, json={"error": {"message": f"bad key {KEY}"}}))
    with caplog.at_level(logging.DEBUG), pytest.raises(AppError) as exc:
        generate_summary(_settings(), HOLA, transport=leaky)
    assert (exc.value.code, exc.value.status_code) == (code, ours)
    assert KEY not in json.dumps(exc.value.to_payload())
    assert KEY not in caplog.text


def test_network_problems_have_their_own_codes() -> None:
    def slow(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    for handler, code in ((slow, "SUMMARY_TIMEOUT"), (down, "SUMMARY_UNREACHABLE")):
        with pytest.raises(AppError) as exc:
            generate_summary(_settings(), HOLA, transport=httpx.MockTransport(handler))
        assert exc.value.code == code


def test_without_a_key_nothing_is_sent_and_the_key_is_not_printed() -> None:
    with pytest.raises(AppError) as exc:
        generate_summary(_settings(deepseek_api_key=None), HOLA, transport=httpx.MockTransport(lambda _r: pytest.fail("sent")))
    assert exc.value.code == "SUMMARY_NOT_CONFIGURED"
    assert KEY not in repr(_settings())


def test_two_summaries_of_the_same_transcript_do_not_run_together() -> None:
    with one_summary_at_a_time("a"):
        with one_summary_at_a_time("b"):
            pass
        with pytest.raises(AppError) as exc, one_summary_at_a_time("a"):
            pass
        assert exc.value.code == "SUMMARY_IN_PROGRESS"
    with one_summary_at_a_time("a"):
        pass
