# Instalador de Windows con Docker (GPU o CPU) — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un `.bat` que, con doble clic en una PC Windows nueva, detecta si hay GPU NVIDIA utilizable, instala WSL2 + Docker Desktop, construye y levanta Audio2text en modo GPU o CPU, descarga los modelos, muestra el avance con tiempo restante, guarda log y corre una prueba de rendimiento.

**Architecture:**
- Lógica pura en módulos PowerShell, testeables con Pester: `Progress`, `Mode`, `State`, `Detect`, `Bench`.
- Un `install.ps1` orquesta las 9 etapas con efectos (red, Docker, registro) y usa esos módulos.
- `Runner.psm1` centraliza la ejecución de comandos externos con log y el manejo de fallas.
- El `.bat` se eleva y, si falta, descarga el resto desde `master`.

**Tech Stack:** Windows PowerShell 5.1, Pester 3.4.0 (sintaxis `Describe/It/Should Be`, **sin guion**), Docker Desktop (WSL2), docker compose de `docker/docker-compose.yml`, `System.Speech`.

**Spec:** `docs/superpowers/specs/2026-12-11-instalador-windows-docker-design.md`

## Global Constraints

- **Compatibilidad:**
  - Solo Windows PowerShell 5.1: sin `??`, `?:`, `&&`, `-AsHashtable` ni `ConvertFrom-Json -Depth`.
  - Archivos `.ps1`/`.psm1` en **UTF-8 con BOM** (PS 5.1 lee sin BOM como ANSI y rompe los acentos).
  - `.env` y `.json` que lee Docker o Python: **UTF-8 sin BOM** (`[IO.File]::WriteAllText($p, $s, (New-Object Text.UTF8Encoding $false))`).
- **Valores del spec:**
  - Driver NVIDIA mínimo `570` (era `551`; subió con CUDA 12.8 para soportar Blackwell). Aviso de VRAM con menos de `6144` MiB.
  - Espacio: GPU 20 GB en la unidad elegida y 35 GB en C:; CPU 10 GB y 20 GB. Si las dos están en C:, se suman.
  - RAM: GPU 16 GB o más; CPU 8 GB o más, con aviso por debajo de 16.
  - Carpeta sugerida `C:\Audio2text`, con subcarpetas `app\`, `models\`, `data\`, `benchmarks\` y `api-key.txt`.
  - Estado en `%LOCALAPPDATA%\Audio2text\install-state.json`. Logs en `%LOCALAPPDATA%\Audio2text\logs\install-yyyyMMdd-HHmmss.log`.
  - Código: `https://codeload.github.com/mauroac78/audio2texto/zip/refs/heads/master`. Raw: `https://raw.githubusercontent.com/mauroac78/audio2texto/master/install/`.
  - Docker Desktop: `https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe`, instalado con `install --quiet --accept-license --backend=wsl-2`.
  - Prueba de GPU: `docker run --rm --gpus all nvidia/cuda:12.8.1-base-ubuntu22.04 nvidia-smi`.
  - Página de drivers: `https://www.nvidia.com/es-la/drivers/`.
- **Seguridad:**
  - El token de Hugging Face nunca se escribe en disco ni en el log: se lee con `Read-Host -AsSecureString` y solo se pasa como `-e HF_TOKEN` al contenedor de descarga.
  - `API_BIND_IP=127.0.0.1` siempre.
- **Cambios de modo:** nunca se cambia de modo sin preguntar. Todo cambio se registra en el log.
- **Textos:** todo lo que ve el usuario va en español.

## Review Focus

1. **Ruta con espacios o acentos** en la carpeta o en `%LOCALAPPDATA%` (usuario "Martín López"): el `.env`, el bind mount `-v`, `RunOnce` y el log tienen que funcionar. Test en Task 2 (`Merge-DockerEnv`) y en Task 6 (`-DryRun` con `-InstallDir` con espacios y acento).
2. **Docker Desktop instalado pero detenido, o motor trabado** al retomar: la etapa 4 tiene que arrancarlo y esperar hasta 5 minutos con el mensaje "Esperando a Docker…", no fallar enseguida. Test en Task 4 (`Wait-Until` con reloj simulado).
3. **Corte de red a mitad de una descarga** (instalador de Docker, zip o modelos): falla con un mensaje claro y, al reintentar, retoma la etapa sin rehacer las anteriores. Test en Task 3 (estado parcial).
4. **`nvidia-smi` presente pero con un error** (driver dañado): se trata como "falta driver", no como GPU. Test en Task 2.
5. **Usuario fuera del grupo `docker-users`** después de instalar Docker: el instalador corre elevado, así que funciona; al final se avisa que hay que cerrar sesión para usar Docker sin elevación. Test en Task 6 (texto del resumen final).

---

### Task 1: Avance y tiempo restante — `Progress.psm1`

**Files:**
- Create: `install/lib/Progress.psm1`
- Test: `install/tests/Progress.Tests.ps1`

**Interfaces:**
- Produces:
  - `Get-StagePlan -Mode <'Gpu'|'Cpu'>` → array de `[pscustomobject]@{ Number; Name; Weight; ReferenceSeconds }`, 9 etapas.
    - Pesos GPU `1,4,10,4,2,35,35,3,6`; CPU `1,5,13,2,2,35,30,3,9`.
    - Referencias en segundos: GPU `30,180,600,120,30,1500,900,90,600`; CPU `30,180,600,60,30,1200,400,90,600`.
    - Nombres: `Detección y verificaciones`, `WSL2`, `Docker Desktop`, `Arranque de Docker`, `Código`, `Construcción de imágenes`, `Modelos`, `Levantar la app`, `Prueba de rendimiento`.
  - `Get-OverallPercent -Plan $plan -CurrentStage <int> -StageFraction <double 0..1>` → `[double]` 0–100.
  - `Get-EtaSeconds -Plan $plan -CurrentStage <int> -StageFraction <double> -StageElapsedSeconds <double> [-BytesPerSecond <double>] [-BytesRemaining <long>]` → `[int]`.
    - Sin bytes: el resto de la etapa actual sale del ritmo real (`elapsed/fraction*(1-fraction)`) cuando `fraction ≥ 0.05`; si no, de su referencia.
    - Con bytes: `BytesRemaining/BytesPerSecond`.
    - A eso se suman las referencias de las etapas siguientes.
  - `Format-Eta -Seconds <int>` → `"≈ 1 h 05 min"`, `"≈ 12 min"`, `"< 1 min"`.
  - `ConvertFrom-BuildKitLine -Line <string>` → `$null` o `@{ Step=<int>; Total=<int> }`, para líneas como `#12 [worker 5/9] RUN pip install`.
  - `Get-RollingRate` (clase o función con estado) → promedio de bytes/s de los últimos 30 s.

- [ ] **Step 1: Escribir los tests que fallan**

```powershell
Import-Module "$PSScriptRoot\..\lib\Progress.psm1" -Force
Describe "Get-StagePlan" {
  It "has 9 stages whose weights add up to 100 in both modes" {
    ((Get-StagePlan -Mode Gpu).Weight | Measure-Object -Sum).Sum | Should Be 100
    ((Get-StagePlan -Mode Cpu).Weight | Measure-Object -Sum).Sum | Should Be 100
  }
}
Describe "Get-OverallPercent" {
  It "counts finished stages plus the current fraction" {
    $p = Get-StagePlan -Mode Gpu
    Get-OverallPercent -Plan $p -CurrentStage 6 -StageFraction 0.5 | Should Be 38.5   # 21 + 35*0.5
  }
}
Describe "Get-EtaSeconds" {
  $p = Get-StagePlan -Mode Gpu
  It "uses byte rate when available" {
    Get-EtaSeconds -Plan $p -CurrentStage 9 -StageFraction 0.2 -StageElapsedSeconds 10 -BytesPerSecond 1MB -BytesRemaining 60MB | Should Be 60
  }
  It "uses actual pace once 5% of the stage is done, plus references of later stages" {
    Get-EtaSeconds -Plan $p -CurrentStage 8 -StageFraction 0.5 -StageElapsedSeconds 40 | Should Be (40 + 600)
  }
  It "falls back to the stage reference below 5%" {
    Get-EtaSeconds -Plan $p -CurrentStage 9 -StageFraction 0.01 -StageElapsedSeconds 1 | Should Be 600
  }
}
Describe "Format-Eta" {
  It "formats" { Format-Eta 3900 | Should Be "≈ 1 h 05 min"; Format-Eta 720 | Should Be "≈ 12 min"; Format-Eta 30 | Should Be "< 1 min" }
}
Describe "ConvertFrom-BuildKitLine" {
  It "parses step counters" { (ConvertFrom-BuildKitLine "#12 [worker 5/9] RUN pip install").Step | Should Be 5 }
  It "ignores other lines" { ConvertFrom-BuildKitLine "#12 0.512 Collecting torch" | Should BeNullOrEmpty }
}
```

- [ ] **Step 2: Correrlos y ver que fallan**

Run: `Invoke-Pester install\tests\Progress.Tests.ps1`
Expected: FAIL, porque no se encuentra el módulo.

- [ ] **Step 3: Implementar `Progress.psm1`** con las firmas de Interfaces. La regex de BuildKit es `^#\d+ \[[^\]]*?(\d+)/(\d+)\]`.

- [ ] **Step 4: Correr los tests**

Run: `Invoke-Pester install\tests\Progress.Tests.ps1`
Expected: todo PASS.

- [ ] **Step 5: Commit** `feat(installer): progress and ETA calculation`

---

### Task 2: Modo, perfiles, `.env` y carpeta — `Mode.psm1` y `Detect.psm1`

**Files:**
- Create: `install/lib/Mode.psm1`, `install/lib/Detect.psm1`
- Test: `install/tests/Mode.Tests.ps1`, `install/tests/Detect.Tests.ps1`

**Interfaces:**
- Produces (`Detect.psm1`):
  - `ConvertFrom-NvidiaSmiCsv -Text <string>` → `$null` o `@{ Name; DriverVersion=[version]; VramMiB=[int] }`. La entrada es la salida de `nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader,nounits` (primera línea). Si el texto vacío o el error no se pueden leer, devuelve `$null`.
  - `Get-SystemFacts` → `@{ Gpus=[string[]]; Nvidia=<resultado de arriba o $null>; NvidiaSmiFound=[bool]; RamGB; WindowsBuild; FreeGB=@{<letra>=<GB>} }`. Usa `Get-CimInstance Win32_VideoController/Win32_ComputerSystem/Win32_LogicalDisk`. No se testea con Pester (es IO).
- Produces (`Mode.psm1`):
  - `Resolve-InstallMode -Gpus <string[]> -Nvidia <hashtable|$null> -NvidiaSmiFound <bool> [-Requested <'Auto'|'Gpu'|'Cpu'>]` → `@{ Mode=<'Gpu'|'Cpu'|'DriverNeeded'|'Error'>; Reason=<string>; Warnings=<string[]> }`.
  - `Get-ModeProfile -Mode <'Gpu'|'Cpu'>` → `@{ ComposeProfile; WorkerService ('worker-gpu'|'worker-cpu'); AllowedModels; DefaultModel; DownloadModels=[string[]]; ExpectedModelBytes=[long]; MinFreeGBInstall; MinFreeGBSystem; MinRamGB; BenchmarkArgs=[string[]]; BenchmarkModels=[string[]]; LongSample=[bool] }`, con los valores de §5.6 y §5.7 del spec.
    - Bytes esperados por modelo: tiny 75 MB, base 145 MB, small 484 MB, medium 1530 MB, large-v3 3090 MB, large-v3-turbo 1620 MB, pyannote-community-1 35 MB, argos 400 MB.
  - `Merge-DockerEnv -ExistingText <string|$null> -Mode <..> -ModelsDir <string> [-NewPassword <string>]` → `[string]`.
    - Conserva `POSTGRES_PASSWORD` y cualquier clave que no administre el instalador.
    - Escribe o reemplaza las claves comunes y las del modo.
    - En modo CPU elimina `GPU_COMPUTE_TYPE`.
    - `MODELS_HOST_DIR` va con barras `/`.
  - `Test-InstallDirCandidate -Path <string> -DriveType <int> -IsEmpty <bool> -HasPreviousInstall <bool>` → `@{ Ok=[bool]; Reason; IsReinstall=[bool] }`. `DriveType` 3 = local. Rechaza `Program Files` y `Windows`.
  - `Get-SpaceShortfall -Mode <..> -InstallDrive <'D'> -FreeGB <hashtable>` → array de `@{ Drive; NeededGB; FreeGB }`, solo para las unidades donde falta espacio. Si las dos son C:, suma los requisitos.

- [ ] **Step 1: Escribir los tests que fallan** con los casos de §6 del spec, más estos:

```powershell
Describe "Resolve-InstallMode" {
  It "no NVIDIA -> Cpu with the found adapters in the reason" {
    $r = Resolve-InstallMode -Gpus @("Intel(R) UHD Graphics") -Nvidia $null -NvidiaSmiFound $false
    $r.Mode | Should Be "Cpu"; $r.Reason | Should Match "Intel"
  }
  It "driver 560 -> Gpu" { (Resolve-InstallMode -Gpus @("NVIDIA GeForce RTX 3060") -Nvidia @{Name="RTX 3060";DriverVersion=[version]"560.94";VramMiB=12288} -NvidiaSmiFound $true).Mode | Should Be "Gpu" }
  It "driver 531 -> DriverNeeded" { (Resolve-InstallMode -Gpus @("NVIDIA GeForce GTX 1070") -Nvidia @{Name="GTX 1070";DriverVersion=[version]"531.79";VramMiB=8192} -NvidiaSmiFound $true).Mode | Should Be "DriverNeeded" }
  It "nvidia-smi present but unreadable -> DriverNeeded" { (Resolve-InstallMode -Gpus @("NVIDIA GeForce RTX 4070") -Nvidia $null -NvidiaSmiFound $true).Mode | Should Be "DriverNeeded" }
  It "forced Gpu without NVIDIA -> Error" { (Resolve-InstallMode -Gpus @("AMD Radeon") -Nvidia $null -NvidiaSmiFound $false -Requested Gpu).Mode | Should Be "Error" }
  It "forced Cpu with NVIDIA -> Cpu" { (Resolve-InstallMode -Gpus @("NVIDIA X") -Nvidia @{Name="X";DriverVersion=[version]"560.0";VramMiB=8192} -NvidiaSmiFound $true -Requested Cpu).Mode | Should Be "Cpu" }
  It "VRAM under 6 GB -> Gpu with a large-v3 warning" {
    $r = Resolve-InstallMode -Gpus @("NVIDIA GTX 1650") -Nvidia @{Name="GTX 1650";DriverVersion=[version]"560.0";VramMiB=4096} -NvidiaSmiFound $true
    $r.Mode | Should Be "Gpu"; ($r.Warnings -join " ") | Should Match "large-v3-turbo"
  }
}
Describe "Merge-DockerEnv" {
  It "keeps the password and unknown keys, switches mode keys, uses forward slashes with spaces/accents" {
    $old = "POSTGRES_PASSWORD=keepme`nCUSTOM=1`nGPU_COMPUTE_TYPE=float16`nALLOWED_MODELS=x"
    $t = Merge-DockerEnv -ExistingText $old -Mode Cpu -ModelsDir "D:\Mis Apps\Martín\models"
    $t | Should Match "(?m)^POSTGRES_PASSWORD=keepme$"; $t | Should Match "(?m)^CUSTOM=1$"
    $t | Should Not Match "GPU_COMPUTE_TYPE"; $t | Should Match "(?m)^ALLOWED_MODELS=tiny,base,small,large-v3-turbo$"
    $t | Should Match "(?m)^MODELS_HOST_DIR=D:/Mis Apps/Martín/models$"; $t | Should Match "(?m)^API_BIND_IP=127.0.0.1$"
  }
  It "generates a 32-char password on first install" { Merge-DockerEnv -ExistingText $null -Mode Gpu -ModelsDir "C:\A\models" | Should Match "(?m)^POSTGRES_PASSWORD=[A-Za-z0-9]{32}$" }
}
Describe "Get-SpaceShortfall" {
  It "adds requirements when both are on C:" { (Get-SpaceShortfall -Mode Gpu -InstallDrive C -FreeGB @{C=50}).NeededGB | Should Be 55 }
  It "checks each drive separately" { (Get-SpaceShortfall -Mode Cpu -InstallDrive D -FreeGB @{C=30;D=5}).Drive | Should Be "D" }
}
Describe "Test-InstallDirCandidate" {
  It "rejects Program Files" { (Test-InstallDirCandidate -Path "C:\Program Files\A2T" -DriveType 3 -IsEmpty $true -HasPreviousInstall $false).Ok | Should Be $false }
  It "rejects network drives" { (Test-InstallDirCandidate -Path "Z:\A2T" -DriveType 4 -IsEmpty $true -HasPreviousInstall $false).Ok | Should Be $false }
  It "accepts a previous install as reinstall" { (Test-InstallDirCandidate -Path "D:\A2T" -DriveType 3 -IsEmpty $false -HasPreviousInstall $true).IsReinstall | Should Be $true }
  It "rejects a non-empty unrelated folder" { (Test-InstallDirCandidate -Path "D:\Fotos" -DriveType 3 -IsEmpty $false -HasPreviousInstall $false).Ok | Should Be $false }
}
Describe "ConvertFrom-NvidiaSmiCsv" {
  It "parses" { (ConvertFrom-NvidiaSmiCsv "NVIDIA GeForce RTX 3060, 560.94, 12288").VramMiB | Should Be 12288 }
  It "returns null on error text" { ConvertFrom-NvidiaSmiCsv "NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver." | Should BeNullOrEmpty }
}
```

- [ ] **Step 2: Correrlos y ver que fallan.** Run: `Invoke-Pester install\tests\Mode.Tests.ps1, install\tests\Detect.Tests.ps1`. Expected: FAIL, porque faltan los módulos.
- [ ] **Step 3: Implementar** los dos módulos con las firmas de Interfaces y los valores de Global Constraints.
- [ ] **Step 4: Correr los tests.** Expected: todo PASS.
- [ ] **Step 5: Commit** `feat(installer): GPU/CPU mode detection, mode profiles, .env merge and folder checks`

---

### Task 3: Estado y reanudación — `State.psm1`

**Files:**
- Create: `install/lib/State.psm1`
- Test: `install/tests/State.Tests.ps1`

**Interfaces:**
- Produces:
  - `Read-InstallState -Path <string>` → `[pscustomobject]` o `$null`.
  - `Save-InstallState -Path <string> -State <pscustomobject>`: escritura atómica, a un `.tmp` y después `Move-Item -Force`, en UTF-8 sin BOM.
  - `New-InstallState -InstallDir -Mode -ModeReason` → objeto con `Version=1; InstallDir; Mode; ModeReason; CompletedStages=@(); UpdatedAt`.
  - `Complete-Stage -State $s -Number <int>` y `Test-StageDone -State $s -Number <int>` → `[bool]`.

- [ ] **Step 1: Escribir los tests que fallan.**
  - Roundtrip en `$TestDrive` con una ruta con espacios y acento.
  - `Complete-Stage` dos veces no duplica.
  - Un archivo corrupto devuelve `$null`: no lanza error.
  - El estado parcial (etapas 1–5) indica que la siguiente es la 6, con `Get-NextStage -State $s` → `6`, que también se agrega a Interfaces.
- [ ] **Step 2: Ver que fallan.** Run: `Invoke-Pester install\tests\State.Tests.ps1`. Expected: FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Ver que pasan.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(installer): resumable install state`

---

### Task 4: Ejecución con log y manejo de fallas — `Runner.psm1`

**Files:**
- Create: `install/lib/Runner.psm1`
- Test: `install/tests/Runner.Tests.ps1`

**Interfaces:**
- Produces:
  - `Start-InstallLog -LogDir <string>` → ruta del log (inicia `Start-Transcript`).
  - `Invoke-Logged -FilePath <string> -ArgumentList <string[]> [-OnLine <scriptblock>] [-Redact <string[]>] [-Environment <hashtable>]` → `@{ ExitCode; Tail=[string[]] }`.
    - Escribe cada línea de stdout y stderr en el log, después de reemplazar cada valor de `-Redact` por `***`.
    - Llama a `OnLine` por cada línea, que es lo que permite leer el avance.
    - Guarda las últimas 20 líneas.
    - Usa `System.Diagnostics.Process` con lectura asíncrona de las dos salidas.
  - `Assert-Success -Result $r -Stage <string> -Command <string>`: si `ExitCode -ne 0`, lanza `InstallStageError`, con Stage, Command, Tail y ExitCode.
  - `Wait-Until -Condition <scriptblock> -TimeoutSeconds <int> -IntervalSeconds <int> -Message <string> [-Clock <scriptblock>] [-Sleep <scriptblock>]` → `[bool]`. El reloj y la espera se pueden inyectar para los tests.
  - `Show-StageFailure -Error $e -LogPath <string>`: escribe en rojo y abre el Explorador con `/select,` sobre el log.

- [ ] **Step 1: Escribir los tests que fallan.**
  - `Invoke-Logged -FilePath cmd.exe -ArgumentList '/c','echo hola & echo secreto & exit 3' -Redact 'secreto'` → `ExitCode` 3, el `Tail` contiene `hola` y **no** contiene `secreto`.
  - `Assert-Success` con `ExitCode` 3 lanza un error cuyo mensaje contiene la etapa y el comando.
  - `Wait-Until` con un reloj simulado que avanza 10 s por llamada y una condición siempre falsa devuelve `$false` después de 300 s, sin dormir de verdad.
  - Si la condición se cumple en la tercera llamada, devuelve `$true`.
- [ ] **Step 2: Ver que fallan.** Run: `Invoke-Pester install\tests\Runner.Tests.ps1`. Expected: FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Ver que pasan.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(installer): logged command runner, failure report and wait helper`

---

### Task 5: Prueba de rendimiento — `Bench.psm1` y su texto

**Files:**
- Create: `install/lib/Bench.psm1`, `install/assets/benchmark-es.txt` (copia de `backend/data/test_samples/sample_long_es.ref.txt`, 179 palabras, UTF-8 sin BOM)
- Test: `install/tests/Bench.Tests.ps1`

**Interfaces:**
- Consumes: `Get-ModeProfile` (Task 2): `BenchmarkArgs`, `BenchmarkModels`, `LongSample`.
- Produces:
  - `New-SpeechSample -TextPath <string> -OutWav <string>` → nombre de la voz usada. Usa `System.Speech`, prefiere una voz `es-*` y escribe un WAV de 16 kHz mono.
  - `New-BenchmarkManifest -Mode <..> -ContainerDir '/bench'` → JSON (`[string]`): lista de `{name, audio, ref_txt}`.
    - Siempre `sample_es_73s` → `/bench/samples/sample_es.wav` y `/bench/samples/sample_es.ref.txt`.
    - En GPU, además, `sample_es_10min` → `/bench/samples/sample_es_10min.wav`, sin `ref_txt`.
  - `Get-BenchmarkCommand -Mode <..> -HasDiarization <bool>` → `[string[]]` de argumentos para `docker compose run --rm -v "<carpeta>\benchmarks:/bench" <worker> ...`:
    - Si `LongSample`, primero `sh -c "ffmpeg -y -stream_loop 7 -i /bench/samples/sample_es.wav -c copy /bench/samples/sample_es_10min.wav && python scripts/benchmark.py ..."`.
    - Después `--manifest /bench/manifest.json --out-dir /bench --report-name <modo>-<fecha>` más `BenchmarkArgs` y `--models` y, si hay diarización, `--diarize`.
  - `ConvertFrom-BenchmarkCsv -Path <string>` → filas `@{ Sample; Model; Seconds; Rtf; VramMiB }`, a partir de las columnas `sample, model, total_inference_seconds, rtf, peak_vram_mb`.
  - `Format-BenchmarkSummary -Rows <..> -Mode <..>` → `[string[]]`: la tabla de consola y las líneas de referencia de la CPU local, "`small` 0,30× · `large-v3-turbo` 0,80× (audio de 73 s, CPU de la PC original)".

- [ ] **Step 1: Escribir los tests que fallan.**
  - El manifiesto de CPU tiene 1 muestra; el de GPU tiene 2, y la segunda no tiene `ref_txt`.
  - El comando de GPU contiene `--device`, `cuda`, `float16`, `large-v3` y `stream_loop`. El de CPU contiene `int8` y `tiny` y **no** contiene `stream_loop`.
  - `--diarize` aparece solo si `HasDiarization`.
  - `ConvertFrom-BenchmarkCsv` sobre el encabezado y la fila de ejemplo de `docs/benchmarks/2026-12-03-cpu-benchmark.csv` devuelve `Model=tiny`, `Rtf=0.1016` y `VramMiB=$null`.
  - `New-SpeechSample` genera un WAV de más de 30 s. Se marca con `-Skip` si `System.Speech` no tiene voces.
- [ ] **Step 2: Ver que fallan.** Run: `Invoke-Pester install\tests\Bench.Tests.ps1`. Expected: FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Ver que pasan.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(installer): benchmark samples, manifest, command and summary`

---

### Task 6: Orquestador `install.ps1` (etapas 1–9, `-DryRun`)

**Files:**
- Create: `install/install.ps1`
- Test: `install/tests/Install.DryRun.Tests.ps1`

**Interfaces:**
- Consumes: todos los módulos de las Tasks 1–5.
- Produces: `install.ps1 [-InstallDir <string>] [-Mode Auto|Gpu|Cpu] [-Resume] [-DryRun] [-Benchmark]`.
  - Códigos de salida: `0` OK, `1` falla de etapa (con log), `2` cancelado por el usuario, `3` verificación previa no superada.

**Comportamiento por etapa** (la lógica pura ya está en los módulos; acá va el IO):
1. **Detección:**
   - `Get-SystemFacts` → `Resolve-InstallMode`. Con `DriverNeeded`: menú de §5.1.2 (abrir la página con el modelo copiado, `Set-Clipboard`; seguir en CPU; salir).
   - Carpeta: `FolderBrowserDialog`, con `Read-Host` como alternativa, y `Test-InstallDirCandidate`. Después `Get-SpaceShortfall` y RAM.
   - Escribe en el log el modo, el motivo y los datos de la detección.
2. **WSL2:** `wsl --status`; si falta, `wsl --install --no-distribution`, y si no, `wsl --update`. Si pide reiniciar, `RunOnce` (`HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce`, valor `Audio2textInstall` = `"<bat>" -Resume`) y reinicio después de una tecla.
3. **Docker Desktop:** si `docker.exe` no está en `C:\Program Files\Docker\Docker\resources\bin`, descarga con `HttpWebRequest` en bloques (para medir bytes y alimentar `Get-RollingRate`) a `%TEMP%`, instala y reinicia si el código de salida es 3010.
4. **Arranque:**
   - Arranca `Docker Desktop.exe` si no responde y espera con `Wait-Until { docker info }` 300 s, con el mensaje "Esperando a Docker…".
   - En GPU, prueba la GPU. Si falla, menú: reintentar, pasar a CPU (actualiza el estado y lo registra en el log) o salir.
5. **Código:** descarga el zip, lo descomprime en `%TEMP%` y reemplaza `<carpeta>\app` conservando `app\docker\.env`. Después `Merge-DockerEnv` y escritura sin BOM.
6. **Imágenes:** `docker compose -f app\docker\docker-compose.yml --env-file app\docker\.env --profile <p> build --progress=plain`, con `OnLine` → `ConvertFrom-BuildKitLine` para la fracción.
7. **Modelos:**
   - Pide el token. Si queda vacío, no hay pyannote.
   - Ejecuta `docker compose ... run --rm -e HF_HUB_OFFLINE=0 -e HF_TOKEN -v "<carpeta>\models:/models" <worker> python scripts/download_models.py --models <DownloadModels>`, y por separado `--models argos --argos-pairs es-en en-es es-pt pt-es`.
   - El token va en `-Environment` y en `-Redact`.
   - El avance se calcula midiendo el tamaño de `<carpeta>\models` cada 2 s contra `ExpectedModelBytes`.
8. **Levantar:**
   - `up -d`, `Wait-Until` sobre `http://127.0.0.1:8000/api/v1/health` (180 s) y `exec -T api python -m app.cli keys create --label instalador`. Se toma la línea `API Key (shown once): ...`, se guarda en `api-key.txt` con `icacls` (solo el usuario actual) y se redacta en el log.
   - Acceso directo `.url` en el escritorio y `Start-Process http://127.0.0.1:8000`.
9. **Benchmark:** `New-SpeechSample` → `New-BenchmarkManifest` → `Get-BenchmarkCommand` → `ConvertFrom-BenchmarkCsv` → `Format-BenchmarkSummary`.

**Fin:** muestra el modo, la URL, la ruta de la key, el resumen de rendimiento y cómo iniciar, detener y desinstalar (`docker compose ... down` y borrar la carpeta). Avisa que hay que cerrar sesión para usar Docker sin elevación (`docker-users`).

**`-Benchmark`:** solo la etapa 9, con el estado existente. **`-DryRun`:** solo la etapa 1, sin selector de carpeta (exige `-InstallDir`); imprime el plan de etapas con los tiempos de referencia y no escribe estado ni registro.

- [ ] **Step 1: Escribir el test que falla** (`Install.DryRun.Tests.ps1`): ejecuta `powershell -NoProfile -File install\install.ps1 -DryRun -InstallDir "$TestDrive\Mis Apps\Martín"` y comprueba lo siguiente.
  - El código de salida es `0`, o `3` si falta espacio en el equipo de CI; en ese caso, la salida contiene "Falta espacio".
  - La salida contiene `Modo: CPU` y "No se encontró una GPU NVIDIA" (esta PC no tiene NVIDIA). Si se ejecuta en una PC con NVIDIA, acepta `Modo: GPU`.
  - La salida contiene las 9 etapas.
  - No se creó `%LOCALAPPDATA%\Audio2text\install-state.json`, porque el test guarda y compara su existencia antes y después.
  - En el registro no existe `RunOnce\Audio2textInstall`.
- [ ] **Step 2: Ver que falla.** Run: `Invoke-Pester install\tests\Install.DryRun.Tests.ps1`. Expected: FAIL, porque falta `install.ps1`.
- [ ] **Step 3: Implementar `install.ps1`** según la lista de comportamiento.
- [ ] **Step 4: Correr todos los tests de Pester y el DryRun a mano.**
  - Run: `Invoke-Pester install\tests`. Expected: todo PASS.
  - Run: `powershell -File install\install.ps1 -DryRun -InstallDir C:\Audio2text-prueba`. Expected: "Modo: CPU" con el motivo y la tabla de etapas.
- [ ] **Step 5: Commit** `feat(installer): install.ps1 orchestrating the 9 stages with dry-run`

---

### Task 7: Lanzador `.bat`, documentación y publicación

**Files:**
- Create: `install/Instalar-Audio2text.bat`, `backend/tests/unit/test_installer_artifacts.py`
- Modify: `docs/deployment.md` (sección "Instalador de Windows"), `README.md` (un párrafo con el enlace)

**Interfaces:**
- Consumes: `install.ps1` (Task 6), su lista de módulos y `assets/benchmark-es.txt`.
- Produces: `Instalar-Audio2text.bat [-Resume] [args...]`.
  - Se eleva con `powershell Start-Process -Verb RunAs`.
  - Si no existe `%~dp0install.ps1`, descarga en `%LOCALAPPDATA%\Audio2text\installer\` los archivos `install.ps1`, `lib\Progress.psm1`, `lib\Mode.psm1`, `lib\Detect.psm1`, `lib\State.psm1`, `lib\Runner.psm1`, `lib\Bench.psm1` y `assets\benchmark-es.txt` desde la URL raw de Global Constraints.
  - Ejecuta con `-ExecutionPolicy Bypass -File` y pasa los argumentos.
  - Si el código de salida no es 0, hace `pause`.

- [ ] **Step 1: Escribir el test de pytest que falla.**
  - Existen el `.bat`, `install.ps1` y los 6 módulos.
  - Cada `lib\*.psm1` que existe está listado en el `.bat`, para que no falte ninguno en la descarga.
  - El `.bat` contiene la URL `raw.githubusercontent.com/mauroac78/audio2texto/master/install/`.
  - Los `.ps1`/`.psm1` empiezan con el BOM UTF-8 (`b"\xef\xbb\xbf"`).
  - `assets/benchmark-es.txt` tiene 179 palabras.
- [ ] **Step 2: Ver que falla.** Run: `backend\.venv\Scripts\python.exe -m pytest -q backend\tests\unit\test_installer_artifacts.py`. Expected: FAIL.
- [ ] **Step 3: Escribir el `.bat` y las secciones de documentación.**
- [ ] **Step 4: Verificación completa.**
  - Run: `backend\.venv\Scripts\python.exe -m pytest -q backend\tests`. Expected: todo PASS.
  - Run: `Invoke-Pester install\tests`. Expected: todo PASS.
  - Run: doble clic en `install\Instalar-Audio2text.bat -DryRun -InstallDir C:\Audio2text-prueba` desde una consola. Expected: pide UAC y muestra "Modo: CPU".
- [ ] **Step 5: Commit** `feat(installer): one-file launcher with self-download, docs`. **Push a `master` solo con autorización del usuario.** Tiene que incluir `2c09912`, porque el instalador baja `master`.
