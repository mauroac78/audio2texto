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
