# Estado de la instalación, para retomar después de un reinicio o una falla.
# Windows PowerShell 5.1.

Set-StrictMode -Version 2.0

function New-InstallState {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$InstallDir,
    [Parameter(Mandatory)][ValidateSet('Gpu', 'Cpu')][string]$Mode,
    [string]$ModeReason = ''
  )
  return [pscustomobject]@{
    Version         = 1
    InstallDir      = $InstallDir
    Mode            = $Mode
    ModeReason      = $ModeReason
    CompletedStages = @()
    UpdatedAt       = (Get-Date).ToString('s')
  }
}

function Read-InstallState {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return $null }
  try {
    $text = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
    $s = $text | ConvertFrom-Json -ErrorAction Stop
    if ($null -eq $s -or -not ($s.PSObject.Properties.Name -contains 'InstallDir')) { return $null }
    $s.CompletedStages = @($s.CompletedStages | ForEach-Object { [int]$_ })
    return $s
  }
  catch { return $null }
}

function Save-InstallState {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)][object]$State
  )
  $State.UpdatedAt = (Get-Date).ToString('s')
  $dir = Split-Path -Parent $Path
  if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $json = $State | ConvertTo-Json -Depth 5
  $tmp = "$Path.tmp"
  [IO.File]::WriteAllText($tmp, $json, (New-Object Text.UTF8Encoding $false))
  Move-Item -LiteralPath $tmp -Destination $Path -Force
}

function Complete-Stage {
  [CmdletBinding()]
  param([Parameter(Mandatory)][object]$State, [Parameter(Mandatory)][int]$Number)
  $list = @($State.CompletedStages | ForEach-Object { [int]$_ })
  if ($list -notcontains $Number) { $list += $Number }
  $State.CompletedStages = @($list | Sort-Object)
}

function Reset-StagesFrom {
  [CmdletBinding()]
  param([Parameter(Mandatory)][object]$State, [Parameter(Mandatory)][int]$Number)
  $State.CompletedStages = @($State.CompletedStages | ForEach-Object { [int]$_ } | Where-Object { $_ -lt $Number })
}

function Test-StageDone {
  [CmdletBinding()]
  param([Parameter(Mandatory)][object]$State, [Parameter(Mandatory)][int]$Number)
  return (@($State.CompletedStages | ForEach-Object { [int]$_ }) -contains $Number)
}

function Get-NextStage {
  [CmdletBinding()]
  param([Parameter(Mandatory)][object]$State)
  for ($i = 1; $i -le 9; $i++) {
    if (-not (Test-StageDone -State $State -Number $i)) { return $i }
  }
  return 10
}

Export-ModuleMember -Function New-InstallState, Read-InstallState, Save-InstallState, Complete-Stage, Reset-StagesFrom, Test-StageDone, Get-NextStage
