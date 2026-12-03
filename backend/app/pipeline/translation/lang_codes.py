from __future__ import annotations

ISO_TO_FLORES200: dict[str, str] = {
    "ar": "arb_Arab",
    "cs": "ces_Latn",
    "de": "deu_Latn",
    "el": "ell_Grek",
    "en": "eng_Latn",
    "es": "spa_Latn",
    "fr": "fra_Latn",
    "hi": "hin_Deva",
    "it": "ita_Latn",
    "ja": "jpn_Jpan",
    "ko": "kor_Hang",
    "nl": "nld_Latn",
    "pl": "pol_Latn",
    "pt": "por_Latn",
    "ro": "ron_Latn",
    "ru": "rus_Cyrl",
    "sv": "swe_Latn",
    "tr": "tur_Latn",
    "uk": "ukr_Cyrl",
    "zh": "zho_Hans",
}

ISO_TO_LANGUAGE_NAME: dict[str, str] = {
    "ar": "Arabic",
    "cs": "Czech",
    "de": "German",
    "el": "Greek",
    "en": "English",
    "es": "Spanish",
    "fr": "French",
    "hi": "Hindi",
    "it": "Italian",
    "ja": "Japanese",
    "ko": "Korean",
    "nl": "Dutch",
    "pl": "Polish",
    "pt": "Portuguese",
    "ro": "Romanian",
    "ru": "Russian",
    "sv": "Swedish",
    "tr": "Turkish",
    "uk": "Ukrainian",
    "zh": "Chinese",
}

CORE_MULTILINGUAL_CODES: tuple[str, ...] = ("es", "en", "pt", "fr", "de", "it", "ja", "zh")
FAKE_SUPPORTED_CODES: tuple[str, ...] = ("es", "en", "pt", "fr")


def normalize_iso(code: str) -> str:
    """Normalize BCP-47/ISO language tag to lowercase two-letter ISO-639-1 code."""
    cleaned = code.strip().lower().replace("_", "-")
    if not cleaned:
        raise ValueError("Empty language code.")
    primary = cleaned.split("-")[0]
    return primary


def to_flores200(iso: str) -> str:
    norm = normalize_iso(iso)
    if norm not in ISO_TO_FLORES200:
        raise ValueError(f"Unsupported NLLB/FLORES-200 language code: '{iso}'")
    return ISO_TO_FLORES200[norm]


def to_madlad_tag(iso: str) -> str:
    norm = normalize_iso(iso)
    if norm not in ISO_TO_LANGUAGE_NAME:
        raise ValueError(f"Unsupported MADLAD language code: '{iso}'")
    return f"<2{norm}>"


def to_m2m100_code(iso: str) -> str:
    norm = normalize_iso(iso)
    if norm not in ISO_TO_LANGUAGE_NAME:
        raise ValueError(f"Unsupported M2M-100 language code: '{iso}'")
    return norm


def to_language_name(iso: str) -> str:
    norm = normalize_iso(iso)
    if norm not in ISO_TO_LANGUAGE_NAME:
        raise ValueError(f"Unsupported TranslateGemma language code: '{iso}'")
    return ISO_TO_LANGUAGE_NAME[norm]


def supported_iso_codes(backend: str) -> list[str]:
    norm_backend = backend.strip().lower()
    if norm_backend == "fake":
        return list(FAKE_SUPPORTED_CODES)
    if norm_backend in {"madlad", "m2m100", "translategemma", "nllb"}:
        return sorted(ISO_TO_FLORES200.keys())
    return sorted(ISO_TO_LANGUAGE_NAME.keys())
