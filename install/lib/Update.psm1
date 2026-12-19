# Decisiones del actualizador: versiones, releases, respaldos y verificaciones previas.
# Funciones sin efectos (no tocan Docker, disco ni red), para poder probarlas con Pester.
# Windows PowerShell 5.1. Spec: docs/superpowers/specs/2026-12-13-actualizador-design.md

Set-StrictMode -Version 2.0

function ConvertTo-AppVersion {
  # "v0.2.0", "0.2.0" o "0.2" -> [version]; cualquier otra cosa -> $null.
  [CmdletBinding()]
  param([AllowNull()][AllowEmptyString()][string]$Text)
  if (-not $Text) { return $null }
  $m = [regex]::Match($Text.Trim(), '^[vV]?(\d+)\.(\d+)(?:\.(\d+))?$')
  if (-not $m.Success) { return $null }
  $patch = 0
  if ($m.Groups[3].Success) { $patch = [int]$m.Groups[3].Value }
  return (New-Object version ([int]$m.Groups[1].Value), ([int]$m.Groups[2].Value), $patch)
}

function Format-AppVersion {
  [CmdletBinding()]
  param([Parameter(Mandatory)][version]$Version)
  return ('{0}.{1}.{2}' -f $Version.Major, $Version.Minor, [math]::Max(0, $Version.Build))
}

function Get-PyprojectVersion {
  # La versión de [project] en backend/pyproject.toml; las de las dependencias no cuentan.
  [CmdletBinding()]
  param([AllowNull()][AllowEmptyString()][string]$Text)
  if (-not $Text) { return $null }
  $inProject = $false
  foreach ($line in ($Text -split "`r?`n")) {
    $t = $line.Trim()
    if ($t -match '^\[(.+)\]$') { $inProject = ($Matches[1] -eq 'project'); continue }
    if ($inProject -and $t -match '^version\s*=\s*"([^"]+)"') { return (ConvertTo-AppVersion $Matches[1]) }
  }
  return $null
}

function Get-ApiReportedVersion {
  # /api/v1/health informa la versión desde la 0.3.0; antes solo la tenía /openapi.json (info.version).
  [CmdletBinding()]
  param([AllowNull()][object]$Health, [AllowNull()][object]$OpenApi)
  if ($Health -and ($Health.PSObject.Properties.Name -contains 'version')) {
    $v = ConvertTo-AppVersion ([string]$Health.version)
    if ($v) { return $v }
  }
  if ($OpenApi -and ($OpenApi.PSObject.Properties.Name -contains 'info') -and $OpenApi.info -and
    ($OpenApi.info.PSObject.Properties.Name -contains 'version')) {
    return (ConvertTo-AppVersion ([string]$OpenApi.info.version))
  }
  return $null
}

function Get-PublishedReleases {
  # Releases publicados con etiqueta de versión válida, del más nuevo al más viejo.
  # Los borradores y las versiones preliminares no se ofrecen.
  [CmdletBinding()]
  param([AllowNull()][object[]]$Releases)
  $list = @()
  foreach ($r in @($Releases)) {
    if ($null -eq $r) { continue }
    if ($r.draft -or $r.prerelease) { continue }
    $v = ConvertTo-AppVersion ([string]$r.tag_name)
    if (-not $v) { continue }
    $body = ''
    if ($r.PSObject.Properties.Name -contains 'body' -and $r.body) { $body = [string]$r.body }
    $list += [pscustomobject]@{ Version = $v; Tag = [string]$r.tag_name; Body = $body }
  }
  return @($list | Sort-Object -Property Version -Descending)
}

function Select-TargetRelease {
  # La versión a instalar: la pedida (si existe) o la más nueva publicada. $null si no hay ninguna.
  [CmdletBinding()]
  param([AllowNull()][object[]]$Published, [string]$Wanted)
  $all = @($Published | Where-Object { $null -ne $_ })
  if ($all.Count -eq 0) { return $null }
  if ($Wanted) {
    $v = ConvertTo-AppVersion $Wanted
    if (-not $v) { return $null }
    return ($all | Where-Object { $_.Version -eq $v } | Select-Object -First 1)
  }
  return $all[0]
}

function Get-UpdateDecision {
  # Qué hacer según la versión instalada y la elegida: Update, Same (reinstalar), Older o Unknown.
  [CmdletBinding()]
  param([AllowNull()][object]$Installed, [Parameter(Mandatory)][version]$Target)
  if ($null -eq $Installed) { return 'Unknown' }
  $cmp = ([version]$Installed).CompareTo($Target)
  if ($cmp -lt 0) { return 'Update' }
  if ($cmp -eq 0) { return 'Same' }
  return 'Older'
}

function ConvertTo-ConsoleNotes {
  # Las notas de un release, en texto para la consola: sin negritas, enlaces ni el pie.
  [CmdletBinding()]
  param([AllowNull()][AllowEmptyString()][string]$Markdown)
  $out = New-Object System.Collections.Generic.List[string]
  if (-not $Markdown) { return @() }
  foreach ($line in ($Markdown -split "`r?`n")) {
    if ($line.Trim() -eq '---') { break }
    $t = $line -replace '\*\*', '' -replace '\[([^\]]+)\]\([^)]*\)', '$1' -replace '`', ''
    if ($t -match '^\s*#{1,6}\s+(.*)$') { $t = $Matches[1] }
    if (-not $t.Trim() -and ($out.Count -eq 0 -or -not $out[$out.Count - 1].Trim())) { continue }
    $out.Add($t.TrimEnd())
  }
  while ($out.Count -gt 0 -and -not $out[$out.Count - 1].Trim()) { $out.RemoveAt($out.Count - 1) }
  return @($out)
}

function Get-NotesBetween {
  # Las notas de cada versión posterior a la instalada y hasta la elegida, de la más vieja a la más nueva.
  [CmdletBinding()]
  param([AllowNull()][object[]]$Published, [AllowNull()][object]$From, [Parameter(Mandatory)][version]$To)
  $lines = New-Object System.Collections.Generic.List[string]
  $span = @($Published | Where-Object { $null -ne $_ -and $_.Version -le $To -and ($null -eq $From -or $_.Version -gt [version]$From) } |
      Sort-Object -Property Version)
  foreach ($r in $span) {
    if ($span.Count -gt 1) { $lines.Add(('Versión {0}' -f (Format-AppVersion $r.Version))) }
    foreach ($l in (ConvertTo-ConsoleNotes $r.Body)) { $lines.Add($l) }
    $lines.Add('')
  }
  while ($lines.Count -gt 0 -and -not $lines[$lines.Count - 1].Trim()) { $lines.RemoveAt($lines.Count - 1) }
  return @($lines)
}

function Get-UpdatePlan {
  # Etapas de la actualización, con el mismo formato que Get-StagePlan para reutilizar el avance.
  [CmdletBinding()]
  param([Parameter(Mandatory)][ValidateSet('Gpu', 'Cpu')][string]$Mode)
  # Los modelos se bajan después de construir: la descarga corre en la imagen nueva, que conoce los
  # modelos agregados en esa versión.
  $names = @('Verificaciones', 'Respaldo', 'Descarga de la app', 'Construcción de la app', 'Modelos', 'Inicio y verificación')
  $weights = @{ Gpu = @(5, 5, 10, 65, 5, 10); Cpu = @(5, 5, 10, 60, 5, 15) }
  $seconds = @{ Gpu = @(60, 60, 90, 600, 30, 120); Cpu = @(60, 60, 90, 400, 30, 120) }
  $plan = @()
  for ($i = 0; $i -lt $names.Count; $i++) {
    $plan += [pscustomobject]@{ Number = $i + 1; Name = $names[$i]; Weight = $weights[$Mode][$i]; ReferenceSeconds = $seconds[$Mode][$i] }
  }
  return , $plan
}

function Select-RollbackBackup {
  # El respaldo al que se vuelve: el más nuevo de una actualización terminada cuya versión es la del
  # código guardado en app-anterior. Si no coinciden, no hay vuelta atrás segura.
  [CmdletBinding()]
  param([AllowNull()][object[]]$Backups, [AllowNull()][object]$PreviousCodeVersion)
  if ($null -eq $PreviousCodeVersion) { return $null }
  $done = @($Backups | Where-Object { $null -ne $_ -and $_.UpdatedTo } | Sort-Object -Property Name -Descending)
  if ($done.Count -eq 0) { return $null }
  $newest = $done[0]
  if ((ConvertTo-AppVersion ([string]$newest.Version)) -ne [version]$PreviousCodeVersion) { return $null }
  return $newest
}

function Get-JobsChangedSince {
  # Para avisar qué se pierde al volver: transcripciones creadas, o corregidas a mano, después del respaldo.
  [CmdletBinding()]
  param([AllowNull()][object[]]$Jobs, [Parameter(Mandatory)][datetime]$Since)
  $new = 0; $edited = 0
  foreach ($j in @($Jobs)) {
    if ($null -eq $j) { continue }
    $created = [datetime]::Parse([string]$j.created_at, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)
    $updated = [datetime]::Parse([string]$j.updated_at, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)
    if ($created.ToUniversalTime() -gt $Since.ToUniversalTime()) { $new++; continue }
    $hasEdits = ($j.PSObject.Properties.Name -contains 'edited_segments') -and ([int]$j.edited_segments -gt 0)
    if ($hasEdits -and $updated.ToUniversalTime() -gt $Since.ToUniversalTime()) { $edited++ }
  }
  return @{ New = $new; Edited = $edited }
}

function Get-ReleaseZipUrl {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$Repo, [Parameter(Mandatory)][string]$Tag)
  return ('https://codeload.github.com/{0}/zip/refs/tags/{1}' -f $Repo, $Tag)
}

function Get-BackupName {
  # Carpeta de respaldo: fecha y hora (para ordenar) y la versión que se respalda.
  [CmdletBinding()]
  param([Parameter(Mandatory)][datetime]$Date, [AllowNull()][object]$Version)
  $v = 'desconocida'
  if ($Version) { $v = Format-AppVersion ([version]$Version) }
  return ('{0}_{1}' -f $Date.ToString('yyyy-MM-dd_HHmm'), $v)
}

function Get-BackupsToPrune {
  # Los respaldos que sobran: se quedan los $Keep más nuevos. Solo cuentan carpetas con el formato propio.
  [CmdletBinding()]
  param([AllowNull()][string[]]$Names, [int]$Keep = 3)
  $ours = @($Names | Where-Object { $_ -match '^\d{4}-\d{2}-\d{2}_\d{4}_' } | Sort-Object -Descending)
  if ($ours.Count -le $Keep) { return @() }
  return @($ours[$Keep..($ours.Count - 1)])
}

function Test-RegistryChanged {
  # Si cambió la lista de modelos (registry.yaml), hay que pasar por la etapa de modelos.
  [CmdletBinding()]
  param([AllowNull()][AllowEmptyString()][string]$Old, [AllowNull()][AllowEmptyString()][string]$New)
  $norm = { param($t) if (-not $t) { return '' } return (($t -replace "`r`n", "`n").Trim()) }
  return ((& $norm $Old) -ne (& $norm $New))
}

function Get-RunningJobs {
  # Transcripciones que un reinicio cortaría. Las que están en cola no cuentan: siguen en cola.
  [CmdletBinding()]
  param([AllowNull()][object[]]$Jobs)
  return @($Jobs | Where-Object { $null -ne $_ -and @('running', 'cancelling') -contains [string]$_.status })
}

function Get-UpdateBlockers {
  # Motivos para no empezar; lista vacía si se puede actualizar.
  [CmdletBinding()]
  param(
    [int]$RunningJobs = 0,
    [Int64]$FreeBytes = -1,
    [Int64]$NeededBytes = 0,
    [bool]$Internet = $true,
    [bool]$DockerReady = $true
  )
  $problems = @()
  if (-not $DockerReady) { $problems += 'Docker no está funcionando. Abrí Docker Desktop y volvé a intentar.' }
  if (-not $Internet) { $problems += 'No hay conexión a internet para bajar la versión nueva.' }
  if ($RunningJobs -eq 1) { $problems += 'Hay 1 transcripción en proceso. Esperá a que termine para actualizar.' }
  elseif ($RunningJobs -gt 1) { $problems += ('Hay {0} transcripciones en proceso. Esperá a que terminen para actualizar.' -f $RunningJobs) }
  if ($FreeBytes -ge 0 -and $FreeBytes -lt $NeededBytes) {
    $problems += ('Falta espacio en disco: hay {0:N1} GB libres y la actualización necesita {1:N1} GB.' -f ($FreeBytes / 1GB), ($NeededBytes / 1GB))
  }
  return @($problems)
}

function Get-RollbackWarning {
  # Lo que se pierde al volver: cambios en la base posteriores al respaldo.
  [CmdletBinding()]
  param([int]$NewJobs = 0, [int]$EditedJobs = 0)
  $parts = @()
  if ($NewJobs -eq 1) { $parts += '1 transcripción nueva' } elseif ($NewJobs -gt 1) { $parts += ('{0} transcripciones nuevas' -f $NewJobs) }
  if ($EditedJobs -eq 1) { $parts += '1 transcripción corregida' } elseif ($EditedJobs -gt 1) { $parts += ('{0} transcripciones corregidas' -f $EditedJobs) }
  if ($parts.Count -eq 0) { return '' }
  return ('Desde el respaldo hay {0}. Al volver, esos cambios dejan de aparecer en la app (los archivos no se borran).' -f ($parts -join ' y '))
}

Export-ModuleMember -Function ConvertTo-AppVersion, Format-AppVersion, Get-PyprojectVersion, Get-ApiReportedVersion,
Get-PublishedReleases, Select-TargetRelease, Get-UpdateDecision, ConvertTo-ConsoleNotes, Get-NotesBetween,
Get-ReleaseZipUrl, Get-BackupName, Get-BackupsToPrune, Test-RegistryChanged, Get-RunningJobs, Get-UpdateBlockers,
Get-RollbackWarning, Get-UpdatePlan, Select-RollbackBackup, Get-JobsChangedSince
