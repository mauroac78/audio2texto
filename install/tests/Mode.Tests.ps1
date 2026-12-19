Import-Module "$PSScriptRoot\..\lib\Mode.psm1" -Force

function New-Nvidia([string]$Name, [string]$Driver, [int]$Vram, [string]$Cap = '') {
  $cc = if ($Cap) { [version]$Cap } else { $null }
  @{ Name = $Name; DriverVersion = [version]$Driver; VramMiB = $Vram; ComputeCapability = $cc }
}

Describe "Resolve-InstallMode" {
  It "no adapters -> Cpu" {
    $r = Resolve-InstallMode -Gpus @() -Nvidia $null -NvidiaSmiFound $false
    $r.Mode | Should Be "Cpu"
    $r.Reason | Should Match "No se encontró una GPU NVIDIA"
  }
  It "no NVIDIA -> Cpu with the found adapters in the reason" {
    $r = Resolve-InstallMode -Gpus @("Intel(R) UHD Graphics") -Nvidia $null -NvidiaSmiFound $false
    $r.Mode | Should Be "Cpu"
    $r.Reason | Should Match "Intel"
  }
  It "AMD -> Cpu" {
    (Resolve-InstallMode -Gpus @("AMD Radeon RX 6600") -Nvidia $null -NvidiaSmiFound $false).Mode | Should Be "Cpu"
  }
  It "driver 575 -> Gpu" {
    (Resolve-InstallMode -Gpus @("NVIDIA GeForce RTX 3060") -Nvidia (New-Nvidia "RTX 3060" "575.51" 12288) -NvidiaSmiFound $true).Mode | Should Be "Gpu"
  }
  It "driver 560 -> DriverNeeded (the GPU image uses CUDA 12.8, which needs 570+)" {
    $r = Resolve-InstallMode -Gpus @("NVIDIA GeForce RTX 3060") -Nvidia (New-Nvidia "RTX 3060" "560.94" 12288) -NvidiaSmiFound $true
    $r.Mode | Should Be "DriverNeeded"
    $r.Reason | Should Match "570"
  }
  It "driver 531 -> DriverNeeded" {
    $r = Resolve-InstallMode -Gpus @("NVIDIA GeForce GTX 1070") -Nvidia (New-Nvidia "GTX 1070" "531.79" 8192) -NvidiaSmiFound $true
    $r.Mode | Should Be "DriverNeeded"
    $r.Reason | Should Match "531"
  }
  It "no nvidia-smi -> DriverNeeded" {
    (Resolve-InstallMode -Gpus @("NVIDIA GeForce RTX 4070") -Nvidia $null -NvidiaSmiFound $false).Mode | Should Be "DriverNeeded"
  }
  It "nvidia-smi present but unreadable -> DriverNeeded" {
    (Resolve-InstallMode -Gpus @("NVIDIA GeForce RTX 4070") -Nvidia $null -NvidiaSmiFound $true).Mode | Should Be "DriverNeeded"
  }
  It "forced Gpu without NVIDIA -> Error" {
    (Resolve-InstallMode -Gpus @("AMD Radeon") -Nvidia $null -NvidiaSmiFound $false -Requested Gpu).Mode | Should Be "Error"
  }
  It "forced Cpu with NVIDIA -> Cpu" {
    (Resolve-InstallMode -Gpus @("NVIDIA X") -Nvidia (New-Nvidia "X" "575.0" 8192) -NvidiaSmiFound $true -Requested Cpu).Mode | Should Be "Cpu"
  }
  It "VRAM under 6 GB -> Gpu with a large-v3 warning" {
    $r = Resolve-InstallMode -Gpus @("NVIDIA GTX 1650") -Nvidia (New-Nvidia "GTX 1650" "575.0" 4096) -NvidiaSmiFound $true
    $r.Mode | Should Be "Gpu"
    ($r.Warnings -join " ") | Should Match "large-v3-turbo"
  }
  It "Pascal card (6.1) with a new driver -> Cpu: the GPU image starts at Turing (7.5)" {
    $r = Resolve-InstallMode -Gpus @("NVIDIA GeForce GTX 1060 6GB") -Nvidia (New-Nvidia "NVIDIA GeForce GTX 1060 6GB" "575.51" 6144 "6.1") -NvidiaSmiFound $true
    $r.Mode | Should Be "Cpu"
    $r.Reason | Should Match "GTX 1060"
    $r.Reason | Should Match "6\.1"
    $r.Reason | Should Match "7\.5"
  }
  It "Pascal card with an old driver -> Cpu, not DriverNeeded (a new driver would not help)" {
    $r = Resolve-InstallMode -Gpus @("NVIDIA GeForce GTX 1070") -Nvidia (New-Nvidia "GTX 1070" "531.79" 8192 "6.1") -NvidiaSmiFound $true
    $r.Mode | Should Be "Cpu"
  }
  It "Volta card (7.0) -> Cpu" {
    (Resolve-InstallMode -Gpus @("NVIDIA TITAN V") -Nvidia (New-Nvidia "NVIDIA TITAN V" "575.51" 12288 "7.0") -NvidiaSmiFound $true).Mode | Should Be "Cpu"
  }
  It "Turing card (7.5) -> Gpu" {
    (Resolve-InstallMode -Gpus @("NVIDIA GeForce GTX 1650") -Nvidia (New-Nvidia "GTX 1650" "575.51" 4096 "7.5") -NvidiaSmiFound $true).Mode | Should Be "Gpu"
  }
  It "Blackwell card (12.0) -> Gpu" {
    (Resolve-InstallMode -Gpus @("NVIDIA GeForce RTX 5080 Laptop GPU") -Nvidia (New-Nvidia "NVIDIA GeForce RTX 5080 Laptop GPU" "621.47" 16303 "12.0") -NvidiaSmiFound $true).Mode | Should Be "Gpu"
  }
  It "unknown compute capability -> decided by the driver, as before" {
    (Resolve-InstallMode -Gpus @("NVIDIA GeForce RTX 3060") -Nvidia (New-Nvidia "RTX 3060" "575.51" 12288) -NvidiaSmiFound $true).Mode | Should Be "Gpu"
  }
  It "forced Gpu with a Pascal card -> Error" {
    $r = Resolve-InstallMode -Gpus @("NVIDIA GeForce GTX 1060") -Nvidia (New-Nvidia "GTX 1060" "575.51" 6144 "6.1") -NvidiaSmiFound $true -Requested Gpu
    $r.Mode | Should Be "Error"
    $r.Reason | Should Match "7\.5"
  }
  It "enough VRAM -> no warnings" {
    $r = Resolve-InstallMode -Gpus @("NVIDIA RTX 3060") -Nvidia (New-Nvidia "RTX 3060" "575.0" 12288) -NvidiaSmiFound $true
    @($r.Warnings).Count | Should Be 0
  }
}

Describe "Get-ModeProfile" {
  It "GPU profile" {
    $p = Get-ModeProfile -Mode Gpu
    $p.ComposeProfile | Should Be "gpu"
    $p.WorkerService | Should Be "worker-gpu"
    $p.AllowedModels | Should Be "tiny,base,small,medium,large-v3,large-v3-turbo"
    $p.DefaultModel | Should Be "large-v3-turbo"
    ($p.DownloadModels -join " ") | Should Be "small medium large-v3 large-v3-turbo"
    ($p.BenchmarkModels -join " ") | Should Be "small medium large-v3-turbo large-v3"
    ($p.BenchmarkArgs -join " ") | Should Be "--device cuda --compute-type float16"
    $p.LongSample | Should Be $true
    $p.MinFreeGBInstall | Should Be 20
    $p.MinFreeGBSystem | Should Be 35
    $p.MinRamGB | Should Be 16
  }
  It "CPU profile" {
    $p = Get-ModeProfile -Mode Cpu
    $p.ComposeProfile | Should Be "cpu"
    $p.WorkerService | Should Be "worker-cpu"
    $p.AllowedModels | Should Be "tiny,base,small,large-v3-turbo"
    $p.DefaultModel | Should Be "small"
    ($p.DownloadModels -join " ") | Should Be "tiny base small large-v3-turbo"
    ($p.BenchmarkModels -join " ") | Should Be "tiny base small large-v3-turbo"
    ($p.BenchmarkArgs -join " ") | Should Be "--device cpu --compute-type int8"
    $p.LongSample | Should Be $false
    $p.MinFreeGBInstall | Should Be 10
    $p.MinFreeGBSystem | Should Be 20
    $p.MinRamGB | Should Be 8
  }
  It "expected bytes add up whisper models, pyannote and argos" {
    (Get-ModeProfile -Mode Cpu).ExpectedModelBytes | Should Be ((75 + 145 + 484 + 1620 + 35 + 400) * 1MB)
  }
  It "GPU also downloads Hy-MT3 and makes it the default translator; CPU stays on Argos" {
    $gpu = Get-ModeProfile -Mode Gpu
    ($gpu.TranslationModels -join " ") | Should Be "hymt3"
    $gpu.ModeEnv['TRANSLATOR_BACKEND'] | Should Be "hymt3"
    $gpu.ExpectedModelBytes | Should Be ((484 + 1530 + 3090 + 1620 + 35 + 400 + 3650) * 1MB)
    $cpu = Get-ModeProfile -Mode Cpu
    @($cpu.TranslationModels).Count | Should Be 0
    $cpu.ModeEnv.Contains('TRANSLATOR_BACKEND') | Should Be $false
  }
}

Describe "Get-MissingTranslationModels" {
  It "lists Hy-MT3 for GPU until its folder has files, and nothing for CPU" {
    $models = Join-Path $TestDrive 'models-tr'
    (@(Get-MissingTranslationModels -ModelsDir $models -Mode Gpu) -join " ") | Should Be "hymt3"
    @(Get-MissingTranslationModels -ModelsDir $models -Mode Cpu).Count | Should Be 0
    $dir = Join-Path $models 'translation\hy-mt3-1.8b'
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    (@(Get-MissingTranslationModels -ModelsDir $models -Mode Gpu) -join " ") | Should Be "hymt3"
    Set-Content -LiteralPath (Join-Path $dir 'config.json') -Value '{}'
    # Cut download: config but no weights yet
    (@(Get-MissingTranslationModels -ModelsDir $models -Mode Gpu) -join " ") | Should Be "hymt3"
    Set-Content -LiteralPath (Join-Path $dir 'model.safetensors') -Value 'weights'
    @(Get-MissingTranslationModels -ModelsDir $models -Mode Gpu).Count | Should Be 0
  }
}

Describe "Merge-DockerEnv" {
  It "keeps the password and unknown keys, switches mode keys, uses forward slashes with spaces/accents" {
    $old = "POSTGRES_PASSWORD=keepme`nCUSTOM=1`nGPU_COMPUTE_TYPE=float16`nTRANSLATOR_BACKEND=hymt3`nALLOWED_MODELS=x"
    $t = Merge-DockerEnv -ExistingText $old -Mode Cpu -ModelsDir "D:\Mis Apps\Martín\models"
    $t | Should Match "(?m)^POSTGRES_PASSWORD=keepme$"
    $t | Should Match "(?m)^CUSTOM=1$"
    $t | Should Not Match "GPU_COMPUTE_TYPE"
    $t | Should Not Match "TRANSLATOR_BACKEND"
    $t | Should Match "(?m)^ALLOWED_MODELS=tiny,base,small,large-v3-turbo$"
    $t | Should Match "(?m)^DEFAULT_WHISPER_MODEL=small$"
    $t | Should Match "(?m)^MODELS_HOST_DIR=D:/Mis Apps/Martín/models$"
    $t | Should Match "(?m)^API_BIND_IP=127.0.0.1$"
  }
  It "keeps the summaries key across updates, in both modes" {
    foreach ($mode in "Cpu", "Gpu") {
      $t = Merge-DockerEnv -ExistingText "POSTGRES_PASSWORD=x`nDEEPSEEK_API_KEY=sk-prueba" -Mode $mode -ModelsDir "C:\A\models"
      $t | Should Match "(?m)^DEEPSEEK_API_KEY=sk-prueba$"
    }
  }
  It "writes the GPU keys and common keys" {
    $t = Merge-DockerEnv -ExistingText $null -Mode Gpu -ModelsDir "C:\A\models"
    $t | Should Match "(?m)^GPU_COMPUTE_TYPE=float16$"
    $t | Should Match "(?m)^TRANSLATOR_BACKEND=hymt3$"
    $t | Should Match "(?m)^DEFAULT_WHISPER_MODEL=large-v3-turbo$"
    $t | Should Match "(?m)^DEFAULT_DIARIZATION_MODEL=pyannote-community-1$"
    $t | Should Match "(?m)^KEEP_PLAYBACK_AUDIO=true$"
    $t | Should Match "(?m)^EXTRACT_VIDEO_FRAMES=true$"
  }
  It "generates a 32-char password on first install" {
    Merge-DockerEnv -ExistingText $null -Mode Gpu -ModelsDir "C:\A\models" | Should Match "(?m)^POSTGRES_PASSWORD=[A-Za-z0-9]{32}$"
  }
  It "writes DATA_HOST_DIR with forward slashes when a data folder is given" {
    $t = Merge-DockerEnv -ExistingText $null -Mode Cpu -ModelsDir "D:\Mis Apps\Martín\models" -DataDir "D:\Mis Apps\Martín\data"
    $t | Should Match "(?m)^DATA_HOST_DIR=D:/Mis Apps/Martín/data$"
  }
  It "leaves DATA_HOST_DIR alone when no data folder is given" {
    $t = Merge-DockerEnv -ExistingText "POSTGRES_PASSWORD=x`nDATA_HOST_DIR=E:/datos" -Mode Cpu -ModelsDir "C:\A\models"
    $t | Should Match "(?m)^DATA_HOST_DIR=E:/datos$"
    (Merge-DockerEnv -ExistingText $null -Mode Cpu -ModelsDir "C:\A\models") | Should Not Match "DATA_HOST_DIR"
  }
  It "does not duplicate keys when merged twice" {
    $once = Merge-DockerEnv -ExistingText $null -Mode Gpu -ModelsDir "C:\A\models"
    $twice = Merge-DockerEnv -ExistingText $once -Mode Gpu -ModelsDir "C:\A\models"
    ([regex]::Matches($twice, "(?m)^ALLOWED_MODELS=")).Count | Should Be 1
    $twice | Should Be $once
  }
}

Describe "Get-SpaceShortfall" {
  It "adds requirements when both are on C:" {
    (Get-SpaceShortfall -Mode Gpu -InstallDrive C -FreeGB @{ C = 50 }).NeededGB | Should Be 55
  }
  It "checks each drive separately" {
    $r = @(Get-SpaceShortfall -Mode Cpu -InstallDrive D -FreeGB @{ C = 30; D = 5 })
    $r.Count | Should Be 1
    $r[0].Drive | Should Be "D"
    $r[0].NeededGB | Should Be 10
  }
  It "returns nothing when there is enough space" {
    @(Get-SpaceShortfall -Mode Gpu -InstallDrive D -FreeGB @{ C = 40; D = 25 }).Count | Should Be 0
  }
}

Describe "Test-InstallDirCandidate" {
  It "rejects Program Files" {
    (Test-InstallDirCandidate -Path "C:\Program Files\A2T" -DriveType 3 -IsEmpty $true -HasPreviousInstall $false).Ok | Should Be $false
  }
  It "rejects Windows" {
    (Test-InstallDirCandidate -Path "C:\Windows\A2T" -DriveType 3 -IsEmpty $true -HasPreviousInstall $false).Ok | Should Be $false
  }
  It "rejects network drives" {
    (Test-InstallDirCandidate -Path "Z:\A2T" -DriveType 4 -IsEmpty $true -HasPreviousInstall $false).Ok | Should Be $false
  }
  It "rejects removable drives" {
    (Test-InstallDirCandidate -Path "E:\A2T" -DriveType 2 -IsEmpty $true -HasPreviousInstall $false).Ok | Should Be $false
  }
  It "accepts an empty local folder with spaces and accents" {
    $r = Test-InstallDirCandidate -Path "D:\Mis Apps\Martín" -DriveType 3 -IsEmpty $true -HasPreviousInstall $false
    $r.Ok | Should Be $true
    $r.IsReinstall | Should Be $false
  }
  It "accepts a previous install as reinstall" {
    (Test-InstallDirCandidate -Path "D:\A2T" -DriveType 3 -IsEmpty $false -HasPreviousInstall $true).IsReinstall | Should Be $true
  }
  It "rejects a non-empty unrelated folder" {
    $r = Test-InstallDirCandidate -Path "D:\Fotos" -DriveType 3 -IsEmpty $false -HasPreviousInstall $false
    $r.Ok | Should Be $false
    $r.Reason | Should Match "vacía"
  }
}
