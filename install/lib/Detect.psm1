# Lectura del sistema: placas de video, nvidia-smi, RAM, Windows y discos.
# ConvertFrom-NvidiaSmiCsv es pura; Get-SystemFacts hace IO. Windows PowerShell 5.1.

Set-StrictMode -Version 2.0

function ConvertFrom-NvidiaSmiCsv {
  [CmdletBinding()]
  param([Parameter(Position = 0)][AllowEmptyString()][AllowNull()][string]$Text)
  if (-not $Text) { return $null }
  foreach ($line in ($Text -split "`r?`n")) {
    $m = [regex]::Match($line, '^\s*(.+?)\s*,\s*(\d+(?:\.\d+)+)\s*,\s*(\d+)\s*$')
    if ($m.Success) {
      return @{
        Name          = $m.Groups[1].Value
        DriverVersion = [version]$m.Groups[2].Value
        VramMiB       = [int]$m.Groups[3].Value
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
      $smiText = (& $smi --query-gpu=name,driver_version,memory.total --format=csv,noheader,nounits 2>&1 | Out-String)
      $nvidia = ConvertFrom-NvidiaSmiCsv $smiText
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

Export-ModuleMember -Function ConvertFrom-NvidiaSmiCsv, Get-NvidiaSmiPath, Get-SystemFacts
