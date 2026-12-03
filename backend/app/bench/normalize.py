from __future__ import annotations

import re
import unicodedata

# Preserve letters, numbers, whitespace, and intra-word apostrophes.
_NON_KEEP_RE = re.compile(r"[^\w\s']", flags=re.UNICODE)
_UNDERSCORE_RE = re.compile(r"_+")
_EDGE_APOS_RE = re.compile(r"(?<!\w)'|'(?!\w)")
_MULTI_SPACE_RE = re.compile(r"\s+")


def normalize_text(text: str) -> str:
    """Normalize transcript text for fair WER/CER scoring (§8 Nivel 2)."""
    normalized = unicodedata.normalize("NFKC", text).lower()
    normalized = _NON_KEEP_RE.sub(" ", normalized)
    normalized = _UNDERSCORE_RE.sub(" ", normalized)
    normalized = _EDGE_APOS_RE.sub(" ", normalized)
    return _MULTI_SPACE_RE.sub(" ", normalized).strip()
