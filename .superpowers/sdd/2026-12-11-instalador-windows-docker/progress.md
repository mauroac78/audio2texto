# SDD ledger — plan: docs/superpowers/plans/2026-12-11-instalador-windows-docker.md

Spec: docs/superpowers/specs/2026-12-11-instalador-windows-docker-design.md (reachable)
Branch: feat/instalador-windows (from master 444787c)

## Pre-flight
| Producer → Consumer | Produces / Consumes | Finding |
|---|---|---|
| T2 → T5 | Get-ModeProfile: BenchmarkArgs, BenchmarkModels, LongSample | consistent |
| T2 → T6 | Resolve-InstallMode, Get-ModeProfile (ComposeProfile, WorkerService, DownloadModels, ExpectedModelBytes), Merge-DockerEnv, Test-InstallDirCandidate, Get-SpaceShortfall | consistent |
| T1 → T6 | Get-StagePlan, Get-OverallPercent, Get-EtaSeconds, Format-Eta, ConvertFrom-BuildKitLine, Get-RollingRate | consistent |
| T3 → T6 | Read/Save/New-InstallState, Complete-Stage, Test-StageDone, Get-NextStage | consistent |
| T4 → T6 | Invoke-Logged, Assert-Success, Wait-Until, Show-StageFailure, Start-InstallLog | consistent |
| T5 → T6 | New-SpeechSample, New-BenchmarkManifest, Get-BenchmarkCommand, ConvertFrom-BenchmarkCsv, Format-BenchmarkSummary | consistent |
| T6 → T7 | install.ps1 + lib list + assets/benchmark-es.txt | consistent |

Pre-flight: Ruling: model download and benchmark use `docker compose run --rm --no-deps` (plan omits --no-deps) — neither needs Postgres; avoids starting db early — if wrong, db simply starts early (harmless).
Pre-flight: Ruling: registry aliases verified (tiny/base/small/medium/large-v3/large-v3-turbo/pyannote-community-1/argos); `--models argos --argos-pairs es-en en-es es-pt pt-es` is valid per download_models.py — n/a.
Task 1: Ruling: Get-RollingRate implemented as a pure function over cumulative (T, Bytes) samples, with an added test — plan left "clase o función con estado" open — if wrong, T6 just wraps it
Task 1: complete (commits 444787c..6e86f85, tests: powershell -NoProfile -Command '$r=Invoke-Pester install/tests/Progress.Tests.ps1 -PassThru -Quiet; "Passed=$($r.PassedCount) Failed=$($r.FailedCount)"; exit $r.FailedCount' → Passed=13 Failed=0)
Task 2: Ruling: Get-ModeProfile also returns ModelSizeBytes and ModeEnv (not in plan interface); ExpectedModelBytes includes pyannote+argos — T6 subtracts pyannote when there is no token — if wrong, progress bar slightly off
Task 2: Ruling: Test-InstallDirCandidate also rejects relative paths and a drive root (D:\) — the spec wants a folder with app/models/data subfolders; a root is never empty — cost: user cannot install at a bare drive root
Task 2: complete (commits 6e86f85..30f4308, tests: powershell -NoProfile -Command '$r=Invoke-Pester install/tests/Mode.Tests.ps1,install/tests/Detect.Tests.ps1 -PassThru -Quiet; "Passed=$($r.PassedCount) Failed=$($r.FailedCount)"; exit $r.FailedCount' → Passed=32 Failed=0)
Task 3: Ruling: added Reset-StagesFrom (not in plan) — needed by T6 when a completed stage fails verification or the mode changes (spec §5.1.4, §5.4) — cost: none
Task 3: complete (commits 30f4308..7ce5817, tests: powershell -NoProfile -Command '$r=Invoke-Pester install/tests/State.Tests.ps1 -PassThru -Quiet; "Passed=$($r.PassedCount) Failed=$($r.FailedCount)"; exit $r.FailedCount' → Passed=8 Failed=0)
Task 4: Ruling: Invoke-Logged gained -OnTick/-TickSeconds, -WorkingDirectory and an injectable -LogWriter (default Write-Host DarkGray, captured by Start-Transcript); added ConvertTo-CommandLine, Protect-Text, New-StageError, Stop-InstallLog — T6 needs periodic progress during silent downloads and quoted paths with spaces — cost: none beyond a larger interface
Task 4: Ruling: command output goes to the console (dark gray) and the transcript rather than a separate file — spec wants one log with command output; PS 5.1 transcripts capture Write-Host — cost: noisy console during docker build
Task 4: complete (commits 7ce5817..7428cdc, tests: powershell -NoProfile -Command '$r=Invoke-Pester install/tests/Runner.Tests.ps1 -PassThru -Quiet; "Passed=$($r.PassedCount) Failed=$($r.FailedCount)"; exit $r.FailedCount' → Passed=12 Failed=0)
Task 5: Ruling: Get-BenchmarkCommand takes -ComposeFile/-EnvFile/-BenchDir/-ReportName and returns the full docker.exe argument list (compose -f … run --rm --no-deps -v <bench>:/bench <worker> …) — the plan signature had no way to know the paths — cost: none
Task 5: Ruling: manifest entries carry language=es — benchmark.py accepts it and it skips language detection noise — cost: none
Task 5: complete (commits 7428cdc..ef5f3e0, tests: powershell -NoProfile -Command '$r=Invoke-Pester install/tests/Bench.Tests.ps1 -PassThru -Quiet; "Passed=$($r.PassedCount) Failed=$($r.FailedCount)"; exit $r.FailedCount' → Passed=8 Failed=0)
Task 6: Ruling: install.ps1 gained -Ref (branch to download, saved in state; default master), -Launcher (the .bat path for RunOnce) and -NoPause — lets the installer be tested before the Docker fixes reach master, and T7's .bat must pass -Launcher "%~f0" — cost: three extra parameters
Task 6: Ruling: install.ps1 self-elevates (Start-Process -Verb RunAs) when not admin, except -DryRun — RunOnce runs unelevated and the .ps1 may be launched without the .bat — cost: none
Task 6: Ruling: model download mounts <dir>\models at /models-rw with MODELS_DIR/ARGOS_PACKAGES_DIR pointing there — the service already mounts the same folder read-only at /models and compose run -v on the same target risks a duplicate mount point — cost: none
Task 6: Ruling: COMPOSE_PROJECT_NAME=audio2text goes in app\docker\.env and in the env of every docker call — fixed image names (audio2text-api, audio2text-worker-*) to verify stage 6, and manual commands use the same project — cost: none
Task 6: Ruling: Docker Desktop is started through explorer.exe (unelevated) and autostart is the HKCU Run value "Docker Desktop" — the installer runs elevated; spec §5.8 wants Docker to start with Windows — cost: a Run entry outside Docker's own settings
Task 6: Ruling: -Resume with a saved state keeps the saved mode without re-detection prompts; a normal rerun re-detects and asks before switching (§5.1.4) — avoids the driver menu reappearing after every reboot — cost: none
Task 6: Ruling: pyannote downloads in its own container run; on failure the user can try another token or continue without speaker identification — a bad token should not abort the install — cost: none
Task 6: Ruling: stages 4 and 8 run on every execution (Docker and the app must be up); other completed stages are verified (wsl --status, docker.exe, compose+.env, docker image inspect, models marker) and redone if the check fails; rerunning stage 5 invalidates stage 6
Task 6: Ruling: Mode.psm1 reason no longer doubles the brand ("GPU NVIDIA NVIDIA GeForce…") — cosmetic — cost: none
Task 6: Resolved: <dir>\data (spec §5.3.1). docker-compose.yml mounts ${DATA_HOST_DIR:-app_data}:/data in api and both workers; Merge-DockerEnv gained -DataDir and the installer sets DATA_HOST_DIR=<dir>/data, except on a reinstall whose .env had none (its jobs stay in app_data). Postgres stays in pg_data (WSL disk) — cost: bind mounts from Windows are slower than a Docker volume
Task 6: Resolved: Blackwell (RTX 5080 Laptop on this PC). worker-gpu now uses nvidia/cuda:12.8.1-cudnn-runtime-ubuntu22.04 and torch from whl/cu128; GPU test image 12.8.1-base; minimum driver 551 -> 570 (spec, plan, Mode.psm1, tests, docs). CTranslate2 on sm_120 relies on 4.5+ (community reports, no official note) — confirm in the real GPU run
Task 7: Ruling: the .bat does not elevate itself; install.ps1 does (Start-Process -Verb RunAs, args re-quoted with ConvertTo-CommandLine) — re-quoting %* inside a cmd -> PowerShell -Verb RunAs call breaks paths with spaces; -DryRun needs no UAC — cost: plan step 4 "pide UAC" no longer applies to -DryRun; the unelevated window reports where the install went on
Task 7: Ruling: the .bat is ASCII-only with CRLF, stored as-is via .gitattributes (install/*.bat -text) — cmd.exe misreads multibyte text and LF-only labels, and the .bat is fetched raw from GitHub — cost: messages in the .bat have no accents
Task 7: Ruling: the .bat downloads into %LOCALAPPDATA%\Audio2text\installer.descarga and swaps it in only when all 8 files arrived; on failure it falls back to the previous copy — cost: none
Task 7: Ruling: A2T_REF (branch for installer files and code; install.ps1 reads it and forwards it as -Ref to the elevated window, which does not inherit env vars) and A2T_BASE (other base URL, used for tests) — cost: two env vars
Task 7: Ruling: docs go in docs/deployment.md §6 (not a new section 3, to keep numbering) and README (Docker section + tree)
Task 7: complete (tests: pytest backend/tests/unit/test_installer_artifacts.py test_stage2_artifacts.py → 19 passed; Invoke-Pester install/tests → Passed=83 Failed=0; install\Instalar-Audio2text.bat -DryRun -InstallDir C:\Audio2text-prueba → Modo: GPU, exit 0; .bat copied alone to a folder with accents + local HTTP server → downloads 8 files, BOM kept, no leftovers; 404 with cache → uses cached copy; 404 without cache → exit 1). Not run: full backend pytest (backend deps not installed here) and the UAC path (needs a person to approve)
Task 6: tests after fixes: Invoke-Pester install/tests → Passed=83 Failed=0; pytest backend/tests/unit/test_stage2_artifacts.py → 11 passed (2 new: Blackwell image, configurable /data)
Task 6: complete (tests: powershell -NoProfile -Command '$r=Invoke-Pester install/tests -PassThru -Quiet; "Passed=$($r.PassedCount) Failed=$($r.FailedCount)"' → Passed=80 Failed=0; manual -DryRun -InstallDir C:\Audio2text-prueba → Modo: GPU, exit 0, no state, no RunOnce; stage 5 smoke test with a path with spaces and accents → .env password and custom keys kept)
