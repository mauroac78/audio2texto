"""Offline model prefetch utility governed by app/models/registry.yaml (§3.3, §10)."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

import yaml

_BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(_BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(_BACKEND_ROOT))

from app.core.config import get_settings
from app.models.manager import ModelEntry, ModelManager

DEFAULT_ARGOS_PAIRS: tuple[tuple[str, str], ...] = (
    ("es", "en"),
    ("en", "es"),
    ("es", "pt"),
    ("pt", "es"),
)

_PYANNOTE_SUBMODELS: dict[str, tuple[str, str]] = {
    "segmentation": ("pyannote/segmentation-3.0", "pytorch_model.bin"),
    "embedding": ("pyannote/wespeaker-voxceleb-resnet34-LM", "pytorch_model.bin"),
}


def _inject_system_truststore() -> None:
    try:
        import truststore

        truststore.inject_into_ssl()
    except ImportError:
        pass


def _patch_proxy_head_content_length() -> None:
    """Recover true Content-Length via streaming GET when proxies rewrite HEAD 200 to 0."""
    import dataclasses
    from huggingface_hub import file_download

    if getattr(file_download.get_hf_file_metadata, "_a2t_patched", False):
        return

    original = file_download.get_hf_file_metadata

    def _wrapped(*args, **kwargs):
        meta = original(*args, **kwargs)
        if meta.size == 0 and meta.location:
            req_headers = dict(kwargs.get("headers") or {})
            req_headers["Accept-Encoding"] = "identity"
            token = kwargs.get("token")
            if token and "authorization" not in {k.lower() for k in req_headers}:
                req_headers["Authorization"] = f"Bearer {token}"
            resp = file_download._request_wrapper(
                method="GET",
                url=meta.location,
                headers=req_headers,
                stream=True,
                proxies=kwargs.get("proxies"),
                timeout=kwargs.get("timeout") or 10,
            )
            try:
                cl = resp.headers.get("Content-Length")
                if cl is not None and cl.isdigit():
                    return dataclasses.replace(meta, size=int(cl))
            finally:
                resp.close()
        return meta

    _wrapped._a2t_patched = True  # type: ignore[attr-defined]
    file_download.get_hf_file_metadata = _wrapped


def _rewrite_pyannote_offline_config(target: Path) -> None:
    """Point local pyannote config.yaml submodels to offline downloaded checkpoints."""
    config_path = target / "config.yaml"
    orig_path = target / "config.yaml.orig"
    if not config_path.exists():
        return
    if not orig_path.exists():
        shutil.copy2(config_path, orig_path)

    raw = yaml.safe_load(orig_path.read_text(encoding="utf-8"))
    params = raw.get("pipeline", {}).get("params", {})
    for key, (_repo, filename) in _PYANNOTE_SUBMODELS.items():
        local_ckpt = (target / key / filename).resolve()
        if local_ckpt.exists():
            params[key] = local_ckpt.as_posix()
    config_path.write_text(yaml.safe_dump(raw, sort_keys=False), encoding="utf-8")


def _parse_argos_pair_tokens(tokens: list[str]) -> list[tuple[str, str]]:
    pairs: list[tuple[str, str]] = []
    for tok in tokens:
        cleaned = tok.strip().lower().replace("_", "-")
        if "-" not in cleaned:
            raise ValueError(f"Invalid Argos pair '{tok}'; expected format '<src>-<tgt>', e.g. 'es-en'.")
        src, tgt = cleaned.split("-", 1)
        if not src or not tgt or src == tgt:
            raise ValueError(f"Invalid Argos pair '{tok}'.")
        pairs.append((src, tgt))
    return pairs


_ARGOS_INDEX_URL = "https://raw.githubusercontent.com/argosopentech/argospm-index/main/index.json"


def _safe_extract_zip(zip_path: Path, dest_dir: Path) -> None:
    resolved_dest = dest_dir.resolve()
    with zipfile.ZipFile(zip_path, "r") as zf:
        for member in zf.infolist():
            member_path = (dest_dir / member.filename).resolve()
            if not str(member_path).startswith(str(resolved_dest)):
                raise RuntimeError(f"Unsafe path in archive: {member.filename}")
        zf.extractall(dest_dir)


def _download_file_verified(url: str, dest: Path, label: str, max_attempts: int = 4) -> None:
    """Download URL to dest with HTTP Range resume and Content-Length verification."""
    ua = "Audio2text/0.1 (+https://github.com/argosopentech/argos-translate)"
    downloaded = 0
    expected_total: int | None = None

    for attempt in range(1, max_attempts + 1):
        headers = {"User-Agent": ua}
        if downloaded > 0:
            headers["Range"] = f"bytes={downloaded}-"
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=180) as resp:
            status = getattr(resp, "status", 200)
            cl_raw = resp.headers.get("Content-Length")
            cl = int(cl_raw) if cl_raw and cl_raw.isdigit() else None
            if status == 200:
                downloaded = 0
                expected_total = cl
                mode = "wb"
            elif status == 206 and downloaded > 0:
                if expected_total is None and cl is not None:
                    expected_total = downloaded + cl
                mode = "ab"
            else:
                downloaded = 0
                expected_total = cl
                mode = "wb"

            with dest.open(mode) as out:
                if downloaded == 0:
                    first = resp.read(65536)
                    if first[:4] != b"PK\x03\x04":
                        raise RuntimeError(
                            f"Unexpected non-ZIP response downloading {label}: {first[:120]!r}"
                        )
                    out.write(first)
                    downloaded += len(first)
                while True:
                    chunk = resp.read(262144)
                    if not chunk:
                        break
                    out.write(chunk)
                    downloaded += len(chunk)

        if expected_total is None or downloaded >= expected_total:
            return
        print(
            f"Incomplete download for {label} ({downloaded}/{expected_total} bytes), resuming (attempt {attempt}/{max_attempts})..."
        )

    raise RuntimeError(
        f"Incomplete download for {label} after {max_attempts} attempts ({downloaded}/{expected_total} bytes)."
    )


def _download_argos_packages(
    manager: ModelManager,
    pairs: list[tuple[str, str]],
) -> Path:
    from app.models.manager import discover_argos_pairs  # noqa: PLC0415

    _inject_system_truststore()
    packages_dir = (
        manager.settings.argos_packages_dir
        or (manager.settings.resolved_models_dir / "translation" / "argos-opus")
    )
    packages_dir.mkdir(parents=True, exist_ok=True)
    os.environ["ARGOS_PACKAGES_DIR"] = str(packages_dir)

    print("Fetching Argos Translate package index...")
    req_idx = urllib.request.Request(
        _ARGOS_INDEX_URL,
        headers={"User-Agent": "Audio2text/0.1 (+https://github.com/argosopentech/argos-translate)"},
    )
    with urllib.request.urlopen(req_idx, timeout=60) as resp:
        index_data = json.loads(resp.read().decode("utf-8"))

    available: dict[tuple[str, str], dict[str, object]] = {}
    for item in index_data:
        src = str(item.get("from_code", "")).strip().lower()
        tgt = str(item.get("to_code", "")).strip().lower()
        if src and tgt and (src, tgt) not in available:
            available[(src, tgt)] = item

    installed = {
        (p["source"], p["target"])
        for p in discover_argos_pairs([packages_dir])
        if not p["pivot"]
    }

    to_install: dict[tuple[str, str], dict[str, object]] = {}
    for src, tgt in pairs:
        if (src, tgt) in available:
            to_install[(src, tgt)] = available[(src, tgt)]
        elif src != "en" and tgt != "en" and (src, "en") in available and ("en", tgt) in available:
            print(f"Pair '{src}->{tgt}' uses English pivot: scheduling '{src}->en' and 'en->{tgt}'.")
            to_install[(src, "en")] = available[(src, "en")]
            to_install[("en", tgt)] = available[("en", tgt)]
        else:
            print(f"Warning: Argos package '{src}->{tgt}' not found in index.", file=sys.stderr)

    for (src, tgt), pkg_info in to_install.items():
        if (src, tgt) in installed:
            print(f"Argos pair {src}->{tgt} already installed in {packages_dir}.")
            continue
        links = list(pkg_info.get("links") or [])  # type: ignore[arg-type]
        if not links:
            raise RuntimeError(f"Argos package {src}->{tgt} has no download links.")
        print(f"Downloading Argos package {src}->{tgt} ({links[0]})...")
        with tempfile.NamedTemporaryFile(suffix=".argosmodel", delete=False) as tf:
            tmp_path = Path(tf.name)
        try:
            _download_file_verified(str(links[0]), tmp_path, label=f"Argos {src}->{tgt}")
            _safe_extract_zip(tmp_path, packages_dir)
            installed.add((src, tgt))
            print(f"Installed Argos {src}->{tgt} -> {packages_dir}")
        finally:
            tmp_path.unlink(missing_ok=True)

    return packages_dir


def _download_entry(
    manager: ModelManager,
    entry: ModelEntry,
    argos_pairs: list[tuple[str, str]],
) -> Path:
    if entry.id == "argos-opus":
        return _download_argos_packages(manager, argos_pairs)

    _inject_system_truststore()
    _patch_proxy_head_content_length()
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

    if entry.id == "pyannote-speaker-diarization-3.1":
        for sub_dir, (sub_repo, _fname) in _PYANNOTE_SUBMODELS.items():
            sub_target = target / sub_dir
            sub_target.mkdir(parents=True, exist_ok=True)
            print(f"Downloading pyannote submodel {sub_repo} -> {sub_target}...")
            snapshot_download(
                repo_id=sub_repo,
                revision="main",
                local_dir=str(sub_target),
                token=token,
            )
        _rewrite_pyannote_offline_config(target)

    return target


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Prefetch registered Audio2text models for offline use.")
    parser.add_argument(
        "--models",
        nargs="+",
        help="Model IDs or aliases from registry.yaml (default: DEFAULT_WHISPER_MODEL)",
    )
    parser.add_argument(
        "--argos-pairs",
        nargs="+",
        default=None,
        help="Argos translation pairs to install, e.g. es-en en-es es-pt pt-es",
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

    argos_pairs = (
        _parse_argos_pair_tokens(args.argos_pairs)
        if args.argos_pairs
        else list(DEFAULT_ARGOS_PAIRS)
    )

    requested = args.models or (["argos"] if args.argos_pairs else [settings.default_whisper_model])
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
        path = _download_entry(manager, entry, argos_pairs=argos_pairs)
        print(f"Saved to {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
