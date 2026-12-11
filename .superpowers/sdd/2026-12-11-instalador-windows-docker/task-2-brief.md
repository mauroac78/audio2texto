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

