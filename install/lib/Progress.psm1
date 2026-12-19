# Avance ponderado, tiempo restante, lectura de la salida de BuildKit y armado de la pantalla.
# Funciones puras: sin red, disco ni consola. Windows PowerShell 5.1.

Set-StrictMode -Version 2.0

$script:StageNames = @(
  'Detección y verificaciones',
  'WSL2',
  'Docker Desktop',
  'Arranque de Docker',
  'Descarga de la app',
  'Construcción de la app',
  'Modelos',
  'Inicio de la app',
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
    [long]$BytesRemaining = -1,
    [double]$StageRemainingSeconds = -1
  )
  $current = $Plan | Where-Object { $_.Number -eq $CurrentStage } | Select-Object -First 1
  if ($StageRemainingSeconds -ge 0) { $rest = $StageRemainingSeconds }
  elseif ($BytesPerSecond -gt 0 -and $BytesRemaining -ge 0) {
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

# ---------------------------------------------------------------------------------------------
# Construcción: de la salida de BuildKit a algo que se entienda
# ---------------------------------------------------------------------------------------------
function ConvertFrom-BuildLine {
  # Una línea de «docker compose build --progress plain»: qué paso empieza o termina y cómo contarlo.
  # Devuelve $null si la línea no dice nada del avance.
  [CmdletBinding()]
  param([Parameter(Mandatory, Position = 0)][AllowEmptyString()][string]$Line)
  $m = [regex]::Match($Line, '^#(\d+) (DONE|CACHED|ERROR|CANCELED)\b')
  if ($m.Success) { return @{ Id = $m.Groups[1].Value; Kind = 'end' } }
  $m = [regex]::Match($Line, '^#(\d+) \[([^\]]*)\]\s*(.*)$')
  if (-not $m.Success) { return $null }
  $where = $m.Groups[2].Value
  $what = $m.Groups[3].Value
  $step = [regex]::Match($where, '^(.*?)\s*(\d+)/(\d+)$')
  $isWorker = $where -match '^worker'
  # Los dos pasos largos: instalar las librerías del worker y guardar su imagen.
  $part = if (-not $isWorker) { '' } elseif ($what -match '\bpip install\b') { 'Libraries' } elseif ($what -match '^exporting\b') { 'Export' } else { '' }
  $text = switch -Regex ($what) {
    '\bpip install\b' {
      if ($where -match 'gpu') { 'Instalando las librerías de la GPU' }
      elseif ($isWorker) { 'Instalando las librerías para transcribir' }
      else { 'Instalando las librerías de la app' }
      break
    }
    '\bnpm (ci|install)\b' { 'Descargando las librerías de la página'; break }
    '\bnpm run build\b' { 'Armando la página'; break }
    '\bapt-get\b' { 'Instalando programas de base'; break }
    '^(FROM|load metadata)\b' { 'Descargando el sistema de base'; break }
    '^COPY\b' { 'Copiando el código'; break }
    '^exporting\b' { 'Guardando la versión nueva'; break }
    default { 'Preparando la construcción' }
  }
  $out = @{ Id = $m.Groups[1].Value; Kind = 'start'; Text = $text; Part = $part; Key = ''; Ratio = 0.0 }
  if ($step.Success) {
    $out.Key = $step.Groups[1].Value
    $out.Ratio = [double]$step.Groups[2].Value / [double]$step.Groups[3].Value
  }
  return $out
}

function Get-BuildProgress {
  # BuildKit cuenta todos los pasos igual, pero casi todo el tiempo se va en dos: instalar las librerías
  # del worker (6 a 9 minutos en GPU) y guardar su imagen (algo más de 3). Esos avanzan con el reloj,
  # cada vez más despacio, hasta que terminan de verdad. Segundos: -1 si el paso no empezó.
  [CmdletBinding()]
  param(
    [double]$Steps,
    [double]$LibrariesSeconds = -1, [bool]$LibrariesDone = $false,
    [double]$ExportSeconds = -1, [bool]$ExportDone = $false,
    [ValidateSet('Gpu', 'Cpu')][string]$Mode = 'Gpu'
  )
  $usual = if ($Mode -eq 'Gpu') { @(450.0, 200.0) } else { @(270.0, 100.0) }
  $fraction = 0.1 * [math]::Min([double]1.0, [math]::Max([double]0.0, $Steps))
  $remaining = 0.0
  $parts = @(@($LibrariesSeconds, $LibrariesDone, $usual[0], 0.6), @($ExportSeconds, $ExportDone, $usual[1], 0.3))
  foreach ($x in $parts) {
    $seconds = [math]::Max([double]0.0, [double]$x[0])
    if ($x[1]) { $fraction += $x[3]; continue }
    $fraction += $x[3] * 0.95 * (1 - [math]::Exp(-1.8 * $seconds / $x[2]))
    $remaining += [math]::Max([double]30.0, $x[2] - $seconds)
  }
  return @{ Fraction = [math]::Round($fraction, 4); RemainingSeconds = [int]$remaining }
}

# ---------------------------------------------------------------------------------------------
# Pantalla: arma el texto de un cuadro. La dibuja Runner.psm1.
# Está acá y no en un módulo nuevo porque los .bat ya descargados bajan una lista fija de archivos.
# ---------------------------------------------------------------------------------------------
$script:Esc = [string][char]27
# Colores de DESIGN.md para fondo oscuro: violeta suave, esmeralda y ámbar. Lo secundario usa el gris
# de cada terminal.
$script:Ink = @{
  Accent = '38;2;167;139;250'
  Title  = '1;38;2;167;139;250'
  Strong = '1'
  Done   = '38;2;52;211;153'
  Warn   = '38;2;251;191;36'
  Dim    = '90'
  Track  = '38;2;76;71;96'
}

function Add-Ink {
  [CmdletBinding()]
  param([Parameter(Position = 0)][AllowEmptyString()][string]$Text, [Parameter(Position = 1)][string]$Ink)
  if (-not $Text) { return '' }
  return ('{0}[{1}m{2}{0}[0m' -f $script:Esc, $script:Ink[$Ink], $Text)
}

function Limit-Text {
  [CmdletBinding()]
  param([Parameter(Position = 0)][AllowEmptyString()][AllowNull()][string]$Text, [Parameter(Position = 1)][int]$Width)
  if ($null -eq $Text -or $Width -le 0) { return '' }
  if ($Text.Length -le $Width) { return $Text }
  if ($Width -eq 1) { return '…' }
  return $Text.Substring(0, $Width - 1).TrimEnd() + '…'
}

function Split-Text {
  # Corta por palabras. Las líneas que siguen respetan la sangría (y la viñeta) de la primera.
  [CmdletBinding()]
  param([Parameter(Position = 0)][AllowEmptyString()][string]$Text, [Parameter(Position = 1)][int]$Width)
  if ($Text.Length -le $Width -or $Width -lt 20) { return , @($Text) }
  $indent = [regex]::Match($Text, '^\s*(-\s+)?').Value
  $rest = ' ' * $indent.Length
  $lines = New-Object System.Collections.Generic.List[string]
  $line = $indent
  $empty = $true
  foreach ($word in ($Text.Substring($indent.Length) -split '\s+')) {
    if (-not $empty -and ($line.Length + 1 + $word.Length) -gt $Width) { $lines.Add($line); $line = $rest; $empty = $true }
    if ($empty) { $line += $word; $empty = $false } else { $line += ' ' + $word }
  }
  $lines.Add($line)
  return , @($lines.ToArray())
}

function Format-Elapsed {
  [CmdletBinding()]
  param([Parameter(Mandatory, Position = 0)][double]$Seconds)
  $s = [int][math]::Floor([math]::Max([double]0.0, $Seconds))
  if ($s -lt 60) { return "$s s" }
  $m = [int][math]::Floor($s / 60)
  if ($m -lt 60) { return ('{0} min {1:00} s' -f $m, ($s % 60)) }
  return ('{0} h {1:00} min' -f [int][math]::Floor($m / 60), ($m % 60))
}

function Format-Remaining {
  [CmdletBinding()]
  param([Parameter(Mandatory, Position = 0)][int]$Seconds)
  if ($Seconds -lt 60) { return 'Queda menos de un minuto' }
  $m = [int][math]::Ceiling($Seconds / 60.0)
  if ($m -lt 60) { return "Quedan unos $m minutos" }
  return ('Faltan alrededor de {0} h {1:00} min' -f [int][math]::Floor($m / 60), ($m % 60))
}

function Format-ScreenFrame {
  # Devuelve las líneas de un cuadro. Ninguna pasa de Width - 1 caracteres visibles, y si no entran
  # en Height se usa una versión corta.
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][hashtable]$Frame,
    [Parameter(Mandatory)][int]$Width,
    [Parameter(Mandatory)][int]$Height,
    [double]$ElapsedSeconds = 0
  )
  $max = [math]::Max(10, $Width - 1)
  $pad = '  '
  $room = [math]::Max(8, $max - 2)
  $percent = [int][math]::Floor([math]::Min([double]100.0, [math]::Max([double]0.0, [double]$Frame.Percent)))
  $steps = @($Frame.Steps)
  $active = @($steps | Where-Object { $_.State -eq 'active' } | Select-Object -First 1)

  # ▄, √ y ● están en todas las tipografías de consola de Windows, también en la de Windows 10.
  $label = '{0,3} %' -f $percent
  $cells = [math]::Min(44, $room - $label.Length - 2)
  $bar = ''
  if ($cells -ge 8) {
    $full = [int][math]::Floor($cells * $percent / 100.0)
    $bar = (Add-Ink ('▄' * $full) 'Accent') + (Add-Ink ('▄' * ($cells - $full)) 'Track') + '  '
  }
  $barLine = $pad + $bar + (Add-Ink $label.TrimStart() 'Strong')
  $time = '{0} · van {1}' -f (Format-Remaining ([int]$Frame.EtaSeconds)), (Format-Elapsed $ElapsedSeconds)
  $timeLine = $pad + (Limit-Text $time $room)

  $lines = New-Object System.Collections.Generic.List[string]
  $lines.Add('')
  $lines.Add($pad + (Add-Ink (Limit-Text 'Audio2text' $room) 'Title'))
  $lines.Add($pad + (Limit-Text $Frame.Title $room))
  $lines.Add('')
  $nameWidth = 0
  foreach ($s in $steps) { $nameWidth = [math]::Max($nameWidth, $s.Name.Length) }
  $side = $room - 2 - $nameWidth - 3
  foreach ($s in $steps) {
    $name = Limit-Text $s.Name ($room - 2)
    $cell = $name.PadRight([math]::Min($nameWidth, $room - 2))
    switch ($s.State) {
      'done' {
        $took = if ($s.Seconds -ge 1 -and $side -ge 12) { '   ' + (Add-Ink (Format-Elapsed $s.Seconds) 'Dim') } else { '' }
        $lines.Add($pad + (Add-Ink '√' 'Done') + ' ' + $(if ($took) { $cell + $took } else { $name }))
      }
      'active' {
        $status = [string]$Frame.Status
        if ($status -and $side -ge 24) { $lines.Add($pad + (Add-Ink '●' 'Accent') + ' ' + (Add-Ink $cell 'Strong') + '   ' + (Limit-Text $status $side)) }
        else {
          $lines.Add($pad + (Add-Ink '●' 'Accent') + ' ' + (Add-Ink $name 'Strong'))
          if ($status) { $lines.Add($pad + '  ' + (Limit-Text $status ($room - 2))) }
        }
      }
      default { $lines.Add($pad + '  ' + (Add-Ink $name 'Dim')) }
    }
  }
  $lines.Add('')
  $lines.Add($barLine)
  $lines.Add('')
  $lines.Add($timeLine)
  $extra = New-Object System.Collections.Generic.List[string]
  foreach ($w in @($Frame.Warnings | Where-Object { $_ } | Select-Object -Last 2)) {
    $parts = Split-Text ([string]$w) ($room - 2)
    for ($i = 0; $i -lt $parts.Count; $i++) {
      $mark = if ($i -eq 0) { Add-Ink '!' 'Warn' } else { ' ' }
      $extra.Add($pad + $mark + ' ' + (Add-Ink (Limit-Text $parts[$i] ($room - 2)) 'Warn'))
    }
  }
  if ($extra.Count -gt 0) { $extra.Insert(0, '') }
  $notes = New-Object System.Collections.Generic.List[string]
  if ($Frame.Hint) { $notes.Add(''); foreach ($p in (Split-Text ([string]$Frame.Hint) $room)) { $notes.Add($pad + (Limit-Text $p $room)) } }
  if ($Frame.LogPath) {
    $notes.Add('')
    foreach ($p in (Split-Text ('Detalle técnico: ' + $Frame.LogPath) $room)) { $notes.Add($pad + (Add-Ink (Limit-Text $p $room) 'Dim')) }
  }

  if ($lines.Count + $extra.Count -le $Height) {
    $lines.AddRange($extra)
    if ($lines.Count + $notes.Count -le $Height) { $lines.AddRange($notes) }
    return , @($lines.ToArray())
  }
  # Ventana muy baja: solo lo que está pasando.
  $short = New-Object System.Collections.Generic.List[string]
  if ($active.Count -gt 0) {
    $position = [array]::IndexOf($steps, $active[0]) + 1
    $short.Add($pad + (Add-Ink (Limit-Text ('{0} de {1} · {2}' -f $position, $steps.Count, $active[0].Name) $room) 'Strong'))
  }
  if ($Frame.Status) { $short.Add($pad + (Limit-Text ([string]$Frame.Status) $room)) }
  $short.Add($barLine)
  $short.Add($timeLine)
  return , @($short | Select-Object -First ([math]::Max(1, $Height)))
}

Export-ModuleMember -Function Get-StagePlan, Get-OverallPercent, Get-EtaSeconds, Format-Eta, Get-RollingRate, ConvertFrom-BuildLine, Get-BuildProgress,
Add-Ink, Limit-Text, Split-Text, Format-Elapsed, Format-Remaining, Format-ScreenFrame
