# Lectura del sistema: placas de video, nvidia-smi, RAM, Windows y discos.
# ConvertFrom-NvidiaSmiCsv es pura; Get-SystemFacts hace IO. Windows PowerShell 5.1.

Set-StrictMode -Version 2.0

function ConvertFrom-NvidiaSmiCsv {
  [CmdletBinding()]
  param([Parameter(Position = 0)][AllowEmptyString()][AllowNull()][string]$Text)
  if (-not $Text) { return $null }
  # name, driver_version, memory.total[, compute_cap]. compute_cap puede faltar (no se pidió) o ser [N/A].
  foreach ($line in ($Text -split "`r?`n")) {
    $m = [regex]::Match($line, '^\s*([^,]+?)\s*,\s*(\d+(?:\.\d+)+)\s*,\s*(\d+)\s*(?:,\s*([^,]*?)\s*)?$')
    if ($m.Success) {
      $cap = $null
      $capText = $m.Groups[4].Value
      if ($capText -match '^\d+\.\d+$') { $cap = [version]$capText }
      return @{
        Name              = $m.Groups[1].Value
        DriverVersion     = [version]$m.Groups[2].Value
        VramMiB           = [int]$m.Groups[3].Value
        ComputeCapability = $cap
      }
    }
  }
  return $null
}

function Get-NvidiaSmiPath {
  $cmd = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidate = Join-Path $env:windir 'System32\nvidia-smi.exe'
  if (Test-Path -LiteralPath $candidate) { return $candidate }
  return $null
}

function Get-SystemFacts {
  [CmdletBinding()]
  param()
  $gpus = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object { $_.Name } | Where-Object { $_ })
  $smi = Get-NvidiaSmiPath
  $smiText = ''
  $nvidia = $null
  if ($smi) {
    try {
      # compute_cap dice la generación de la placa. Los drivers viejos no conocen ese campo y fallan
      # con toda la consulta: entonces se repite sin él.
      $smiText = (& $smi --query-gpu=name,driver_version,memory.total,compute_cap --format=csv,noheader,nounits 2>&1 | Out-String)
      $nvidia = ConvertFrom-NvidiaSmiCsv $smiText
      if (-not $nvidia) {
        $smiText = (& $smi --query-gpu=name,driver_version,memory.total --format=csv,noheader,nounits 2>&1 | Out-String)
        $nvidia = ConvertFrom-NvidiaSmiCsv $smiText
      }
    }
    catch { $smiText = $_.Exception.Message }
  }
  $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
  $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
  $free = @{}
  $types = @{}
  Get-CimInstance Win32_LogicalDisk -ErrorAction SilentlyContinue | ForEach-Object {
    $letter = $_.DeviceID.Substring(0, 1).ToUpper()
    $types[$letter] = [int]$_.DriveType
    if ($_.FreeSpace) { $free[$letter] = [math]::Floor($_.FreeSpace / 1GB) }
  }
  return @{
    Gpus           = $gpus
    Nvidia         = $nvidia
    NvidiaSmiFound = [bool]$smi
    NvidiaSmiText  = $smiText.Trim()
    RamGB          = if ($cs) { [math]::Round($cs.TotalPhysicalMemory / 1GB, 1) } else { 0 }
    WindowsBuild   = if ($os) { [int]$os.BuildNumber } else { 0 }
    WindowsCaption = if ($os) { $os.Caption } else { '' }
    Is64Bit        = [Environment]::Is64BitOperatingSystem
    FreeGB         = $free
    DriveTypes     = $types
  }
}

function ConvertFrom-WslVersionText {
  # Salida de "wsl --version" (cualquier idioma): la primera línea con un número de versión es la de WSL.
  # El wsl.exe de Windows sin actualizar no conoce --version: devuelve $null.
  [CmdletBinding()]
  param([Parameter(Position = 0)][AllowEmptyString()][AllowNull()][string]$Text)
  if (-not $Text) { return $null }
  foreach ($line in (($Text -replace "`0", '') -split "`r?`n")) {
    $m = [regex]::Match($line, 'WSL\D*?(\d+\.\d+\.\d+(?:\.\d+)?)')
    if ($m.Success) { return [version]$m.Groups[1].Value }
  }
  return $null
}

function Get-WslVersion {
  $wsl = Join-Path $env:windir 'System32\wsl.exe'
  if (-not (Test-Path -LiteralPath $wsl)) { return $null }
  $old = $env:WSL_UTF8
  $oldPref = $ErrorActionPreference
  try {
    $env:WSL_UTF8 = '1'
    $ErrorActionPreference = 'Continue'
    return (ConvertFrom-WslVersionText ((& $wsl --version 2>&1) | Out-String))
  }
  catch { return $null }
  finally { $env:WSL_UTF8 = $old; $ErrorActionPreference = $oldPref }
}

function Find-DockerDesktop {
  # Devuelve la primera instalación de Docker Desktop que tenga docker.exe, o $null.
  # Docker Desktop puede estar en Program Files (instalación para todos) o en
  # %LOCALAPPDATA%\Programs\DockerDesktop (instalación por usuario).
  [CmdletBinding()]
  param(
    [AllowEmptyCollection()][AllowNull()][string[]]$Candidates = @(),
    [scriptblock]$PathExists = { param($p) Test-Path -LiteralPath $p }
  )
  foreach ($dir in $Candidates) {
    if (-not $dir) { continue }
    $dir = $dir.TrimEnd('\')
    # [IO.Path]::Combine no exige que la unidad exista (Join-Path sí, en PS 5.1).
    $resources = [IO.Path]::Combine($dir, 'resources', 'bin')
    $bin = [IO.Path]::Combine($resources, 'docker.exe')
    if (& $PathExists $bin) {
      return @{ Dir = $dir; Bin = $bin; Resources = $resources; DesktopExe = [IO.Path]::Combine($dir, 'Docker Desktop.exe') }
    }
  }
  return $null
}

function Get-DockerDesktopCandidates {
  # Lugares donde puede estar Docker Desktop, en orden de preferencia.
  $list = New-Object System.Collections.Generic.List[string]
  $list.Add((Join-Path $env:ProgramFiles 'Docker\Docker'))
  if ($env:LOCALAPPDATA) { $list.Add((Join-Path $env:LOCALAPPDATA 'Programs\DockerDesktop')) }
  $keys = @(
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  foreach ($k in $keys) {
    Get-ItemProperty -Path $k -ErrorAction SilentlyContinue |
      Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -eq 'Docker Desktop' -and $_.PSObject.Properties['InstallLocation'] -and $_.InstallLocation } |
      ForEach-Object { $list.Add(([string]$_.InstallLocation).TrimEnd('\')) }
  }
  return @($list | Select-Object -Unique)
}

$script:HfModelPage = 'https://huggingface.co/pyannote/speaker-diarization-community-1'

function Test-HfTokenFormat {
  # Devuelve $null si el texto parece un token de Hugging Face, o el motivo si no.
  # El mensaje nunca incluye el token.
  [CmdletBinding()]
  param([AllowEmptyString()][string]$Token)
  if ($Token -match '[\x00-\x1F\x7F]') {
    # En la consola de Windows PowerShell, Ctrl+V en un pedido oculto llega como el carácter 0x16.
    return 'Llegó un carácter de control en lugar del token: en esta ventana Ctrl+V no pega. Pegá el token con clic derecho.'
  }
  if ($Token -match '\s') { return 'El token tiene un espacio en el medio: copialo de nuevo, sin espacios.' }
  if (-not $Token.StartsWith('hf_')) { return 'Los tokens de Hugging Face empiezan con hf_. Revisá que hayas copiado el token completo.' }
  if ($Token.Length -lt 30) {
    return "El token es demasiado corto ($($Token.Length) caracteres; suelen tener 37). Puede que se haya pegado solo una parte."
  }
  if ($Token -notmatch '^hf_[A-Za-z0-9]+$') { return 'El token tiene caracteres que un token de Hugging Face no lleva. Copialo de nuevo.' }
  return $null
}

function Get-HfTokenAccess {
  # Interpreta la respuesta de Hugging Face al pedir un archivo del modelo de pyannote con el token.
  # 0 = no hubo respuesta (sin conexión, proxy, tiempo agotado).
  [CmdletBinding()]
  param([int]$StatusCode)
  if ($StatusCode -ge 200 -and $StatusCode -lt 400) {
    return @{ Result = 'Ok'; Message = 'Token válido y con acceso al modelo de pyannote.' }
  }
  if ($StatusCode -eq 401) {
    return @{ Result = 'Invalid'; Message = 'Hugging Face dice que el token no es válido. Revisá que esté completo o creá uno nuevo en https://huggingface.co/settings/tokens' }
  }
  if ($StatusCode -eq 403) {
    return @{ Result = 'NotAccepted'; Message = ("El token es válido, pero no tiene acceso al modelo. Aceptá las condiciones en {0} (con la misma cuenta del token). Si el token es de tipo 'Fine-grained', activale 'Read access to contents of all public gated repos you can access'." -f $script:HfModelPage) }
  }
  $what = if ($StatusCode -eq 0) { 'no hubo respuesta' } else { "respondió con código $StatusCode" }
  return @{ Result = 'Unknown'; Message = "No se pudo verificar el token con Hugging Face ($what)." }
}

Export-ModuleMember -Function ConvertFrom-NvidiaSmiCsv, Get-NvidiaSmiPath, Get-SystemFacts, ConvertFrom-WslVersionText, Get-WslVersion, Find-DockerDesktop, Get-DockerDesktopCandidates, Test-HfTokenFormat, Get-HfTokenAccess
