# Detección del modo (GPU o CPU) y configuración de cada modo.
# Funciones puras: reciben los datos ya medidos. Windows PowerShell 5.1.

Set-StrictMode -Version 2.0

# La imagen worker-gpu usa CUDA 12.8 (necesario para las RTX 50 / Blackwell): driver R570 o más nuevo.
$script:MinDriver = [version]'570.0'
# PyTorch para CUDA 12.8 trae código para sm_75 (Turing: RTX 20 / GTX 16) en adelante; las Volta (7.0),
# Pascal (GTX 10, 6.x) y anteriores no pueden usar la imagen de GPU.
$script:MinComputeCapability = [version]'7.5'
$script:LowVramMiB = 6144

# Tamaños aproximados de descarga, para medir el avance de la etapa de modelos.
$script:ModelSizeBytes = @{
  'tiny'                 = 75MB
  'base'                 = 145MB
  'small'                = 484MB
  'medium'               = 1530MB
  'large-v3'             = 3090MB
  'large-v3-turbo'       = 1620MB
  'pyannote-community-1' = 35MB
  'argos'                = 400MB
  'hymt3'                = 3650MB
}

# Carpeta (dentro de models) donde download_models.py deja cada traductor que se baja aparte.
$script:TranslationModelFolder = @{
  'hymt3' = 'translation\hy-mt3-1.8b'
}

function Resolve-InstallMode {
  [CmdletBinding()]
  param(
    [AllowEmptyCollection()][string[]]$Gpus = @(),
    [AllowNull()][object]$Nvidia,
    [bool]$NvidiaSmiFound,
    [ValidateSet('Auto', 'Gpu', 'Cpu')][string]$Requested = 'Auto'
  )
  $warnings = @()
  $hasNvidia = @($Gpus | Where-Object { $_ -match 'NVIDIA' }).Count -gt 0
  $found = if (@($Gpus).Count -gt 0) { ($Gpus -join ', ') } else { 'ninguna' }

  if ($Requested -eq 'Cpu') {
    return @{ Mode = 'Cpu'; Reason = 'Se pidió el modo CPU con -Mode Cpu.'; Warnings = $warnings }
  }
  if (-not $hasNvidia) {
    if ($Requested -eq 'Gpu') {
      return @{ Mode = 'Error'; Reason = "Se pidió el modo GPU, pero no hay una GPU NVIDIA (encontrada: $found)."; Warnings = $warnings }
    }
    return @{ Mode = 'Cpu'; Reason = "No se encontró una GPU NVIDIA (encontrada: $found). Se instala para CPU."; Warnings = $warnings }
  }
  # La generación va antes que el driver: con una placa vieja, actualizar el driver no ayuda.
  $cap = $null
  if ($Nvidia -and $Nvidia.ContainsKey('ComputeCapability')) { $cap = $Nvidia.ComputeCapability }
  if ($cap -and $cap -lt $script:MinComputeCapability) {
    $old = "La placa $($Nvidia.Name) (compute capability $cap) es anterior a las que puede usar la imagen de GPU, que necesita $($script:MinComputeCapability) o más (desde las RTX 20 y GTX 16)."
    if ($Requested -eq 'Gpu') {
      return @{ Mode = 'Error'; Reason = "Se pidió el modo GPU, pero no se puede usar: $old"; Warnings = $warnings }
    }
    return @{ Mode = 'Cpu'; Reason = "$old Se instala para CPU."; Warnings = $warnings }
  }
  if ($null -eq $Nvidia) {
    $why =if ($NvidiaSmiFound) { 'nvidia-smi no pudo comunicarse con el driver (puede estar dañado)' } else { 'el driver de NVIDIA no está instalado' }
    return @{ Mode = 'DriverNeeded'; Reason = "Hay una placa NVIDIA ($found), pero $why. Se necesita el driver $($script:MinDriver.Major) o más nuevo."; Warnings = $warnings }
  }
  if ($Nvidia.DriverVersion -lt $script:MinDriver) {
    return @{ Mode = 'DriverNeeded'; Reason = "El driver de NVIDIA de $($Nvidia.Name) es $($Nvidia.DriverVersion); se necesita $($script:MinDriver.Major) o más nuevo."; Warnings = $warnings }
  }
  if ($Nvidia.VramMiB -lt $script:LowVramMiB) {
    $gb = [math]::Round($Nvidia.VramMiB / 1024, 1)
    $warnings += "La GPU tiene $gb GB de VRAM: large-v3 puede quedarse sin memoria; conviene usar large-v3-turbo."
  }
  # nvidia-smi ya suele incluir la marca en el nombre ("NVIDIA GeForce RTX 3060").
  $board = if ($Nvidia.Name -match '^NVIDIA\b') { $Nvidia.Name } else { "NVIDIA $($Nvidia.Name)" }
  $reason = "GPU $board, driver $($Nvidia.DriverVersion), $([math]::Round($Nvidia.VramMiB / 1024, 1)) GB de VRAM."
  if ($Requested -eq 'Gpu') { $reason = "Se pidió el modo GPU. $reason" }
  return @{ Mode = 'Gpu'; Reason = $reason; Warnings = $warnings }
}

function Get-ModeProfile {
  [CmdletBinding()]
  param([Parameter(Mandatory)][ValidateSet('Gpu', 'Cpu')][string]$Mode)
  if ($Mode -eq 'Gpu') {
    $p = @{
      ComposeProfile   = 'gpu'
      WorkerService    = 'worker-gpu'
      AllowedModels    = 'tiny,base,small,medium,large-v3,large-v3-turbo'
      DefaultModel     = 'large-v3-turbo'
      DownloadModels   = @('small', 'medium', 'large-v3', 'large-v3-turbo')
      MinFreeGBInstall = 20
      MinFreeGBSystem  = 35
      MinRamGB         = 16
      BenchmarkArgs    = @('--device', 'cuda', '--compute-type', 'float16')
      BenchmarkModels  = @('small', 'medium', 'large-v3-turbo', 'large-v3')
      LongSample       = $true
      # Traductor de mejor calidad (Hy-MT3 1.8B, ~4 GB de VRAM); Argos queda para elegir en cada transcripción.
      TranslationModels = @('hymt3')
      ModeEnv          = [ordered]@{ GPU_COMPUTE_TYPE = 'float16'; TRANSLATOR_BACKEND = 'hymt3' }
    }
  }
  else {
    $p = @{
      ComposeProfile   = 'cpu'
      WorkerService    = 'worker-cpu'
      AllowedModels    = 'tiny,base,small,large-v3-turbo'
      DefaultModel     = 'small'
      DownloadModels   = @('tiny', 'base', 'small', 'large-v3-turbo')
      MinFreeGBInstall = 10
      MinFreeGBSystem  = 20
      MinRamGB         = 8
      BenchmarkArgs    = @('--device', 'cpu', '--compute-type', 'int8')
      BenchmarkModels  = @('tiny', 'base', 'small', 'large-v3-turbo')
      LongSample       = $false
      # Hy-MT3 en CPU tarda demasiado: se traduce con Argos.
      TranslationModels = @()
      ModeEnv          = [ordered]@{}
    }
  }
  $p.ModelSizeBytes = $script:ModelSizeBytes.Clone()
  $total = [long]0
  foreach ($m in ($p.DownloadModels + @('pyannote-community-1', 'argos') + $p.TranslationModels)) { $total += $script:ModelSizeBytes[$m] }
  $p.ExpectedModelBytes = $total
  return $p
}

function New-RandomPassword {
  param([int]$Length = 32)
  $chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'.ToCharArray()
  $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
  $bytes = New-Object byte[] $Length
  $rng.GetBytes($bytes)
  $rng.Dispose()
  return -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
}

function Merge-DockerEnv {
  [CmdletBinding()]
  param(
    [AllowNull()][AllowEmptyString()][string]$ExistingText,
    [Parameter(Mandatory)][ValidateSet('Gpu', 'Cpu')][string]$Mode,
    [Parameter(Mandatory)][string]$ModelsDir,
    [string]$DataDir,
    [string]$NewPassword
  )
  $prof = Get-ModeProfile -Mode $Mode
  $managed = [ordered]@{
    MODELS_HOST_DIR           = ($ModelsDir -replace '\\', '/')
  }
  # Trabajos procesados en la carpeta elegida (bind mount de /data) en vez del volumen app_data.
  if ($DataDir) { $managed['DATA_HOST_DIR'] = ($DataDir -replace '\\', '/') }
  $common = [ordered]@{
    ALLOWED_MODELS            = $prof.AllowedModels
    DEFAULT_WHISPER_MODEL     = $prof.DefaultModel
    DEFAULT_DIARIZATION_MODEL = 'pyannote-community-1'
    KEEP_PLAYBACK_AUDIO       = 'true'
    EXTRACT_VIDEO_FRAMES      = 'true'
    API_BIND_IP               = '127.0.0.1'
  }
  foreach ($k in $common.Keys) { $managed[$k] = $common[$k] }
  foreach ($k in $prof.ModeEnv.Keys) { $managed[$k] = $prof.ModeEnv[$k] }
  # Claves que pertenecen a un modo: se quitan si el modo actual no las usa.
  $modeOnly = @('GPU_COMPUTE_TYPE', 'TRANSLATOR_BACKEND')

  $lines = New-Object System.Collections.Generic.List[string]
  $seen = @{}
  $hasPassword = $false
  if ($ExistingText) {
    foreach ($raw in ($ExistingText -split "`r?`n")) {
      $m = [regex]::Match($raw, '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=')
      if (-not $m.Success) {
        if ($raw.Trim() -ne '') { $lines.Add($raw) }
        continue
      }
      $key = $m.Groups[1].Value
      if ($key -eq 'POSTGRES_PASSWORD') { $hasPassword = $true }
      if ($managed.Contains($key)) {
        if (-not $seen.ContainsKey($key)) { $lines.Add("$key=$($managed[$key])"); $seen[$key] = $true }
        continue
      }
      if ($modeOnly -contains $key) { continue }
      $lines.Add($raw)
    }
  }
  if (-not $hasPassword) {
    $pw = if ($NewPassword) { $NewPassword } else { New-RandomPassword -Length 32 }
    $lines.Insert(0, "POSTGRES_PASSWORD=$pw")
  }
  foreach ($k in $managed.Keys) {
    if (-not $seen.ContainsKey($k)) { $lines.Add("$k=$($managed[$k])") }
  }
  return (($lines -join "`n") + "`n")
}

function Test-InstallDirCandidate {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)][int]$DriveType,
    [Parameter(Mandatory)][bool]$IsEmpty,
    [Parameter(Mandatory)][bool]$HasPreviousInstall
  )
  $fail = { param($why) @{ Ok = $false; Reason = $why; IsReinstall = $false } }
  if ($Path -notmatch '^[A-Za-z]:\\') { return (& $fail 'La ruta tiene que ser completa, por ejemplo C:\Audio2text.') }
  if ($DriveType -ne 3) { return (& $fail 'La carpeta tiene que estar en un disco local (no de red ni extraíble).') }
  $norm = $Path.TrimEnd('\')
  if ($norm -match '^[A-Za-z]:$') { return (& $fail 'Elegí una carpeta, no la raíz del disco.') }
  $forbidden = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:windir) | Where-Object { $_ }
  $forbiddenPatterns = @('^[A-Za-z]:\\Program Files( \(x86\))?(\\|$)', '^[A-Za-z]:\\Windows(\\|$)')
  foreach ($f in $forbidden) {
    if ($norm -ieq $f -or $norm.StartsWith($f.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
      return (& $fail 'No se puede instalar dentro de Program Files ni de Windows.')
    }
  }
  foreach ($pat in $forbiddenPatterns) {
    if ($norm -match $pat) { return (& $fail 'No se puede instalar dentro de Program Files ni de Windows.') }
  }
  if ($HasPreviousInstall) { return @{ Ok = $true; Reason = 'Hay una instalación anterior de Audio2text.'; IsReinstall = $true } }
  if (-not $IsEmpty) { return (& $fail 'La carpeta tiene que estar vacía o ser una instalación anterior de Audio2text.') }
  return @{ Ok = $true; Reason = ''; IsReinstall = $false }
}

function Get-SpaceShortfall {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][ValidateSet('Gpu', 'Cpu')][string]$Mode,
    [Parameter(Mandatory)][string]$InstallDrive,
    [Parameter(Mandatory)][hashtable]$FreeGB
  )
  $p = Get-ModeProfile -Mode $Mode
  $drive = $InstallDrive.Substring(0, 1).ToUpper()
  $need = @{}
  $need[$drive] = $p.MinFreeGBInstall
  if ($need.ContainsKey('C')) { $need['C'] += $p.MinFreeGBSystem } else { $need['C'] = $p.MinFreeGBSystem }
  $out = @()
  foreach ($d in ($need.Keys | Sort-Object)) {
    $free = 0
    if ($FreeGB.ContainsKey($d)) { $free = $FreeGB[$d] }
    if ($free -lt $need[$d]) { $out += @{ Drive = $d; NeededGB = $need[$d]; FreeGB = $free } }
  }
  return $out
}

function Get-MissingTranslationModels {
  # Traductores del modo que todavía no están en la carpeta de modelos (por ejemplo, si falló la descarga).
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$ModelsDir, [Parameter(Mandatory)][ValidateSet('Gpu', 'Cpu')][string]$Mode)
  $missing = @()
  foreach ($m in @((Get-ModeProfile -Mode $Mode).TranslationModels)) {
    $dir = Join-Path $ModelsDir $script:TranslationModelFolder[$m]
    # Hugging Face mueve los pesos a la carpeta solo cuando terminan de bajar: sin ellos, la descarga se cortó
    $present = (Test-Path -LiteralPath (Join-Path $dir 'config.json')) -and (@(Get-ChildItem -LiteralPath $dir -Filter '*.safetensors' -File -ErrorAction SilentlyContinue).Count -gt 0)
    if (-not $present) { $missing += $m }
  }
  return $missing
}

Export-ModuleMember -Function Resolve-InstallMode, Get-ModeProfile, Merge-DockerEnv, Get-MissingTranslationModels, Test-InstallDirCandidate, Get-SpaceShortfall, New-RandomPassword
