"""Offline model prefetch utility governed by app/models/registry.yaml (§3.3, §10)."""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

_BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(_BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(_BACKEND_ROOT))

from app.core.config import get_settings
from app.models.manager import ModelEntry, ModelManager


def _download_entry(manager: ModelManager, entry: ModelEntry) -> Path:
    from huggingface_hub import snapshot_download

    target = manager.cache_path_for(entry)
    target.mkdir(parents=True, exist_ok=True)
    token = manager.settings.hf_token if entry.category == "diarization" else None
    snapshot_download(
        repo_id=entry.repo_id,
        revision=entry.revision,
        local_dir=str(target),
        token=token,
    )
    return target


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Prefetch registered Audio2text models for offline use.")
    parser.add_argument(
        "--models",
        nargs="+",
        help="Model IDs or aliases from registry.yaml (default: DEFAULT_WHISPER_MODEL)",
    )
    parser.add_argument("--list", action="store_true", help="List available models in registry")
    args = parser.parse_args(argv)

    settings = get_settings()
    manager = ModelManager(settings)

    if args.list:
        for entry in manager.registry.models.values():
            cached = "cached" if manager.is_cached(entry) else "not-cached"
            print(
                f"{entry.id:34s}  {entry.category:11s}  commercial={entry.commercial_use:11s}  {cached}"
            )
        return 0

    requested = args.models or [settings.default_whisper_model]
    selected_entries: list[ModelEntry] = []
    for name in requested:
        match = manager.registry.models.get(name)
        if match is None:
            for entry in manager.registry.models.values():
                if entry.alias == name:
                    match = entry
                    break
        if match is None:
            print(f"Error: model '{name}' is not declared in registry.yaml", file=sys.stderr)
            return 2
        if match.commercial_use == "false" and not settings.allow_noncommercial_models:
            print(
                f"Blocked: '{match.id}' ({match.license}) is non-commercial. "
                "Set ALLOW_NONCOMMERCIAL_MODELS=true for personal use.",
                file=sys.stderr,
            )
            return 3
        selected_entries.append(match)

    for entry in selected_entries:
        print(f"Downloading {entry.id} ({entry.repo_id}@{entry.revision})...")
        path = _download_entry(manager, entry)
        print(f"Saved to {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
