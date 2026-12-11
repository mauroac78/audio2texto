# Avance ponderado, tiempo restante y lectura de la salida de BuildKit.
# Funciones puras: sin red, disco ni consola. Windows PowerShell 5.1.

Set-StrictMode -Version 2.0

$script:StageNames = @(
  'Detección y verificaciones',
  'WSL2',
  'Docker Desktop',
  'Arranque de Docker',
  'Código',
  'Construcción de imágenes',
  'Modelos',
  'Levantar la app',
  'Prueba de rendimiento'
)

$script:Weights = @{
  Gpu = @(1, 4, 10, 4, 2, 35, 35, 3, 6)
  Cpu = @(1, 5, 13, 2, 2, 35, 30, 3, 9)
}

$script:ReferenceSeconds = @{
  Gpu = @(30, 180, 600, 120, 30, 1500, 900, 90, 600)
  Cpu = @(30, 180, 600, 60, 30, 1200, 400, 90, 600)
}

function Get-StagePlan {
  [CmdletBinding()]
  param([Parameter(Mandatory)][ValidateSet('Gpu', 'Cpu')][string]$Mode)
  $plan = @()
  for ($i = 0; $i -lt 9; $i++) {
    $plan += [pscustomobject]@{
      Number           = $i + 1
      Name             = $script:StageNames[$i]
      Weight           = $script:Weights[$Mode][$i]
      ReferenceSeconds = $script:ReferenceSeconds[$Mode][$i]
    }
  }
  return , $plan
}

function Get-OverallPercent {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][object[]]$Plan,
    [Parameter(Mandatory)][int]$CurrentStage,
    [double]$StageFraction = 0
  )
  # Literales double: con [math]::Max(0, 0.5) PS 5.1 elige la sobrecarga int y devuelve 0.
  $fraction = [math]::Min([double]1.0, [math]::Max([double]0.0, $StageFraction))
  $done = 0.0
  foreach ($s in $Plan) {
    if ($s.Number -lt $CurrentStage) { $done += $s.Weight }
    elseif ($s.Number -eq $CurrentStage) { $done += $s.Weight * $fraction }
  }
  return [math]::Round($done, 2)
}

function Get-EtaSeconds {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][object[]]$Plan,
    [Parameter(Mandatory)][int]$CurrentStage,
    [double]$StageFraction = 0,
    [double]$StageElapsedSeconds = 0,
    [double]$BytesPerSecond = 0,
    [long]$BytesRemaining = -1
  )
  $current = $Plan | Where-Object { $_.Number -eq $CurrentStage } | Select-Object -First 1
  if ($BytesPerSecond -gt 0 -and $BytesRemaining -ge 0) {
    $rest = $BytesRemaining / $BytesPerSecond
  }
  elseif ($StageFraction -ge 0.05) {
    $rest = $StageElapsedSeconds / $StageFraction * (1 - $StageFraction)
  }
  else {
    $rest = $current.ReferenceSeconds
  }
  foreach ($s in $Plan) {
    if ($s.Number -gt $CurrentStage) { $rest += $s.ReferenceSeconds }
  }
  return [int][math]::Round($rest)
}

function Format-Eta {
  [CmdletBinding()]
  param([Parameter(Mandatory, Position = 0)][int]$Seconds)
  if ($Seconds -lt 60) { return '< 1 min' }
  $minutes = [int][math]::Ceiling($Seconds / 60.0)
  if ($minutes -lt 60) { return ('≈ {0} min' -f $minutes) }
  $h = [math]::Floor($minutes / 60)
  $m = $minutes % 60
  return ('≈ {0} h {1:00} min' -f $h, $m)
}

function ConvertFrom-BuildKitLine {
  [CmdletBinding()]
  param([Parameter(Mandatory, Position = 0)][AllowEmptyString()][string]$Line)
  $m = [regex]::Match($Line, '^#\d+ \[[^\]]*?(\d+)/(\d+)\]')
  if (-not $m.Success) { return $null }
  return @{ Step = [int]$m.Groups[1].Value; Total = [int]$m.Groups[2].Value }
}

function Get-RollingRate {
  # Samples: lista de @{ T = <segundos>; Bytes = <bytes acumulados> }, en orden.
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][object[]]$Samples,
    [int]$WindowSeconds = 30
  )
  if ($Samples.Count -lt 2) { return 0 }
  $last = $Samples[$Samples.Count - 1]
  $from = $last.T - $WindowSeconds
  $first = $null
  foreach ($s in $Samples) { if ($s.T -ge $from) { $first = $s; break } }
  if ($null -eq $first -or $first.T -eq $last.T) {
    $first = $Samples[$Samples.Count - 2]
  }
  $dt = $last.T - $first.T
  if ($dt -le 0) { return 0 }
  return ($last.Bytes - $first.Bytes) / $dt
}

Export-ModuleMember -Function Get-StagePlan, Get-OverallPercent, Get-EtaSeconds, Format-Eta, ConvertFrom-BuildKitLine, Get-RollingRate
