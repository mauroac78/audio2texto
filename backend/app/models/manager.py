from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from app.core.config import Settings
from app.core.errors import AppError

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


class ModelManager:
    def __init__(self, settings: Settings, registry: ModelRegistry | None = None) -> None:
        self.settings = settings
        self.registry = registry or load_registry()

    def cache_path_for(self, entry: ModelEntry) -> Path:
        return self.settings.resolved_models_dir / entry.category / entry.id

    def is_cached(self, entry: ModelEntry) -> bool:
        path = self.cache_path_for(entry)
        return path.exists() and any(path.iterdir())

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

    def get_capabilities(self) -> dict[str, Any]:
        cached_asr = [
            alias
            for alias in self.settings.allowed_models_list
            if (e := self.registry.by_alias("asr", alias)) is not None and self.is_cached(e)
        ]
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
            "translation_pairs": [],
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
