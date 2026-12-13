"""The app's version, read from backend/pyproject.toml so a release changes one number.

The image copies pyproject.toml next to the package, and a development checkout has it there too;
the installed package metadata is the fallback, since an editable install keeps the version it had
when it was installed.
"""

from __future__ import annotations

import tomllib
from functools import lru_cache
from importlib import metadata
from pathlib import Path

_PYPROJECT = Path(__file__).resolve().parents[1] / "pyproject.toml"


@lru_cache(maxsize=1)
def app_version() -> str:
    try:
        with _PYPROJECT.open("rb") as fh:
            version = tomllib.load(fh)["project"]["version"]
        if isinstance(version, str) and version:
            return version
    except (OSError, KeyError, tomllib.TOMLDecodeError):
        pass
    try:
        return metadata.version("audio2text-backend")
    except metadata.PackageNotFoundError:
        return "0.0.0"
