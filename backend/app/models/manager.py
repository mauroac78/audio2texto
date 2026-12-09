from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from app.core.config import Settings
from app.core.errors import AppError

_CORE_MULTILINGUAL_CODES: tuple[str, ...] = ("es", "en", "pt", "fr", "de", "it", "ja", "zh")
_FAKE_CODES: tuple[str, ...] = ("es", "en", "pt", "fr")


def discover_argos_pairs(search_dirs: list[Path]) -> list[dict[str, Any]]:
    """Scan installed Argos Translate metadata.json files without importing argostranslate."""
    direct: set[tuple[str, str]] = set()
    for base in search_dirs:
        if not base or not base.exists() or not base.is_dir():
            continue
        for meta_file in base.rglob("metadata.json"):
            try:
                data = json.loads(meta_file.read_text(encoding="utf-8"))
                src = str(data.get("from_code", "")).strip().lower()
                tgt = str(data.get("to_code", "")).strip().lower()
                if src and tgt and src != tgt:
                    direct.add((src, tgt))
            except Exception:  # noqa: BLE001
                continue

    pairs: dict[tuple[str, str], dict[str, Any]] = {
        (s, t): {"source": s, "target": t, "pivot": False} for (s, t) in direct
    }

    # Add 1-hop pivot pairs through English ("en") when not already direct
    sources_to_en = [s for (s, t) in direct if t == "en"]
    targets_from_en = [t for (s, t) in direct if s == "en"]
    for s in sources_to_en:
        for t in targets_from_en:
            if s != t and (s, t) not in pairs:
                pairs[(s, t)] = {"source": s, "target": t, "pivot": True}

    return [pairs[k] for k in sorted(pairs.keys())]

REGISTRY_PATH = Path(__file__).resolve().parent / "registry.yaml"
VALID_COMMERCIAL_VALUES = frozenset({"true", "false", "conditional"})
VALID_CATEGORIES = frozenset({"asr", "diarization", "translation", "alignment"})


@dataclass(frozen=True)
class ModelEntry:
    id: str
    alias: str
    category: str
    backend: str
    repo_id: str
    revision: str
    license: str
    commercial_use: str
    attribution: str
    obligations: str


@dataclass(frozen=True)
class ModelRegistry:
    models: dict[str, ModelEntry]

    def by_alias(self, category: str, alias: str) -> ModelEntry | None:
        for entry in self.models.values():
            if entry.category == category and (entry.alias == alias or entry.id == alias):
                return entry
        return None


def load_registry(path: Path = REGISTRY_PATH) -> ModelRegistry:
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    entries: dict[str, ModelEntry] = {}
    for item in raw.get("models", []):
        commercial = str(item.get("commercial_use", "")).lower()
        category = str(item.get("category", ""))
        if commercial not in VALID_COMMERCIAL_VALUES:
            raise ValueError(f"Invalid commercial_use '{commercial}' for model {item.get('id')}")
        if category not in VALID_CATEGORIES:
            raise ValueError(f"Invalid category '{category}' for model {item.get('id')}")
        entry = ModelEntry(
            id=str(item["id"]),
            alias=str(item.get("alias", item["id"])),
            category=category,
            backend=str(item["backend"]),
            repo_id=str(item["repo_id"]),
            revision=str(item["revision"]),
            license=str(item["license"]),
            commercial_use=commercial,
            attribution=str(item.get("attribution", "")),
            obligations=str(item.get("obligations", "")),
        )
        entries[entry.id] = entry
    return ModelRegistry(models=entries)


MIN_WHISPER_WEIGHTS_BYTES = 10 * 1024 * 1024


class ModelManager:
    def __init__(self, settings: Settings, registry: ModelRegistry | None = None) -> None:
        self.settings = settings
        self.registry = registry or load_registry()

    def cache_path_for(self, entry: ModelEntry) -> Path:
        return self.settings.resolved_models_dir / entry.category / entry.id

    def is_cached(self, entry: ModelEntry) -> bool:
        path = self.cache_path_for(entry)
        if not (path.exists() and any(path.iterdir())):
            return False
        if entry.backend == "faster-whisper":
            # A missing or truncated model.bin (interrupted copy, overwritten file) would only
            # fail deep inside the worker; the smallest real Whisper weights are ~75 MB
            weights = path / "model.bin"
            return weights.is_file() and weights.stat().st_size >= MIN_WHISPER_WEIGHTS_BYTES
        return True

    def _assert_commercial_policy(self, entry: ModelEntry) -> None:
        if entry.commercial_use == "false" and not self.settings.allow_noncommercial_models:
            raise AppError(
                code="NONCOMMERCIAL_MODEL_BLOCKED",
                message=(
                    f"Model '{entry.id}' ({entry.license}) is non-commercial and blocked "
                    "while ALLOW_NONCOMMERCIAL_MODELS=false."
                ),
                status_code=400,
                details={"model_id": entry.id, "license": entry.license},
            )

    def ensure_whisper_model_allowed(self, model_size: str | None) -> ModelEntry:
        selected = model_size or self.settings.default_whisper_model
        if selected not in self.settings.allowed_models_list:
            raise AppError(
                code="MODEL_NOT_ALLOWED",
                message=f"Model '{selected}' is not in ALLOWED_MODELS.",
                status_code=400,
                details={"model": selected, "allowed": self.settings.allowed_models_list},
            )
        entry = self.registry.by_alias("asr", selected)
        if entry is None:
            raise AppError(
                code="MODEL_NOT_ALLOWED",
                message=f"Model '{selected}' is not registered.",
                status_code=400,
                details={"model": selected},
            )
        self._assert_commercial_policy(entry)
        return entry

    def get_translator_entry(self) -> ModelEntry | None:
        return self.registry.by_alias("translation", self.settings.translator_backend)

    def validate_startup(self) -> None:
        self.ensure_whisper_model_allowed(self.settings.default_whisper_model)
        translator = self.get_translator_entry()
        if translator is not None:
            self._assert_commercial_policy(translator)

    def get_active_entries(self) -> list[ModelEntry]:
        entries: list[ModelEntry] = []
        for alias in self.settings.allowed_models_list:
            entry = self.registry.by_alias("asr", alias)
            if entry and (
                entry.commercial_use != "false" or self.settings.allow_noncommercial_models
            ):
                entries.append(entry)
        translator = self.get_translator_entry()
        if translator and (
            translator.commercial_use != "false" or self.settings.allow_noncommercial_models
        ):
            entries.append(translator)
        diar = self.registry.by_alias("diarization", "pyannote-3.1")
        if diar and (self.is_cached(diar) or self.settings.hf_token):
            entries.append(diar)
        return entries

    def get_license_summary(self) -> list[dict[str, Any]]:
        return [
            {
                "id": e.id,
                "category": e.category,
                "license": e.license,
                "commercial_use": e.commercial_use,
                "obligations": e.obligations,
            }
            for e in self.get_active_entries()
        ]

    def _discover_translation_pairs(self) -> list[dict[str, Any]]:
        backend = self.settings.translator_backend.strip().lower()
        if backend == "fake":
            return [
                {"source": s, "target": t, "pivot": False}
                for s in _FAKE_CODES
                for t in _FAKE_CODES
                if s != t
            ]
        if backend == "fake_fail":
            return [
                {"source": s, "target": t, "pivot": False}
                for s in _FAKE_CODES
                for t in _FAKE_CODES
                if s != t
            ]
        if backend == "argos":
            dirs: list[Path] = []
            if self.settings.argos_packages_dir is not None:
                dirs.append(self.settings.argos_packages_dir)
            env_dir = os.environ.get("ARGOS_PACKAGES_DIR")
            if env_dir:
                dirs.append(Path(env_dir))
            dirs.append(self.settings.resolved_models_dir / "translation" / "argos-opus")
            dirs.append(Path.home() / ".local" / "share" / "argos-translate" / "packages")
            return discover_argos_pairs(dirs)

        entry = self.get_translator_entry()
        if entry is None:
            return []
        if entry.commercial_use == "false" and not self.settings.allow_noncommercial_models:
            return []
        if not self.is_cached(entry):
            return []
        return [
            {"source": s, "target": t, "pivot": False}
            for s in _CORE_MULTILINGUAL_CODES
            for t in _CORE_MULTILINGUAL_CODES
            if s != t
        ]

    def get_capabilities(self) -> dict[str, Any]:
        cached_asr = [
            alias
            for alias in self.settings.allowed_models_list
            if (e := self.registry.by_alias("asr", alias)) is not None and self.is_cached(e)
        ]
        if self.settings.diarization_backend in {"fake", "fake_fail"}:
            diar_available = True
        else:
            diar_entry = self.registry.by_alias("diarization", "pyannote-3.1")
            diar_available = False
            if diar_entry is not None:
                diar_available = self.is_cached(diar_entry) or (
                    not self.settings.hf_hub_offline and bool(self.settings.hf_token)
                )
        return {
            "asr_models_allowed": self.settings.allowed_models_list,
            "asr_models_cached": cached_asr,
            "diarization": diar_available,
            "translation_backend": self.settings.translator_backend,
            "translation_pairs": self._discover_translation_pairs(),
            "allow_noncommercial_models": self.settings.allow_noncommercial_models,
            "offline_mode": self.settings.hf_hub_offline,
        }

    def generate_licenses_markdown(self) -> str:
        lines = [
            "# Audio2text — Model License Inventory",
            "",
            f"- `ALLOW_NONCOMMERCIAL_MODELS`: `{self.settings.allow_noncommercial_models}`",
            "",
            "| Model ID | Category | License | Commercial Use | Obligations |",
            "|---|---|---|---|---|",
        ]
        for e in self.registry.models.values():
            lines.append(
                f"| `{e.id}` | {e.category} | {e.license} | `{e.commercial_use}` | {e.obligations} |"
            )
        return "\n".join(lines)
