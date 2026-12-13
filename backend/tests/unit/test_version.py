import tomllib
from pathlib import Path

from app.version import app_version


def test_version_comes_from_pyproject():
    pyproject = Path(__file__).resolve().parents[2] / "pyproject.toml"
    with pyproject.open("rb") as fh:
        expected = tomllib.load(fh)["project"]["version"]
    assert app_version() == expected


def test_web_and_backend_carry_the_same_version():
    import json

    root = Path(__file__).resolve().parents[3]
    web = json.loads((root / "web" / "package.json").read_text(encoding="utf-8"))
    assert web["version"] == app_version()
