"""Static checks for the one-file Windows installer (install/)."""

from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
INSTALL = REPO_ROOT / "install"
BAT = INSTALL / "Instalar-Audio2text.bat"
UPDATER_BAT = INSTALL / "Actualizar-Audio2text.bat"
MODULES = ("Progress", "Mode", "Detect", "State", "Runner", "Bench", "Update")
RAW_BASE = "raw.githubusercontent.com/mauroac78/audio2texto/master/install/"


def _bat_text() -> str:
    # The .bat is ASCII on purpose: cmd.exe misreads multibyte characters in batch files.
    return BAT.read_bytes().decode("ascii")


def test_installer_files_exist() -> None:
    assert BAT.is_file(), f"Missing {BAT}"
    assert (INSTALL / "install.ps1").is_file()
    for name in MODULES:
        assert (INSTALL / "lib" / f"{name}.psm1").is_file(), f"Missing lib/{name}.psm1"
    assert (INSTALL / "assets" / "benchmark-es.txt").is_file()


def test_bat_downloads_every_module_and_asset() -> None:
    """When the .bat is copied alone, it downloads the rest: no module may be left out."""
    text = _bat_text()
    assert "'install.ps1'" in text
    for module in sorted((INSTALL / "lib").glob("*.psm1")):
        assert f"'lib/{module.name}'" in text, f"The .bat does not download lib/{module.name}"
    assert "'assets/benchmark-es.txt'" in text


def test_install_ps1_imports_only_downloaded_modules() -> None:
    text = (INSTALL / "install.ps1").read_text(encoding="utf-8-sig")
    match = re.search(r"foreach \(\$moduleName in ([^)]*)\)", text)
    assert match, "install.ps1 must import its modules in one foreach"
    imported = re.findall(r"'(\w+)'", match.group(1))
    assert sorted(imported) == sorted(MODULES)


def test_bat_points_to_master_raw_url() -> None:
    assert RAW_BASE in _bat_text()


def test_bat_runs_installer_with_launcher_and_arguments() -> None:
    text = _bat_text()
    assert "-ExecutionPolicy Bypass -File" in text
    assert '-Launcher "%~f0"' in text, "install.ps1 needs the .bat path to resume after a reboot"
    assert "%*" in text, "The .bat must pass its arguments through"


def test_bat_has_crlf_line_endings() -> None:
    """cmd.exe misparses labels and goto with LF-only lines; .gitattributes keeps CRLF in the repo."""
    raw = BAT.read_bytes()
    assert b"\r\n" in raw
    assert re.search(rb"(?<!\r)\n", raw) is None, "The .bat has LF-only lines"
    attributes = (REPO_ROOT / ".gitattributes").read_text(encoding="utf-8")
    assert re.search(r"(?m)^install/\*\.bat\s+-text\b", attributes), ".gitattributes must store the .bat as-is"


def test_powershell_files_start_with_utf8_bom() -> None:
    """Windows PowerShell 5.1 reads BOM-less files as ANSI and breaks the accents."""
    for path in [INSTALL / "install.ps1", *sorted((INSTALL / "lib").glob("*.psm1"))]:
        assert path.read_bytes().startswith(b"\xef\xbb\xbf"), f"{path.name} must start with a UTF-8 BOM"


def test_benchmark_text_has_179_words() -> None:
    text = (INSTALL / "assets" / "benchmark-es.txt").read_text(encoding="utf-8")
    assert len(text.split()) == 179


def test_updater_bat_is_ascii_crlf_and_downloads_every_module() -> None:
    raw = UPDATER_BAT.read_bytes()
    text = raw.decode("ascii")
    assert re.search(rb"(?<!\r)\n", raw) is None, "The updater .bat has LF-only lines"
    assert "'install.ps1'" in text
    for module in sorted((INSTALL / "lib").glob("*.psm1")):
        assert f"'lib/{module.name}'" in text, f"The updater .bat does not download lib/{module.name}"
    assert "'assets/benchmark-es.txt'" in text
    assert RAW_BASE in text


def test_updater_bat_runs_outside_the_folder_it_replaces() -> None:
    """The update moves app\\ away, so the .bat copies the installer to LOCALAPPDATA first."""
    text = UPDATER_BAT.read_bytes().decode("ascii")
    assert "%LOCALAPPDATA%\\Audio2text\\actualizador" in text
    assert '-File "%A2T_PS1%" -Update' in text
    assert '-File "%A2T_PS1%" -Rollback' in text
    assert '-File "%A2T_PS1%" %*' in text
