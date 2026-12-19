<#
.SYNOPSIS
  Instalador de Audio2text para Windows con Docker, en modo GPU (NVIDIA) o CPU.

.DESCRIPTION
  Detecta si hay una GPU NVIDIA utilizable, instala WSL2 y Docker Desktop si faltan, baja el código,
  construye las imágenes del modo elegido, descarga los modelos, levanta la app en http://127.0.0.1:8000
  y corre una prueba de rendimiento. Guarda el estado para retomar después de un reinicio o una falla.
  Spec: docs/superpowers/specs/2026-12-11-instalador-windows-docker-design.md

  Códigos de salida: 0 OK, 1 falla de etapa (con log), 2 cancelado por el usuario,
  3 verificación previa no superada.

.PARAMETER InstallDir
  Carpeta de instalación. Si no se indica, se pregunta (o se usa la del estado al retomar).
.PARAMETER Mode
  Auto (por defecto) detecta la GPU; Gpu o Cpu fuerzan el modo.
.PARAMETER Resume
  Lo usa el reinicio automático: retoma con el modo y la carpeta guardados, sin volver a preguntar.
.PARAMETER DryRun
  Solo detecta el modo, corre las verificaciones y muestra el plan. No instala ni escribe nada. Exige -InstallDir.
.PARAMETER Benchmark
  Vuelve a correr solo la prueba de rendimiento sobre la instalación existente.
.PARAMETER Ref
  Rama del repositorio a descargar (por defecto master). Con -Update, solo para pruebas: instala esa
  rama en lugar de la última versión publicada.
.PARAMETER Update
  Actualiza una instalación existente a la última versión publicada (o a -Version): respalda la base,
  guarda la versión actual y, si algo falla, vuelve sola a ella.
.PARAMETER Rollback
  Vuelve a la versión que había antes de la última actualización, con la base de datos de ese momento.
.PARAMETER Version
  Con -Update: la versión publicada a instalar (por ejemplo 0.3.0). Por defecto, la última.
.PARAMETER Yes
  Con -Update o -Rollback: no pide confirmación.
.PARAMETER SimulateFailure
  Solo para pruebas: con -Update, falla al final para probar la vuelta atrás automática.
.PARAMETER Launcher
  Ruta del .bat que lanzó el instalador; se usa para retomar después de un reinicio.
.PARAMETER NoPause
  No espera una tecla al terminar.
#>
[CmdletBinding()]
param(
  [string]$InstallDir,
  [ValidateSet('Auto', 'Gpu', 'Cpu')][string]$Mode = 'Auto',
  [switch]$Resume,
  [switch]$DryRun,
  [switch]$Benchmark,
  [string]$Ref = 'master',
  [string]$Launcher,
  [switch]$NoPause,
  [switch]$Update,
  [switch]$Rollback,
  [string]$Version,
  [switch]$Yes,
  [switch]$SimulateFailure
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# Lanzado desde PowerShell 7, Windows PowerShell hereda su PSModulePath y carga módulos de PowerShell 7
# (por ejemplo Microsoft.PowerShell.Archive) que no funcionan acá. Se dejan solo las rutas propias.
if ($PSVersionTable.PSVersion.Major -lt 6 -and $env:PSModulePath) {
  $env:PSModulePath = (@($env:PSModulePath -split ';' | Where-Object {
        $_ -and $_ -notmatch '\\PowerShell\\7|\\Documents\\PowerShell\\Modules|\\Program Files\\PowerShell\\'
      }) -join ';')
}

foreach ($moduleName in 'Progress', 'Mode', 'Detect', 'State', 'Runner', 'Bench', 'Update') {
  Import-Module (Join-Path $PSScriptRoot "lib\$moduleName.psm1") -Force -DisableNameChecking
}

# ---------------------------------------------------------------------------------------------
# Constantes
# ---------------------------------------------------------------------------------------------
$script:Repo = 'mauroac78/audio2texto'
$script:AppDataDir = Join-Path $env:LOCALAPPDATA 'Audio2text'
$script:StatePath = Join-Path $script:AppDataDir 'install-state.json'
$script:LogDir = Join-Path $script:AppDataDir 'logs'
$script:RunOnceKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
$script:RunOnceName = 'Audio2textInstall'
$script:RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
# Rutas por defecto (instalación para todos los usuarios). Update-DockerPaths las cambia si Docker Desktop
# ya está instalado en otro lugar, por ejemplo por usuario en %LOCALAPPDATA%\Programs\DockerDesktop.
$script:DockerResources = Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin'
$script:DockerBin = Join-Path $script:DockerResources 'docker.exe'
$script:DockerDesktopExe = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
$script:MinWslVersion = [version]'2.1.5'   # Mínimo que pide Docker Desktop
$script:PyannoteRepo = 'pyannote/speaker-diarization-community-1'
$script:DockerInstallerUrl = 'https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe'
# Misma versión de CUDA que worker-gpu: si el driver no la soporta, la prueba falla acá y no al procesar.
$script:GpuTestImage = 'nvidia/cuda:12.8.1-base-ubuntu22.04'
$script:DriversUrl = 'https://www.nvidia.com/es-la/drivers/'
$script:AppUrl = 'http://127.0.0.1:8000'
$script:HealthUrl = 'http://127.0.0.1:8000/api/v1/health'
$script:ProjectName = 'audio2text'
$script:ArgosPairs = @('es-en', 'en-es', 'es-pt', 'pt-es')
$script:MinWindowsBuild = 19045   # Windows 10 22H2
$script:WslExe = Join-Path $env:windir 'System32\wsl.exe'

# Contexto de la instalación en curso (lo completan Set-InstallContext y las etapas).
$script:State = $null
$script:Dir = $null
$script:Prof = $null
$script:Plan = $null
$script:Title = 'Instalando Audio2text'
$script:Hint = 'No cierres esta ventana. Si hace falta algo, te lo pregunta acá.'
$script:LogPath = $null
$script:StageSeconds = @{}   # cuánto tardó cada etapa terminada
$script:TopPercent = 0.0
$script:Fancy = $false      # se puede dibujar el cuadro (Initialize-Screen)
$script:GpuName = ''
$script:Stage = 0
$script:StageStart = Get-Date
$script:ComposeFile = $null
$script:EnvFile = $null
$script:BenchSummary = @()
$script:HfTokenGiven = $false
$script:Warnings = New-Object System.Collections.Generic.List[string]

# Argumentos con que se llamó, para relanzar elevado.
$script:ForwardArgs = @()
foreach ($key in $PSBoundParameters.Keys) {
  $value = $PSBoundParameters[$key]
  if ($value -is [System.Management.Automation.SwitchParameter]) {
    if ($value.IsPresent) { $script:ForwardArgs += "-$key" }
  }
  else { $script:ForwardArgs += "-$key"; $script:ForwardArgs += [string]$value }
}

# La rama también puede venir del .bat (variable A2T_REF). La ventana elevada no hereda las
# variables de entorno, así que se reenvía como argumento.
$script:RefExplicit = $PSBoundParameters.ContainsKey('Ref')
if (-not $script:RefExplicit -and $env:A2T_REF) {
  $Ref = $env:A2T_REF
  $script:RefExplicit = $true
  $script:ForwardArgs += @('-Ref', $Ref)
}

# ---------------------------------------------------------------------------------------------
# Utilidades generales
# ---------------------------------------------------------------------------------------------
function New-ExitError {
  # Termina el instalador con un código de salida y un mensaje, sin tratarlo como falla de etapa.
  param([int]$Code, [string]$Message)
  $e = New-Object System.Exception $Message
  $e.Data['A2TExitCode'] = $Code
  return $e
}

function Write-Mark {
  # Una marca de color y el texto al lado. Con el cuadro en pantalla va solo al log.
  param([string]$Mark, [ConsoleColor]$Color, [string]$Text)
  Write-Log "  $Mark $Text"
  if (Test-ScreenLive) { return }
  Write-Host "  $Mark " -ForegroundColor $Color -NoNewline
  Write-Host $Text
}
function Write-Ok([string]$Text) { Write-Mark '√' Green $Text }
function Write-Warn([string]$Text) { Write-Mark '!' Yellow $Text; $script:Warnings.Add($Text) }
# Después de un error viene una pregunta o el final: el cuadro se saca para que se lea.
function Write-Bad([string]$Text) { Hide-Screen; Write-Mark '×' Red $Text }
function Write-Heading([string]$Text) { Write-Ui ''; Write-Ui "  $Text" -ForegroundColor White }
function Write-Wrapped {
  # Texto largo cortado por palabras al ancho de la ventana.
  param([string[]]$Lines, [string]$Indent = '  ')
  $width = 100
  try { if ($Host.UI.RawUI.WindowSize.Width -gt 0) { $width = [math]::Min(100, $Host.UI.RawUI.WindowSize.Width - 1) } } catch { }
  foreach ($l in $Lines) { foreach ($part in (Split-Text ($Indent + $l) $width)) { Write-Ui $part } }
}

function Write-Utf8NoBom {
  param([string]$Path, [string]$Text)
  $parent = Split-Path -Parent $Path
  if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  [IO.File]::WriteAllText($Path, $Text, (New-Object Text.UTF8Encoding $false))
}

function Read-Choice {
  param([string]$Title, [string[]]$Options)
  Hide-Screen
  Write-Ui ''
  Write-Ui "  $Title" -ForegroundColor White
  for ($i = 0; $i -lt $Options.Count; $i++) { Write-Ui ('    {0}) {1}' -f ($i + 1), $Options[$i]) }
  while ($true) {
    $answer = Read-Host '  Elegí una opción'
    $n = 0
    if ([int]::TryParse($answer, [ref]$n) -and $n -ge 1 -and $n -le $Options.Count) {
      Write-Ui "  Elegido: $($Options[$n - 1])"
      return $n
    }
  }
}

function Read-YesNo {
  param([string]$Question, [bool]$Default = $true)
  Hide-Screen
  $suffix = if ($Default) { '[S/n]' } else { '[s/N]' }
  while ($true) {
    $answer = ([string](Read-Host "$Question $suffix")).Trim().ToLower()
    Write-Log "$Question $answer"
    if ($answer -eq '') { return $Default }
    if (@('s', 'si', 'sí', 'y', 'yes') -contains $answer) { return $true }
    if (@('n', 'no') -contains $answer) { return $false }
  }
}

function Test-IsAdmin {
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Invoke-Silent {
  # Ejecuta un programa sin escribir su salida en la consola ni en el log.
  param([string]$FilePath, [string[]]$ArgumentList, [hashtable]$Environment)
  try {
    return (Invoke-Logged -FilePath $FilePath -ArgumentList $ArgumentList -Environment $Environment -LogWriter { param($l) })
  }
  catch { return @{ ExitCode = -1; Tail = @($_.Exception.Message) } }
}

function Get-FolderBytes {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return [long]0 }
  # Suma a mano: con la carpeta vacía, Measure-Object no devuelve nada en PS 5.1 y leer .Sum
  # falla en modo estricto.
  $total = [long]0
  foreach ($f in @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue)) { $total += $f.Length }
  return $total
}

function Test-Internet {
  try {
    $req = [Net.HttpWebRequest]::Create('https://github.com/')
    $req.Method = 'HEAD'
    $req.Timeout = 10000
    $req.UserAgent = 'Audio2text-instalador'
    $resp = $req.GetResponse()
    $resp.Close()
    return $true
  }
  catch [Net.WebException] {
    if ($_.Exception.Response) { $_.Exception.Response.Close(); return $true }
    return $false
  }
  catch { return $false }
}

# ---------------------------------------------------------------------------------------------
# Avance
# ---------------------------------------------------------------------------------------------
function Set-InstallContext {
  param([string]$InstallMode)
  $script:Prof = Get-ModeProfile -Mode $InstallMode
  $script:Plan = Get-StagePlan -Mode $InstallMode
  $script:Title = if ($InstallMode -eq 'Gpu') { "Instalando para GPU ($($script:GpuName))" } else { 'Instalando para CPU' }
  if ($script:Dir) {
    $script:ComposeFile = Join-Path $script:Dir 'app\docker\docker-compose.yml'
    $script:EnvFile = Join-Path $script:Dir 'app\docker\.env'
  }
}

function Start-Stage {
  param([int]$Number)
  if ($script:Stage -ge 1 -and $script:Stage -lt $Number) { $script:StageSeconds[$script:Stage] = ((Get-Date) - $script:StageStart).TotalSeconds }
  $script:Stage = $Number
  $script:StageStart = Get-Date
  $name = $script:Plan[$Number - 1].Name
  if ($script:Fancy) {
    Write-Log ''
    Write-Log "Etapa $Number de $($script:Plan.Count): $name"
    # La primera etapa hace preguntas: va con mensajes comunes.
    if ($Number -eq 1) { Write-Host ''; Write-Host "  $name" -ForegroundColor White }
  }
  else { Write-Ui ''; Write-Ui "Etapa $Number de $($script:Plan.Count): $name" -ForegroundColor Cyan }
  Update-StageProgress -Fraction 0 -Status 'Empezando…'
}

function Update-StageProgress {
  param([double]$Fraction, [string]$Status, [double]$BytesPerSecond = 0, [long]$BytesRemaining = -1, [double]$RemainingSeconds = -1)
  if (-not $script:Plan -or $script:Stage -lt 2) { return }
  $f = [math]::Min([double]1.0, [math]::Max([double]0.0, $Fraction))
  $elapsed = ((Get-Date) - $script:StageStart).TotalSeconds
  $overall = Get-OverallPercent -Plan $script:Plan -CurrentStage $script:Stage -StageFraction $f
  $eta = Get-EtaSeconds -Plan $script:Plan -CurrentStage $script:Stage -StageFraction $f -StageElapsedSeconds $elapsed -BytesPerSecond $BytesPerSecond -BytesRemaining $BytesRemaining -StageRemainingSeconds $RemainingSeconds
  # Un reintento no hace retroceder la barra.
  $script:TopPercent = [math]::Max([double]$script:TopPercent, [double]$overall)
  if (-not $Status) { $Status = 'Trabajando…' }
  $steps = foreach ($s in $script:Plan) {
    [pscustomobject]@{
      Name    = $s.Name
      State   = $(if ($s.Number -lt $script:Stage) { 'done' } elseif ($s.Number -eq $script:Stage) { 'active' } else { 'pending' })
      Seconds = $(if ($script:StageSeconds.ContainsKey($s.Number)) { $script:StageSeconds[$s.Number] } else { 0 })
    }
  }
  Show-Screen -Frame @{
    Title = $script:Title; Steps = @($steps); Status = $Status; Percent = $script:TopPercent; EtaSeconds = $eta
    Warnings = @($script:Warnings); Hint = $script:Hint; LogPath = $script:LogPath
  }
}

# ---------------------------------------------------------------------------------------------
# Descargas
# ---------------------------------------------------------------------------------------------
function Save-UrlToFile {
  param([string]$Url, [string]$OutFile, [double]$From, [double]$To, [string]$Label)
  $req = [Net.HttpWebRequest]::Create($Url)
  $req.UserAgent = 'Audio2text-instalador'
  $req.Timeout = 30000
  $req.ReadWriteTimeout = 120000
  $req.AllowAutoRedirect = $true
  $resp = $req.GetResponse()
  try {
    $total = [long]$resp.ContentLength
    $inStream = $resp.GetResponseStream()
    $outStream = [IO.File]::Create($OutFile)
    $done = [long]0
    try {
      $buffer = New-Object byte[] (1MB)
      $clock = [Diagnostics.Stopwatch]::StartNew()
      $samples = New-Object System.Collections.ArrayList
      $lastUi = -1.0
      while (($read = $inStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
        $outStream.Write($buffer, 0, $read)
        $done += $read
        $t = $clock.Elapsed.TotalSeconds
        if ($t - $lastUi -ge 1) {
          $lastUi = $t
          [void]$samples.Add(@{ T = $t; Bytes = $done })
          while ($samples.Count -gt 120) { $samples.RemoveAt(0) }
          $rate = [double](Get-RollingRate -Samples $samples.ToArray())
          if ($total -gt 0) {
            $f = $From + ($To - $From) * ($done / $total)
            $status = '{0}: {1:0} de {2:0} MB · {3:0.0} MB/s' -f $Label, ($done / 1MB), ($total / 1MB), ($rate / 1MB)
            Update-StageProgress -Fraction $f -Status $status -BytesPerSecond $rate -BytesRemaining ($total - $done)
          }
          else {
            $status = '{0}: {1:0} MB · {2:0.0} MB/s' -f $Label, ($done / 1MB), ($rate / 1MB)
            Update-StageProgress -Fraction ($From + ($To - $From) * 0.5) -Status $status
          }
        }
      }
    }
    finally {
      $outStream.Dispose()
      $inStream.Dispose()
    }
    if ($total -gt 0 -and $done -ne $total) { throw "descarga incompleta ($done de $total bytes)" }
    Write-Ui ('Descargado {0}: {1:0.0} MB' -f $Label, ($done / 1MB))
  }
  finally { $resp.Close() }
}

function Invoke-Download {
  param([string]$Url, [string]$OutFile, [string]$StageName, [string]$Label, [double]$From = 0, [double]$To = 1)
  Write-Ui "Descargando $Label desde $Url"
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    try {
      Save-UrlToFile -Url $Url -OutFile $OutFile -From $From -To $To -Label $Label
      return
    }
    catch {
      $why = $_.Exception.Message
      if ($attempt -ge 3) {
        throw (New-StageError -Stage $StageName -Message "No se pudo descargar $Label ($Url): $why. Revisá la conexión a internet y volvé a ejecutar el instalador.")
      }
      Write-Ui "La descarga falló ($why). Reintento $($attempt + 1) de 3 en 5 s…" -ForegroundColor Yellow
      Start-Sleep -Seconds 5
    }
  }
}

# ---------------------------------------------------------------------------------------------
# Reinicio y reanudación
# ---------------------------------------------------------------------------------------------
function Get-ResumeCommand {
  param([string[]]$ExtraArgs = @())
  $tail = ConvertTo-CommandLine (@('-Resume') + $ExtraArgs)
  $bat = $null
  if ($Launcher -and (Test-Path -LiteralPath $Launcher)) { $bat = $Launcher }
  elseif (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'Instalar-Audio2text.bat')) { $bat = Join-Path $PSScriptRoot 'Instalar-Audio2text.bat' }
  if ($bat) { return ('"{0}" {1}' -f $bat, $tail) }
  # Sin .bat: el .ps1 se eleva solo al arrancar.
  return ('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" {1}' -f $PSCommandPath, $tail)
}

function Register-Resume {
  param([string[]]$ExtraArgs = @())
  if (-not (Test-Path -Path $script:RunOnceKey)) { New-Item -Path $script:RunOnceKey | Out-Null }
  $cmd = Get-ResumeCommand -ExtraArgs $ExtraArgs
  Set-ItemProperty -Path $script:RunOnceKey -Name $script:RunOnceName -Value $cmd
  Write-Detail "Se registró la reanudación automática: $cmd"
}

function Unregister-Resume {
  if (Get-ItemProperty -Path $script:RunOnceKey -Name $script:RunOnceName -ErrorAction SilentlyContinue) {
    Remove-ItemProperty -Path $script:RunOnceKey -Name $script:RunOnceName -ErrorAction SilentlyContinue
  }
}

function Request-Restart {
  param([string]$Why, [string[]]$ExtraArgs = @())
  Hide-Screen
  if ($script:State) { Save-InstallState -Path $script:StatePath -State $script:State }
  Register-Resume -ExtraArgs $ExtraArgs
  Write-Ui ''
  Write-Ui "Hace falta reiniciar Windows $Why" -ForegroundColor Yellow
  Write-Ui 'Después del reinicio, al iniciar sesión, el instalador sigue solo (va a pedir permiso de administrador).' -ForegroundColor Yellow
  Write-Ui 'Si preferís reiniciar más tarde, cerrá esta ventana: el instalador va a seguir en el próximo inicio de sesión.' -ForegroundColor Yellow
  [void](Read-Host 'Guardá tu trabajo y presioná Enter para reiniciar ahora')
  Write-Ui 'Reiniciando…'
  Restart-Computer -Force
  throw (New-ExitError -Code 0 -Message 'Windows se está reiniciando; la instalación sigue después.')
}

# ---------------------------------------------------------------------------------------------
# Etapa 1: detección, carpeta y verificaciones
# ---------------------------------------------------------------------------------------------
function Write-DetectionLog {
  param([hashtable]$Facts)
  Write-Ui '    Datos del equipo'
  Write-Ui ('      Windows: {0} (build {1}), 64 bits: {2}' -f $Facts.WindowsCaption, $Facts.WindowsBuild, $(if ($Facts.Is64Bit) { 'sí' } else { 'no' }))
  Write-Ui ('      RAM: {0} GB' -f $Facts.RamGB)
  $gpus = if (@($Facts.Gpus).Count -gt 0) { ($Facts.Gpus -join '; ') } else { 'ninguna' }
  Write-Ui "      Placas de video: $gpus"
  if ($Facts.NvidiaSmiFound) {
    $smi = if ($Facts.NvidiaSmiText) { $Facts.NvidiaSmiText } else { '(sin salida)' }
    Write-Detail "      nvidia-smi: $smi"
  }
  else { Write-Detail '      nvidia-smi: no encontrado' }
  if ($Facts.Nvidia) {
    $cap = if ($Facts.Nvidia.ContainsKey('ComputeCapability') -and $Facts.Nvidia.ComputeCapability) { $Facts.Nvidia.ComputeCapability } else { 'no informada' }
    Write-Ui ('      Driver NVIDIA: {0} · VRAM: {1} MiB · Compute capability: {2}' -f $Facts.Nvidia.DriverVersion, $Facts.Nvidia.VramMiB, $cap)
  }
}

function Get-InstallDirInfo {
  param([string]$Path, [hashtable]$Facts)
  $full = $Path.Trim().Trim('"')
  if ($full -match '^[A-Za-z]:\\') {
    try { $full = [IO.Path]::GetFullPath($full) } catch { }
  }
  if ($full.Length -gt 3) { $full = $full.TrimEnd('\') }
  $letter = ''
  if ($full -match '^([A-Za-z]):') { $letter = $Matches[1].ToUpper() }
  $driveType = 0
  if ($letter -and $Facts.DriveTypes.ContainsKey($letter)) { $driveType = [int]$Facts.DriveTypes[$letter] }
  $exists = Test-Path -LiteralPath $full -PathType Container
  $isEmpty = $true
  if ($exists) { $isEmpty = (@(Get-ChildItem -LiteralPath $full -Force -ErrorAction SilentlyContinue).Count -eq 0) }
  $previous = $false
  if ($exists) { $previous = Test-Path -LiteralPath (Join-Path $full 'app\docker\.env') }
  $check = Test-InstallDirCandidate -Path $full -DriveType $driveType -IsEmpty $isEmpty -HasPreviousInstall $previous
  return @{ Path = $full; Drive = $letter; Check = $check }
}

function Test-FolderWritable {
  param([string]$Path)
  try {
    if (-not (Test-Path -LiteralPath $Path)) { New-Item -ItemType Directory -Path $Path -Force | Out-Null }
    $probe = Join-Path $Path ('.a2t-prueba-{0}.tmp' -f [guid]::NewGuid().ToString('N'))
    [IO.File]::WriteAllText($probe, 'ok')
    Remove-Item -LiteralPath $probe -Force
    return $true
  }
  catch { return $false }
}

function Select-InstallDirInteractive {
  $default = 'C:\Audio2text'
  try {
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = "¿Dónde instalar Audio2text? Elegí o creá una carpeta vacía (sugerida: $default)."
    $dialog.ShowNewFolderButton = $true
    $dialog.SelectedPath = if (Test-Path -LiteralPath $default) { $default } else { 'C:\' }
    $owner = New-Object System.Windows.Forms.Form
    $owner.TopMost = $true
    $result = $dialog.ShowDialog($owner)
    $owner.Dispose()
    if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) { return $dialog.SelectedPath }
  }
  catch {
    Write-Ui 'No se pudo abrir el selector de carpetas; la carpeta se pide por texto.' -ForegroundColor Yellow
  }
  $answer = [string](Read-Host "Carpeta de instalación (Enter = $default, 'salir' para cancelar)")
  if ($answer.Trim() -ieq 'salir') { throw (New-ExitError -Code 2 -Message 'Instalación cancelada.') }
  if (-not $answer.Trim()) { return $default }
  return $answer
}

function Resolve-InstallFolder {
  # Devuelve la info de la carpeta elegida y validada. Sin interacción si se pasó -InstallDir o es DryRun.
  param([hashtable]$Facts, [string]$Given, [object]$PreviousState)
  $interactive = -not $Given
  while ($true) {
    $candidate = if ($Given) { $Given } else { Select-InstallDirInteractive }
    $info = Get-InstallDirInfo -Path $candidate -Facts $Facts
    $resuming = $PreviousState -and ($PreviousState.InstallDir -ieq $info.Path)
    if ($resuming) {
      $info.Check = @{ Ok = $true; Reason = 'Instalación en curso.'; IsReinstall = $true }
    }
    if (-not $info.Check.Ok -and $interactive -and $info.Check.Reason -match 'vacía|raíz') {
      # Error común: elegir una carpeta con cosas o la raíz del disco. Se ofrece una subcarpeta.
      $sub = Get-InstallDirInfo -Path (Join-Path $info.Path 'Audio2text') -Facts $Facts
      if ($sub.Check.Ok -and (Read-YesNo "La carpeta $($info.Path) no sirve ($($info.Check.Reason)). ¿Instalar en $($sub.Path)?")) {
        $info = $sub
      }
    }
    if ($info.Check.Ok) {
      if (-not $DryRun -and -not (Test-FolderWritable -Path $info.Path)) {
        $info.Check = @{ Ok = $false; Reason = 'No se puede escribir en esa carpeta.'; IsReinstall = $false }
      }
    }
    if ($info.Check.Ok) { return $info }
    Write-Bad "Carpeta no válida: $($info.Path). $($info.Check.Reason)"
    if (-not $interactive) { throw (New-ExitError -Code 3 -Message "La carpeta de instalación no es válida: $($info.Check.Reason)") }
  }
}

function Resolve-ModeInteractive {
  # Devuelve @{ Result = <resultado de Resolve-InstallMode>; Facts = <datos actualizados> }.
  param([hashtable]$Facts, [bool]$Interactive, [string]$InstallPath)
  while ($true) {
    $r = Resolve-InstallMode -Gpus $Facts.Gpus -Nvidia $Facts.Nvidia -NvidiaSmiFound $Facts.NvidiaSmiFound -Requested $Mode
    if ($r.Mode -ne 'DriverNeeded' -or -not $Interactive) { return @{ Result = $r; Facts = $Facts } }

    $board = @($Facts.Gpus | Where-Object { $_ -match 'NVIDIA' } | Select-Object -First 1)
    $boardName = if ($board.Count -gt 0) { $board[0] } else { 'NVIDIA' }
    $driver = if ($Facts.Nvidia) { [string]$Facts.Nvidia.DriverVersion } else { 'no instalado o no responde' }
    Write-Ui ''
    Write-Ui 'Hay una placa NVIDIA, pero el driver no sirve para usarla con Docker.' -ForegroundColor Yellow
    Write-Ui "  Placa:          $boardName"
    Write-Ui "  Driver actual:  $driver"
    Write-Ui '  Driver mínimo:  570 (CUDA 12.8)'
    Write-Ui "  Motivo:         $($r.Reason)"
    $choice = Read-Choice -Title '¿Qué querés hacer?' -Options @(
      'Abrir la página oficial de drivers de NVIDIA (el modelo de la placa queda copiado)',
      'Seguir en modo CPU',
      'Salir')
    if ($choice -eq 3) { throw (New-ExitError -Code 2 -Message 'Instalación cancelada.') }
    if ($choice -eq 2) {
      Write-Ui 'Cambio de modo: se sigue en modo CPU por elección del usuario (falta el driver de NVIDIA).'
      return @{ Result = @{ Mode = 'Cpu'; Reason = "Se eligió seguir en modo CPU: $($r.Reason)"; Warnings = @() }; Facts = $Facts }
    }
    try { Set-Clipboard -Value ($boardName -replace '^NVIDIA\s+', '') } catch { }
    Start-Process $script:DriversUrl
    Write-Ui "Se abrió $($script:DriversUrl). El modelo de la placa quedó copiado: pegalo en la búsqueda."
    $next = Read-Choice -Title 'Cuando termines de instalar el driver:' -Options @(
      'Ya lo instalé, volver a verificar',
      'El driver pidió reiniciar: reiniciar ahora y retomar',
      'Seguir en modo CPU',
      'Salir')
    switch ($next) {
      1 { $Facts = Get-SystemFacts; Write-DetectionLog -Facts $Facts }
      2 { Request-Restart -Why 'para terminar de instalar el driver de NVIDIA.' -ExtraArgs @('-InstallDir', $InstallPath) }
      3 {
        Write-Ui 'Cambio de modo: se sigue en modo CPU por elección del usuario (falta el driver de NVIDIA).'
        return @{ Result = @{ Mode = 'Cpu'; Reason = "Se eligió seguir en modo CPU: $($r.Reason)"; Warnings = @() }; Facts = $Facts }
      }
      4 { throw (New-ExitError -Code 2 -Message 'Instalación cancelada.') }
    }
  }
}

function Test-Prerequisites {
  # Verificaciones de la etapa 1. Devuelve la lista de problemas que impiden instalar.
  param([hashtable]$Facts, [string]$InstallMode, [hashtable]$Folder, [bool]$CheckSpace)
  $problems = @()
  $prof = Get-ModeProfile -Mode $InstallMode
  Write-Ui ''
  Write-Ui 'Verificaciones:'

  if ($Facts.Is64Bit -and $Facts.WindowsBuild -ge $script:MinWindowsBuild) {
    Write-Ok "Windows de 64 bits, build $($Facts.WindowsBuild)"
  }
  else {
    $msg = "Se necesita Windows 10 22H2 (build $($script:MinWindowsBuild)) o Windows 11, de 64 bits. Este equipo: build $($Facts.WindowsBuild)."
    Write-Bad $msg; $problems += $msg
  }

  if (Test-IsAdmin) { Write-Ok 'Permisos de administrador' }
  elseif ($DryRun) { Write-Warn 'Sin permisos de administrador: al instalar de verdad se van a pedir (UAC).' }
  else { $msg = 'El instalador necesita permisos de administrador.'; Write-Bad $msg; $problems += $msg }

  # TotalPhysicalMemory descuenta la memoria reservada: una PC de 16 GB informa ~15,8 GB.
  $ram = [double]$Facts.RamGB
  if ($ram + 1 -lt $prof.MinRamGB) {
    $msg = 'RAM insuficiente: hay {0} GB y el modo {1} necesita {2} GB.' -f $ram, $InstallMode, $prof.MinRamGB
    Write-Bad $msg; $problems += $msg
  }
  elseif ($InstallMode -eq 'Cpu' -and $ram + 1 -lt 16) {
    Write-Warn ('RAM: {0} GB. Alcanza para el modo CPU, pero con menos de 16 GB los modelos grandes van a ir lentos.' -f $ram)
  }
  else { Write-Ok ('RAM: {0} GB' -f $ram) }

  $virtOk = $false
  try {
    $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction Stop
    $cpu = Get-CimInstance Win32_Processor -ErrorAction Stop | Select-Object -First 1
    $virtOk = [bool]$cs.HypervisorPresent -or [bool]$cpu.VirtualizationFirmwareEnabled
  }
  catch { $virtOk = $true }  # Si no se puede consultar, no se bloquea: WSL va a avisar.
  if ($virtOk) { Write-Ok 'Virtualización activa' }
  else {
    $msg = 'La virtualización está desactivada. Activá "Intel VT-x" o "AMD-V/SVM" en la BIOS/UEFI y volvé a ejecutar el instalador.'
    Write-Bad $msg; $problems += $msg
  }

  if ($CheckSpace) {
    $short = @(Get-SpaceShortfall -Mode $InstallMode -InstallDrive $Folder.Drive -FreeGB $Facts.FreeGB)
    if ($short.Count -eq 0) {
      $need = if ($Folder.Drive -eq 'C') { "C: {0} GB" -f ($prof.MinFreeGBInstall + $prof.MinFreeGBSystem) } else { "{0}: {1} GB y C: {2} GB" -f $Folder.Drive, $prof.MinFreeGBInstall, $prof.MinFreeGBSystem }
      Write-Ok "Espacio en disco suficiente (necesita $need)"
    }
    foreach ($s in $short) {
      $msg = "Falta espacio en {0}: hay {1} GB libres y se necesitan {2} GB (faltan {3} GB)." -f $s.Drive, $s.FreeGB, $s.NeededGB, ($s.NeededGB - $s.FreeGB)
      Write-Bad $msg; $problems += $msg
    }
  }
  else { Write-Ok 'Espacio en disco: no se verifica (reinstalación o instalación avanzada)' }

  if (Test-Internet) { Write-Ok 'Conexión a internet' }
  else { $msg = 'No hay conexión a internet (no responde github.com).'; Write-Bad $msg; $problems += $msg }

  return , $problems
}

function Write-StagePlan {
  param([string]$InstallMode)
  $plan = Get-StagePlan -Mode $InstallMode
  Write-Ui ''
  Write-Ui ("Plan de etapas (modo {0}):" -f $InstallMode.ToUpper())
  $total = 0
  foreach ($s in $plan) {
    Write-Ui ('  {0}. {1,-28} peso {2,2}%   referencia {3}' -f $s.Number, $s.Name, $s.Weight, (Format-Eta $s.ReferenceSeconds))
    $total += $s.ReferenceSeconds
  }
  Write-Ui ("Tiempo total estimado: {0}" -f (Format-Eta $total))
}

# ---------------------------------------------------------------------------------------------
# Docker
# ---------------------------------------------------------------------------------------------
function Update-DockerPaths {
  # Usa la instalación de Docker Desktop que exista (Program Files o por usuario).
  $found = Find-DockerDesktop -Candidates (Get-DockerDesktopCandidates)
  if (-not $found) { return $false }
  if ($found.Bin -ne $script:DockerBin) { Write-Detail "Docker Desktop encontrado en $($found.Dir)." }
  $script:DockerResources = $found.Resources
  $script:DockerBin = $found.Bin
  $script:DockerDesktopExe = $found.DesktopExe
  return $true
}

function Add-DockerToPath {
  # docker.exe busca sus credential helpers (docker-credential-desktop) en el PATH.
  if ((Test-Path -LiteralPath $script:DockerResources) -and ($env:PATH -notlike "*$($script:DockerResources)*")) {
    $env:PATH = "$($script:DockerResources);$env:PATH"
  }
}

function Get-ComposeArgs {
  return @(Get-ComposeBaseArgs -ComposeFile $script:ComposeFile -EnvFile $script:EnvFile -ComposeProfile $script:Prof.ComposeProfile)
}

function Invoke-Docker {
  param(
    [string[]]$Arguments,
    [string]$StageName,
    [scriptblock]$OnLine,
    [scriptblock]$OnTick,
    [int]$TickSeconds = 2,
    [hashtable]$Environment,
    [string[]]$Redact = @(),
    [scriptblock]$LogWriter,
    [switch]$NoThrow,
    [switch]$Quiet
  )
  $envVars = @{ COMPOSE_PROJECT_NAME = $script:ProjectName; BUILDKIT_PROGRESS = 'plain' }
  if ($Environment) { foreach ($k in $Environment.Keys) { $envVars[$k] = $Environment[$k] } }
  $params = @{ FilePath = $script:DockerBin; ArgumentList = $Arguments; Environment = $envVars; Redact = $Redact; TickSeconds = $TickSeconds }
  if ($OnLine) { $params.OnLine = $OnLine }
  if ($OnTick) { $params.OnTick = $OnTick }
  if ($Quiet) { $params.LogWriter = { param($l) } }
  elseif ($LogWriter) { $params.LogWriter = $LogWriter }
  $r = Invoke-Logged @params
  if (-not $NoThrow) {
    $shown = Protect-Text ('docker ' + (ConvertTo-CommandLine $Arguments)) $Redact
    Assert-Success -Result $r -Stage $StageName -Command $shown
  }
  return $r
}

function Test-DockerReady {
  if (-not (Test-Path -LiteralPath $script:DockerBin)) { return $false }
  $r = Invoke-Silent -FilePath $script:DockerBin -ArgumentList @('info', '--format', '{{.ServerVersion}}')
  return ($r.ExitCode -eq 0)
}

function Set-DockerAutoStart {
  # Docker Desktop arranca con Windows con la misma entrada que crea su opción "Start when you sign in".
  try {
    $current = Get-ItemProperty -Path $script:RunKey -Name 'Docker Desktop' -ErrorAction SilentlyContinue
    if ($current) { Write-Detail 'Docker Desktop ya arranca con Windows.'; return }
    Set-ItemProperty -Path $script:RunKey -Name 'Docker Desktop' -Value ('"{0}"' -f $script:DockerDesktopExe)
    Write-Detail 'Docker Desktop va a arrancar con Windows.'
  }
  catch { Write-Warn "No se pudo configurar el arranque de Docker Desktop con Windows: $($_.Exception.Message)" }
}

function Switch-ToCpuMode {
  param([string]$Reason)
  Write-Ui "Cambio de modo: GPU -> CPU. Motivo: $Reason" -ForegroundColor Yellow
  $script:State.Mode = 'Cpu'
  $script:State.ModeReason = $Reason
  Reset-StagesFrom -State $script:State -Number 5
  Save-InstallState -Path $script:StatePath -State $script:State
  Set-InstallContext -InstallMode 'Cpu'
}

# ---------------------------------------------------------------------------------------------
# Etapas 2 a 9
# ---------------------------------------------------------------------------------------------
function Invoke-StageWsl {
  $stageName = 'WSL2'
  $envVars = @{ WSL_UTF8 = '1' }
  if (-not (Test-Path -LiteralPath $script:WslExe)) {
    throw (New-StageError -Stage $stageName -Message "No se encontró $($script:WslExe). Actualizá Windows (Windows Update) y volvé a ejecutar el instalador.")
  }
  Update-StageProgress -Fraction 0.1 -Status 'Revisando WSL…'
  $status = Invoke-Silent -FilePath $script:WslExe -ArgumentList @('--status') -Environment $envVars
  if ($status.ExitCode -eq 0) {
    $version = Get-WslVersion
    $versionText = if ($version) { "$version" } else { 'desconocida' }
    Write-Ui "WSL ya está instalado (versión $versionText; Docker Desktop necesita $($script:MinWslVersion) o más nueva)."
    Update-StageProgress -Fraction 0.4 -Status 'Actualizando WSL…'
    $r = Invoke-Logged -FilePath $script:WslExe -ArgumentList @('--update') -Environment $envVars
    if ($r.ExitCode -ne 0) {
      # wsl --update consulta un servidor que a veces responde 403 (límite de consultas o proxy).
      Write-Ui 'wsl --update falló; se prueba descargando desde GitHub (--web-download)…' -ForegroundColor Yellow
      $r = Invoke-Logged -FilePath $script:WslExe -ArgumentList @('--update', '--web-download') -Environment $envVars
    }
    if ($r.ExitCode -eq 0) { Write-Ok 'WSL2 instalado y actualizado'; return }
    if ($version -and $version -ge $script:MinWslVersion) {
      # La actualización es opcional: la versión instalada ya alcanza.
      Write-Warn "No se pudo actualizar WSL (código $($r.ExitCode)), pero la versión instalada ($version) alcanza. Se sigue."
      return
    }
    Assert-Success -Result $r -Stage $stageName -Command 'wsl --update'
  }
  Update-StageProgress -Fraction 0.3 -Status 'Instalando WSL2 (puede tardar unos minutos)…'
  $all = New-Object System.Collections.Generic.List[string]
  $r = Invoke-Logged -FilePath $script:WslExe -ArgumentList @('--install', '--no-distribution') -Environment $envVars -OnLine { param($l) $all.Add(($l -replace "`0", '')) }
  Assert-Success -Result $r -Stage $stageName -Command 'wsl --install --no-distribution'
  $after = Invoke-Silent -FilePath $script:WslExe -ArgumentList @('--status') -Environment $envVars
  if ($after.ExitCode -ne 0 -or (($all -join ' ') -match 'reinici|restart|reboot')) {
    Request-Restart -Why 'para terminar de activar WSL2.'
  }
  Write-Ok 'WSL2 instalado'
}

function Invoke-StageDockerDesktop {
  $stageName = 'Docker Desktop'
  if (Update-DockerPaths) { Write-Ok "Docker Desktop ya está instalado ($($script:DockerBin))"; return }
  $installer = Join-Path $env:TEMP 'DockerDesktopInstaller.exe'
  Invoke-Download -Url $script:DockerInstallerUrl -OutFile $installer -StageName $stageName -Label 'Docker Desktop' -From 0 -To 0.75
  Update-StageProgress -Fraction 0.78 -Status 'Instalando Docker Desktop (puede tardar varios minutos)…'
  $t0 = Get-Date
  # Literales double: [math]::Min(1, 0.3) en PS 5.1 elige la sobrecarga int y devuelve 0.
  $tick = { $s = ((Get-Date) - $t0).TotalSeconds; Update-StageProgress -Fraction (0.78 + 0.2 * [math]::Min([double]1.0, $s / 400.0)) -Status ('Instalando Docker Desktop… {0:0} s' -f $s) }
  $r = Invoke-Logged -FilePath $installer -ArgumentList @('install', '--quiet', '--accept-license', '--backend=wsl-2') -OnTick $tick -TickSeconds 2
  Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
  if ($r.ExitCode -eq 3010) {
    Complete-Stage -State $script:State -Number 3
    Request-Restart -Why 'para terminar de instalar Docker Desktop.'
  }
  Assert-Success -Result $r -Stage $stageName -Command '"Docker Desktop Installer.exe" install --quiet --accept-license --backend=wsl-2'
  if (-not (Update-DockerPaths)) {
    throw (New-StageError -Stage $stageName -Message 'El instalador de Docker Desktop terminó bien, pero no se encontró docker.exe.')
  }
  Write-Ok 'Docker Desktop instalado'
}

function Invoke-StageDockerStart {
  param([switch]$SkipGpuTest)
  $stageName = 'Arranque de Docker'
  [void](Update-DockerPaths)
  Add-DockerToPath
  if (-not (Test-Path -LiteralPath $script:DockerBin)) {
    throw (New-StageError -Stage $stageName -Message "No se encontró $($script:DockerBin). Volvé a ejecutar el instalador para reinstalar Docker Desktop.")
  }
  Update-StageProgress -Fraction 0.1 -Status 'Comprobando Docker…'
  if (-not (Test-DockerReady)) {
    if (Test-Path -LiteralPath $script:DockerDesktopExe) {
      # Se abre a través del Explorador para que Docker Desktop no quede corriendo como administrador.
      Start-Process -FilePath 'explorer.exe' -ArgumentList ('"{0}"' -f $script:DockerDesktopExe)
    }
    $ok = Wait-Until -Condition { Test-DockerReady } -TimeoutSeconds 300 -IntervalSeconds 5 -Message 'Esperando a Docker…'
    if (-not $ok) {
      throw (New-StageError -Stage $stageName -Message 'Docker no respondió en 5 minutos. Abrí Docker Desktop, esperá a que indique "Engine running" y volvé a ejecutar el instalador.')
    }
  }
  Write-Ok 'Docker responde'
  Set-DockerAutoStart
  if ($SkipGpuTest -or $script:State.Mode -ne 'Gpu') { return }

  while ($true) {
    Update-StageProgress -Fraction 0.5 -Status 'Probando la GPU dentro de Docker…'
    $r = Invoke-Docker -Arguments @('run', '--rm', '--gpus', 'all', $script:GpuTestImage, 'nvidia-smi') -StageName $stageName -NoThrow
    if ($r.ExitCode -eq 0) { Write-Ok 'La GPU funciona dentro de Docker'; return }
    Write-Bad "La prueba de GPU dentro de Docker falló (código $($r.ExitCode))."
    foreach ($l in $r.Tail) { Write-Ui "    $l" -ForegroundColor Yellow }
    $choice = Read-Choice -Title '¿Qué querés hacer?' -Options @(
      'Reintentar (por ejemplo, después de reiniciar Docker Desktop)',
      'Seguir en modo CPU',
      'Salir')
    if ($choice -eq 2) { Switch-ToCpuMode -Reason 'La prueba de GPU dentro de Docker falló y se eligió seguir en modo CPU.'; return }
    if ($choice -eq 3) { throw (New-ExitError -Code 2 -Message 'Instalación cancelada.') }
  }
}

function Invoke-StageCode {
  # Sin -Url baja la rama guardada en el estado. Con -KeepPrevious (actualizador) la carpeta app\
  # anterior queda en app-anterior\ para poder volver.
  param([string]$Url, [string]$Label, [switch]$KeepPrevious)
  $stageName = 'Descarga de la app'
  if (-not $Url) {
    $Url = "https://codeload.github.com/$($script:Repo)/zip/refs/heads/$($script:State.Ref)"
    $Label = $script:State.Ref
  }
  $zip = Join-Path $env:TEMP 'audio2texto-codigo.zip'
  Invoke-Download -Url $Url -OutFile $zip -StageName $stageName -Label "código ($Label)" -From 0 -To 0.6

  Update-StageProgress -Fraction 0.65 -Status 'Descomprimiendo…'
  # Se descomprime en la misma unidad que la carpeta final, para poder moverla sin copiar.
  $staging = Join-Path $script:Dir '.app-nueva'
  if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
  # .NET directo y no Expand-Archive: no depende de qué módulo Archive cargue la sesión.
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, $staging)
  Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
  $top = @(Get-ChildItem -LiteralPath $staging -Directory)
  if ($top.Count -ne 1 -or -not (Test-Path -LiteralPath (Join-Path $top[0].FullName 'docker\docker-compose.yml'))) {
    throw (New-StageError -Stage $stageName -Message 'El .zip descargado no tiene la estructura esperada (falta docker\docker-compose.yml).')
  }

  Update-StageProgress -Fraction 0.8 -Status 'Reemplazando el código y conservando la configuración…'
  $appDir = Join-Path $script:Dir 'app'
  $oldEnv = $null
  if (Test-Path -LiteralPath $script:EnvFile) {
    $oldEnv = [IO.File]::ReadAllText($script:EnvFile)
    # Copia de seguridad: el .env tiene la contraseña de la base de datos.
    Write-Utf8NoBom -Path (Join-Path $script:Dir 'env-respaldo.txt') -Text $oldEnv
  }
  if (Test-Path -LiteralPath $appDir) {
    if ($KeepPrevious) {
      $previousDir = Join-Path $script:Dir 'app-anterior'
      if (Test-Path -LiteralPath $previousDir) { Remove-Item -LiteralPath $previousDir -Recurse -Force }
      try { Move-Item -LiteralPath $appDir -Destination $previousDir }
      catch {
        throw (New-StageError -Stage $stageName -Message "No se pudo reemplazar $appDir porque otro programa la está usando. Cerrá las ventanas del Explorador, las terminales y los editores abiertos en esa carpeta, y volvé a actualizar. Detalle: $($_.Exception.Message)")
      }
      $script:Upd.CodeSwapped = $true
    }
    else { Remove-Item -LiteralPath $appDir -Recurse -Force }
  }
  Move-Item -LiteralPath $top[0].FullName -Destination $appDir
  Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue

  # Trabajos en <carpeta>\data. Una instalación anterior sin DATA_HOST_DIR los tiene en el volumen
  # app_data: se respeta, para no dejar a la base de datos apuntando a archivos que ya no ve.
  $mergeArgs = @{ ExistingText = $oldEnv; Mode = $script:State.Mode; ModelsDir = (Join-Path $script:Dir 'models') }
  if (-not $oldEnv -or $oldEnv -match '(?m)^DATA_HOST_DIR=') { $mergeArgs.DataDir = (Join-Path $script:Dir 'data') }
  else { Write-Warn 'La instalación anterior guarda los trabajos en el volumen de Docker app_data; se dejan ahí.' }
  $text = Merge-DockerEnv @mergeArgs
  if ($text -notmatch '(?m)^COMPOSE_PROJECT_NAME=') { $text += "COMPOSE_PROJECT_NAME=$($script:ProjectName)`n" }
  Write-Utf8NoBom -Path $script:EnvFile -Text $text
  foreach ($sub in 'models', 'data', 'benchmarks') {
    $p = Join-Path $script:Dir $sub
    if (-not (Test-Path -LiteralPath $p)) { New-Item -ItemType Directory -Path $p -Force | Out-Null }
  }
  Write-Ok "Código en $appDir y configuración del modo $($script:State.Mode) en app\docker\.env"
}

function Invoke-StageBuild {
  $stageName = 'Construcción de la app'
  # Docker hace varios pasos a la vez. Se muestra el último que empezó y sigue en curso.
  $progress = @{ Seen = @{}; Open = (New-Object System.Collections.Specialized.OrderedDictionary); Parts = @{} }
  $onLine = {
    param($line)
    $b = ConvertFrom-BuildLine $line
    if (-not $b) { return }
    if ($b.Kind -eq 'end') {
      $progress.Open.Remove($b.Id)
      foreach ($part in $progress.Parts.Values) { if ($part.Id -eq $b.Id) { $part.Done = $true } }
      return
    }
    $progress.Open[$b.Id] = $b.Text
    if ($b.Part -and (-not $progress.Parts.ContainsKey($b.Part) -or $progress.Parts[$b.Part].Id -ne $b.Id)) { $progress.Parts[$b.Part] = @{ Id = $b.Id; Start = (Get-Date); Done = $false } }
    if ($b.Key -and (-not $progress.Seen.ContainsKey($b.Key) -or $b.Ratio -gt $progress.Seen[$b.Key])) { $progress.Seen[$b.Key] = $b.Ratio }
  }
  $onTick = {
    $sum = 0.0
    foreach ($v in $progress.Seen.Values) { $sum += $v }
    # Se construyen 3 etapas de Dockerfile: web-builder y api (imagen api) y el worker.
    $steps = $sum / [math]::Max(3, $progress.Seen.Count)
    $known = @{ Steps = $steps; Mode = $script:State.Mode }
    foreach ($name in $progress.Parts.Keys) {
      $known["$($name)Seconds"] = ((Get-Date) - $progress.Parts[$name].Start).TotalSeconds
      $known["$($name)Done"] = $progress.Parts[$name].Done
    }
    $build = Get-BuildProgress @known
    $status = 'Preparando la construcción'
    if ($progress.Open.Count -gt 0) { $status = [string]$progress.Open[$progress.Open.Count - 1] }
    Update-StageProgress -Fraction ([math]::Min(0.99, $build.Fraction)) -Status $status -RemainingSeconds $build.RemainingSeconds
  }
  $buildArgs = (Get-ComposeArgs) + @('build')
  for ($attempt = 1; $attempt -le 2; $attempt++) {
    $r = Invoke-Docker -Arguments $buildArgs -StageName $stageName -OnLine $onLine -OnTick $onTick -NoThrow
    if ($r.ExitCode -eq 0) { Write-Ok 'App construida'; return }
    if ($attempt -eq 1) { Write-Ui 'La construcción falló; se reintenta una vez (puede ser un corte de red)…' -ForegroundColor Yellow; $progress.Open.Clear(); $progress.Parts.Clear() }
  }
  Assert-Success -Result $r -Stage $stageName -Command ('docker ' + (ConvertTo-CommandLine $buildArgs))
}

function Read-HfToken {
  Hide-Screen
  Write-Ui ''
  Write-Ui 'Identificación de hablantes (pyannote): hace falta un token de Hugging Face.' -ForegroundColor Cyan
  Write-Ui '  1. Creá un token de lectura en https://huggingface.co/settings/tokens'
  Write-Ui '  2. Aceptá las condiciones en https://huggingface.co/pyannote/speaker-diarization-community-1'
  Write-Ui '  El token no se guarda en disco ni en el log.'
  while ($true) {
    $secure = Read-Host -AsSecureString 'Pegá el token con clic derecho (no se muestra) o presioná Enter para seguir sin identificación de hablantes'
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    if ($null -eq $plain) { $plain = '' }
    $plain = $plain.Trim()
    if (-not $plain) { return '' }

    $formatProblem = Test-HfTokenFormat -Token $plain
    if ($formatProblem) { Write-Bad $formatProblem; continue }

    # Sin switch: dentro de un switch, break y continue actúan sobre el switch y no sobre el bucle.
    $verify = $true
    while ($verify) {
      Write-Ui 'Verificando el token con Hugging Face…'
      $check = Get-HfTokenAccess -StatusCode (Get-HfTokenStatusCode -Token $plain)
      if ($check.Result -eq 'Ok') { Write-Ok $check.Message; return $plain }
      if ($check.Result -eq 'Unknown') { Write-Warn "$($check.Message) Se usa igual; si falla, se va a pedir de nuevo."; return $plain }
      Write-Bad $check.Message
      $verify = $false
      if ($check.Result -eq 'NotAccepted') {
        $choice = Read-Choice -Title '¿Qué querés hacer?' -Options @('Ya acepté las condiciones: verificar de nuevo', 'Ingresar otro token', 'Seguir sin identificación de hablantes')
        if ($choice -eq 3) { return '' }
        $verify = ($choice -eq 1)
      }
    }
  }
}

function Get-HfTokenStatusCode {
  # Pide (sin descargar) un archivo del modelo de pyannote con el token. Devuelve el código HTTP o 0 si no hubo respuesta.
  param([string]$Token)
  $req = [System.Net.HttpWebRequest]::Create("https://huggingface.co/$($script:PyannoteRepo)/resolve/main/config.yaml")
  $req.Method = 'HEAD'
  $req.AllowAutoRedirect = $false   # Con acceso, Hugging Face redirige al archivo: alcanza con ver el 302.
  $req.Timeout = 20000
  $req.UserAgent = 'Audio2text-instalador'
  $req.Headers.Add('Authorization', "Bearer $Token")
  $resp = $null
  try {
    $resp = $req.GetResponse()
    return [int]$resp.StatusCode
  }
  catch [System.Net.WebException] {
    if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
    return 0
  }
  catch { return 0 }
  finally { if ($resp) { $resp.Close() } }
}

function Get-ModelsMarkerPath { return (Join-Path $script:Dir ("models\.instalador-{0}.ok" -f $script:State.Mode.ToLower())) }

function Invoke-StageModels {
  $stageName = 'Modelos'
  $modelsDir = Join-Path $script:Dir 'models'
  if (-not (Test-Path -LiteralPath $modelsDir)) { New-Item -ItemType Directory -Path $modelsDir -Force | Out-Null }
  # pyannote ya bajado (reinstalación o actualización): no hace falta pedir el token otra vez.
  $pyannoteDir = Join-Path $modelsDir 'diarization\pyannote-speaker-diarization-community-1'
  $pyannoteReady = (Test-Path -LiteralPath $pyannoteDir) -and (@(Get-ChildItem -LiteralPath $pyannoteDir -Force -ErrorAction SilentlyContinue).Count -gt 0)
  $token = if ($pyannoteReady) { '' } else { Read-HfToken }
  $script:HfTokenGiven = $pyannoteReady -or [bool]$token
  $expected = [long]$script:Prof.ExpectedModelBytes
  if ($pyannoteReady) { Write-Ok 'pyannote (identificación de hablantes) ya está descargado' }
  elseif (-not $token) {
    $expected -= [long]$script:Prof.ModelSizeBytes['pyannote-community-1']
    Write-Warn 'Sin token de Hugging Face: la identificación de hablantes no va a estar disponible.'
  }
  $startBytes = Get-FolderBytes -Path $modelsDir
  $samples = New-Object System.Collections.ArrayList
  $t0 = Get-Date
  $tick = {
    $now = Get-FolderBytes -Path $modelsDir
    $t = ((Get-Date) - $t0).TotalSeconds
    [void]$samples.Add(@{ T = $t; Bytes = $now })
    while ($samples.Count -gt 60) { $samples.RemoveAt(0) }
    $rate = [double](Get-RollingRate -Samples $samples.ToArray())
    $remaining = [math]::Max([long]0, $expected - $now)
    $status = 'Modelos: {0:0} de ~{1:0} MB · {2:0.0} MB/s' -f ($now / 1MB), ($expected / 1MB), ($rate / 1MB)
    $f = if ($expected -gt 0) { [double]$now / $expected } else { 0 }
    Update-StageProgress -Fraction ([math]::Min(0.99, $f)) -Status $status -BytesPerSecond $rate -BytesRemaining $remaining
  }
  # Contenedor temporal del worker: la carpeta de modelos se monta con escritura en /models-rw
  # (en la operación normal /models es de solo lectura).
  $runBase = (Get-ComposeArgs) + @('run', '--rm', '--no-deps',
    '-e', 'HF_HUB_OFFLINE=0',
    '-e', 'MODELS_DIR=/models-rw',
    '-e', 'ARGOS_PACKAGES_DIR=/models-rw/translation/argos-opus',
    '-v', "$($modelsDir):/models-rw")
  $worker = $script:Prof.WorkerService

  Write-Ui "Descargando los modelos de Whisper: $($script:Prof.DownloadModels -join ', ')"
  $whisperArgs = $runBase + @($worker, 'python', 'scripts/download_models.py', '--models') + $script:Prof.DownloadModels
  [void](Invoke-Docker -Arguments $whisperArgs -StageName $stageName -OnTick $tick)

  while ($token) {
    Write-Ui 'Descargando pyannote-community-1 (identificación de hablantes)…'
    $pyArgs = $runBase + @('-e', 'HF_TOKEN', $worker, 'python', 'scripts/download_models.py', '--models', 'pyannote-community-1')
    $r = Invoke-Docker -Arguments $pyArgs -StageName $stageName -OnTick $tick -Environment @{ HF_TOKEN = $token } -Redact @($token) -NoThrow
    if ($r.ExitCode -eq 0) { break }
    Write-Bad 'No se pudo descargar pyannote. Suele pasar si el token no es válido o no se aceptaron las condiciones del modelo.'
    $choice = Read-Choice -Title '¿Qué querés hacer?' -Options @('Probar con otro token', 'Seguir sin identificación de hablantes')
    if ($choice -eq 2) {
      $token = ''
      $script:HfTokenGiven = $false
      Write-Warn 'Se sigue sin identificación de hablantes.'
      break
    }
    $token = Read-HfToken
  }
  $token = $null

  Write-Ui "Descargando los paquetes de traducción Argos ($($script:ArgosPairs -join ', '))…"
  $argosArgs = $runBase + @($worker, 'python', 'scripts/download_models.py', '--models', 'argos', '--argos-pairs') + $script:ArgosPairs
  [void](Invoke-Docker -Arguments $argosArgs -StageName $stageName -OnTick $tick)

  $translators = @($script:Prof.TranslationModels)
  if ($translators.Count -gt 0) {
    Write-Ui 'Descargando el traductor de mejor calidad (Hy-MT3, ~3,6 GB)…'
    $trArgs = $runBase + @($worker, 'python', 'scripts/download_models.py', '--models') + $translators
    $r = Invoke-Docker -Arguments $trArgs -StageName $stageName -OnTick $tick -NoThrow
    if ($r.ExitCode -ne 0) {
      # No frena la instalación: la app traduce con Argos y Hy-MT3 se puede bajar después.
      Write-Warn 'No se pudo descargar Hy-MT3: por ahora se traduce con Argos. Se vuelve a intentar en la próxima actualización.'
      $translators = @()
    }
  }

  Write-Utf8NoBom -Path (Get-ModelsMarkerPath) -Text (($script:Prof.DownloadModels + @('argos') + $translators) -join ',')
  Write-Ok ('Modelos descargados ({0:0.0} GB en {1})' -f ((Get-FolderBytes -Path $modelsDir) / 1GB), $modelsDir)
  if ($startBytes -gt 0) { Write-Ui 'Los modelos que ya estaban no se volvieron a descargar.' }
}

function Test-AppHealthy {
  $old = $ProgressPreference
  $ProgressPreference = 'SilentlyContinue'
  try {
    $r = Invoke-WebRequest -Uri $script:HealthUrl -UseBasicParsing -TimeoutSec 5
    return ($r.StatusCode -eq 200)
  }
  catch { return $false }
  finally { $ProgressPreference = $old }
}

function Set-UpdaterShortcut {
  # Acceso «Actualizar Audio2text» en el menú Inicio, al actualizador de la versión instalada.
  $bat = Join-Path $script:Dir 'app\install\Actualizar-Audio2text.bat'
  if (-not (Test-Path -LiteralPath $bat)) { return }
  try {
    $folder = Join-Path ([Environment]::GetFolderPath('Programs')) 'Audio2text'
    if (-not (Test-Path -LiteralPath $folder)) { New-Item -ItemType Directory -Path $folder -Force | Out-Null }
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut((Join-Path $folder 'Actualizar Audio2text.lnk'))
    $link.TargetPath = $bat
    # Fuera de app\: la actualización mueve esa carpeta, y Windows no deja si está en uso.
    $link.WorkingDirectory = $script:Dir
    $link.Description = 'Actualizar Audio2text o volver a la versión anterior'
    $link.Save()
    Write-Ok 'Acceso «Actualizar Audio2text» en el menú Inicio'
  }
  catch { Write-Warn "No se pudo crear el acceso «Actualizar Audio2text» en el menú Inicio: $($_.Exception.Message)" }
}

function Invoke-StageStartApp {
  $stageName = 'Inicio de la app'
  Update-StageProgress -Fraction 0.1 -Status 'Iniciando la app…'
  [void](Invoke-Docker -Arguments ((Get-ComposeArgs) + @('up', '-d')) -StageName $stageName)
  Update-StageProgress -Fraction 0.4 -Status 'Esperando que la app responda…'
  $ok = Wait-Until -Condition { Test-AppHealthy } -TimeoutSeconds 180 -IntervalSeconds 3 -Message 'Esperando a que la app responda…'
  if (-not $ok) {
    $logs = Invoke-Docker -Arguments ((Get-ComposeArgs) + @('logs', '--tail', '30', 'api')) -StageName $stageName -NoThrow
    throw (New-StageError -Stage $stageName -Message "La app no respondió en $($script:HealthUrl) después de 3 minutos." -Tail $logs.Tail)
  }
  Write-Ok "La app responde en $($script:AppUrl)"

  $keyFile = Join-Path $script:Dir 'api-key.txt'
  if (Test-Path -LiteralPath $keyFile) {
    Write-Ui "La API key ya existe en $keyFile."
  }
  else {
    Update-StageProgress -Fraction 0.7 -Status 'Creando la API key…'
    $captured = @{ Key = $null }
    $keyPattern = 'API Key \(shown once\):\s*(\S+)'
    $onLine = { param($l) $m = [regex]::Match($l, $keyPattern); if ($m.Success) { $captured.Key = $m.Groups[1].Value } }
    $writer = { param($l) Write-Detail ($l -replace '(API Key \(shown once\):\s*)\S+', '$1***') }
    [void](Invoke-Docker -Arguments ((Get-ComposeArgs) + @('exec', '-T', 'api', 'python', '-m', 'app.cli', 'keys', 'create', '--label', 'instalador', '--admin')) -StageName $stageName -OnLine $onLine -LogWriter $writer)
    if (-not $captured.Key) { throw (New-StageError -Stage $stageName -Message 'No se pudo leer la API key creada.') }
    Write-Utf8NoBom -Path $keyFile -Text ($captured.Key + "`r`n")
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $acl = Invoke-Logged -FilePath 'icacls.exe' -ArgumentList @($keyFile, '/inheritance:r', '/grant:r', "$($me):(F)")
    if ($acl.ExitCode -ne 0) { Write-Warn "No se pudieron restringir los permisos de $keyFile." }
    $captured.Key = $null
    Write-Ok "API key creada y guardada en $keyFile (solo la puede leer $me)"
  }

  try {
    $desktop = [Environment]::GetFolderPath('Desktop')
    Write-Utf8NoBom -Path (Join-Path $desktop 'Audio2text.url') -Text ("[InternetShortcut]`r`nURL=$($script:AppUrl)/`r`n")
    Write-Ok 'Acceso directo "Audio2text" en el escritorio'
  }
  catch { Write-Warn "No se pudo crear el acceso directo en el escritorio: $($_.Exception.Message)" }
  Set-UpdaterShortcut
  Start-Process $script:AppUrl
}

function Test-HasDiarization {
  $dir = Join-Path $script:Dir 'models\diarization'
  if (-not (Test-Path -LiteralPath $dir)) { return $false }
  $found = @(Get-ChildItem -LiteralPath $dir -Directory | Where-Object {
      $_.Name -like '*pyannote*' -and @(Get-ChildItem -LiteralPath $_.FullName -File -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.Extension -ne '.incomplete' }).Count -gt 0
    })
  return ($found.Count -gt 0)
}

function Invoke-StageBenchmark {
  $stageName = 'Prueba de rendimiento'
  $mode = $script:State.Mode
  $benchDir = Join-Path $script:Dir 'benchmarks'
  $samplesDir = Join-Path $benchDir 'samples'
  if (-not (Test-Path -LiteralPath $samplesDir)) { New-Item -ItemType Directory -Path $samplesDir -Force | Out-Null }

  Update-StageProgress -Fraction 0.02 -Status 'Grabando la muestra con la voz del sistema…'
  $textPath = Join-Path $PSScriptRoot 'assets\benchmark-es.txt'
  try { $voice = New-SpeechSample -TextPath $textPath -OutWav (Join-Path $samplesDir 'sample_es.wav') }
  catch { throw (New-StageError -Stage $stageName -Message "No se pudo grabar la muestra de audio: $($_.Exception.Message)") }
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try { $hasSpanish = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'es-*' }).Count -gt 0 }
  finally { $synth.Dispose() }
  if (-not $hasSpanish) {
    Write-Warn "No hay una voz en español: la muestra se grabó con '$voice'. La comparación de texto (WER) no va a ser representativa."
  }
  else { Write-Ui "Muestra grabada con la voz '$voice'." }
  Copy-Item -LiteralPath $textPath -Destination (Join-Path $samplesDir 'sample_es.ref.txt') -Force
  Write-Utf8NoBom -Path (Join-Path $benchDir 'manifest.json') -Text (New-BenchmarkManifest -Mode $mode)

  $hasDiar = Test-HasDiarization
  $report = '{0}-{1}' -f $mode.ToLower(), (Get-Date -Format 'yyyyMMdd-HHmm')
  $cmd = Get-BenchmarkCommand -Mode $mode -HasDiarization $hasDiar -ComposeFile $script:ComposeFile -EnvFile $script:EnvFile -BenchDir $benchDir -ReportName $report
  $models = $script:Prof.BenchmarkModels -join ', '
  Write-Ui "Midiendo: $models$(if ($hasDiar) { ' (con identificación de hablantes)' })"
  $t0 = Get-Date
  $reference = [double]$script:Plan[8].ReferenceSeconds
  $tick = { $s = ((Get-Date) - $t0).TotalSeconds; Update-StageProgress -Fraction (0.05 + 0.9 * [math]::Min([double]1.0, $s / $reference)) -Status ('Midiendo {0}… {1:0} s' -f $models, $s) }
  [void](Invoke-Docker -Arguments $cmd -StageName $stageName -OnTick $tick -TickSeconds 3)

  $csv = Join-Path $benchDir "$report.csv"
  if (-not (Test-Path -LiteralPath $csv)) {
    throw (New-StageError -Stage $stageName -Message "La prueba terminó, pero no se encontró el informe $csv.")
  }
  $rows = @(ConvertFrom-BenchmarkCsv -Path $csv)
  $script:BenchSummary = @(Format-BenchmarkSummary -Rows $rows -Mode $mode)
  $summaryPath = Join-Path $benchDir "$report-resumen.txt"
  Write-Utf8NoBom -Path $summaryPath -Text (($script:BenchSummary -join "`r`n") + "`r`n")
  Write-Ui ''
  foreach ($l in $script:BenchSummary) { Write-Ui $l }
  Write-Ui ''
  Write-Ok "Informe completo en $benchDir ($report.md, $report.csv)"
}

function Test-StageStillValid {
  param([int]$Number)
  switch ($Number) {
    2 { return ((Invoke-Silent -FilePath $script:WslExe -ArgumentList @('--status') -Environment @{ WSL_UTF8 = '1' }).ExitCode -eq 0) }
    3 { return (Update-DockerPaths) }
    5 { return ((Test-Path -LiteralPath $script:ComposeFile) -and (Test-Path -LiteralPath $script:EnvFile)) }
    6 {
      $images = @("$($script:ProjectName)-api", "$($script:ProjectName)-$($script:Prof.WorkerService)")
      return ((Invoke-Docker -Arguments (@('image', 'inspect') + $images) -StageName 'verificación' -NoThrow -Quiet).ExitCode -eq 0)
    }
    7 { return (Test-Path -LiteralPath (Get-ModelsMarkerPath)) }
    default { return $true }
  }
}

function Write-FinalSummary {
  $p = $script:Prof.ComposeProfile
  $compose = 'docker compose -p {0} -f "{1}" --env-file "{2}" --profile {3}' -f $script:ProjectName, $script:ComposeFile, $script:EnvFile, $p
  $modeText = if ($script:State.Mode -eq 'Gpu') { "GPU ($($script:GpuName))" } else { 'CPU' }
  $keyFile = Join-Path $script:Dir 'api-key.txt'
  Hide-Screen
  Write-Ui ''
  Write-Ok "Audio2text quedó instalado"
  Write-Ui ''
  Write-Ui "    Dirección   $($script:AppUrl)  (también desde el acceso directo del escritorio)"
  Write-Ui "    Modo        $modeText"
  Write-Wrapped @("Motivo      $($script:State.ModeReason)") '    '
  Write-Ui "    Carpeta     $($script:Dir)  (trabajos en data\, modelos en models\)"
  Write-Ui "    Tu clave    guardada en $keyFile"
  if (Test-Path -LiteralPath $keyFile) {
    # Directo a la consola: no pasa por el log.
    [Console]::WriteLine('                ' + ([IO.File]::ReadAllText($keyFile).Trim()))
  }
  if ($script:BenchSummary.Count -gt 0) {
    Write-Ui ''
    foreach ($l in $script:BenchSummary) { Write-Ui "  $l" }
  }
  Write-Heading 'Cómo usarlo'
  Write-Ui '    Docker Desktop arranca con Windows y la app se inicia sola.'
  Write-Ui "    Detener:     $compose stop"
  Write-Ui "    Iniciar:     $compose up -d"
  Write-Ui "    Desinstalar: $compose down -v   y después borrar la carpeta $($script:Dir)"
  Write-Wrapped @('(down -v borra la base de datos; los archivos de los trabajos están en data\ y se van con la carpeta)') '    '
  Write-Ui '    Repetir la prueba de rendimiento: ejecutar el instalador con -Benchmark'
  Write-Ui ''
  Write-Wrapped @('Para usar el comando docker sin permisos de administrador, cerrá la sesión de Windows y volvé a entrar (Docker Desktop te agregó al grupo docker-users).')
  Write-WarningList
}

function Write-WarningList {
  if ($script:Warnings.Count -eq 0) { return }
  Write-Heading 'Avisos'
  Write-Wrapped @($script:Warnings | ForEach-Object { "- $_" }) '    '
}

# ---------------------------------------------------------------------------------------------
# Actualizar y volver a la versión anterior (-Update / -Rollback)
# Spec: docs/superpowers/specs/2026-12-13-actualizador-design.md
# ---------------------------------------------------------------------------------------------
$script:UpdateMinFreeBytes = 5GB
$script:KeepBackups = 3
# Lo hecho por la actualización en curso, para deshacer solo eso si falla.
$script:Upd = @{ BackupDir = $null; ImagesTagged = $false; CodeSwapped = $false; Started = $false }

function Get-BackupRoot { return (Join-Path $script:Dir 'respaldos') }
function Get-PreviousAppDir { return (Join-Path $script:Dir 'app-anterior') }
function Get-AppImages { return @("$($script:ProjectName)-api", "$($script:ProjectName)-$($script:Prof.WorkerService)") }

function Invoke-AppApi {
  # GET a la app instalada. Con la API key de api-key.txt, salvo -NoKey.
  param([string]$Path, [switch]$NoKey)
  $headers = @{}
  if (-not $NoKey) {
    $keyFile = Join-Path $script:Dir 'api-key.txt'
    if (Test-Path -LiteralPath $keyFile) { $headers['X-API-Key'] = ([IO.File]::ReadAllText($keyFile)).Trim() }
  }
  $old = $ProgressPreference
  $ProgressPreference = 'SilentlyContinue'
  try { return (Invoke-RestMethod -Uri ($script:AppUrl + $Path) -Headers $headers -TimeoutSec 20 -UseBasicParsing) }
  finally { $ProgressPreference = $old }
}

function Get-AllJobs {
  $all = @()
  $offset = 0
  while ($true) {
    $page = Invoke-AppApi -Path ('/api/v1/jobs?limit=100&offset={0}' -f $offset)
    $items = @($page.items | Where-Object { $null -ne $_ })
    $all += $items
    $offset += $items.Count
    if ($items.Count -eq 0 -or $offset -ge [int]$page.total) { break }
  }
  return $all
}

function Get-RunningJobCount {
  # $null si la app no responde: entonces nada puede estar procesándose a través de ella.
  try {
    $n = 0
    foreach ($status in 'running', 'cancelling') { $n += [int](Invoke-AppApi -Path "/api/v1/jobs?limit=1&status=$status").total }
    return $n
  }
  catch { return $null }
}

function Get-InstalledAppVersion {
  # La versión que informa la app, o la del código instalado si la app no responde.
  $health = $null
  try { $health = Invoke-AppApi -Path '/api/v1/health' -NoKey } catch { }
  if ($health) {
    $openapi = $null
    if (-not ($health.PSObject.Properties.Name -contains 'version')) {
      try { $openapi = Invoke-AppApi -Path '/openapi.json' -NoKey } catch { }
    }
    $v = Get-ApiReportedVersion -Health $health -OpenApi $openapi
    if ($v) { return @{ Version = $v; Running = $true } }
  }
  return @{ Version = (Get-CodeVersion (Join-Path $script:Dir 'app')); Running = [bool]$health }
}

function Get-CodeVersion {
  param([string]$AppDir)
  $py = Join-Path $AppDir 'backend\pyproject.toml'
  if (-not (Test-Path -LiteralPath $py)) { return $null }
  return (Get-PyprojectVersion ([IO.File]::ReadAllText($py)))
}

function Get-InstalledMode {
  # Sin estado guardado: el .env del modo GPU tiene GPU_COMPUTE_TYPE.
  $envPath = Join-Path $script:Dir 'app\docker\.env'
  if ((Test-Path -LiteralPath $envPath) -and ([IO.File]::ReadAllText($envPath) -match '(?m)^GPU_COMPUTE_TYPE=')) { return 'Gpu' }
  return 'Cpu'
}

function Get-PublishedReleaseList {
  $old = $ProgressPreference
  $ProgressPreference = 'SilentlyContinue'
  try {
    $raw = Invoke-RestMethod -Uri "https://api.github.com/repos/$($script:Repo)/releases?per_page=50" -UseBasicParsing -TimeoutSec 30 -Headers @{ 'User-Agent' = 'Audio2text-actualizador'; Accept = 'application/vnd.github+json' }
  }
  finally { $ProgressPreference = $old }
  return (Get-PublishedReleases @($raw))
}

function Read-BackupInfo {
  param([string]$Dir)
  $meta = Join-Path $Dir 'respaldo.json'
  if (-not (Test-Path -LiteralPath $meta)) { return $null }
  try {
    $info = [IO.File]::ReadAllText($meta, [Text.Encoding]::UTF8) | ConvertFrom-Json
    Add-Member -InputObject $info -NotePropertyName 'Name' -NotePropertyValue (Split-Path -Leaf $Dir) -Force
    Add-Member -InputObject $info -NotePropertyName 'Path' -NotePropertyValue $Dir -Force
    if (-not ($info.PSObject.Properties.Name -contains 'UpdatedTo')) { Add-Member -InputObject $info -NotePropertyName 'UpdatedTo' -NotePropertyValue $null }
    return $info
  }
  catch { return $null }
}

function Get-Backups {
  $root = Get-BackupRoot
  if (-not (Test-Path -LiteralPath $root)) { return @() }
  return @(Get-ChildItem -LiteralPath $root -Directory | ForEach-Object { Read-BackupInfo $_.FullName } | Where-Object { $null -ne $_ })
}

function Save-BackupInfo {
  param([object]$Info)
  $copy = [ordered]@{}
  foreach ($p in $Info.PSObject.Properties) { if (@('Name', 'Path') -notcontains $p.Name) { $copy[$p.Name] = $p.Value } }
  Write-Utf8NoBom -Path (Join-Path $Info.Path 'respaldo.json') -Text (([pscustomobject]$copy) | ConvertTo-Json)
}

function Wait-DatabaseReady {
  param([string]$StageName)
  [void](Invoke-Docker -Arguments ((Get-ComposeArgs) + @('up', '-d', 'db')) -StageName $StageName -Quiet)
  $ok = Wait-Until -Quiet -TimeoutSeconds 120 -IntervalSeconds 3 -Condition {
    (Invoke-Docker -Arguments ((Get-ComposeArgs) + @('exec', '-T', 'db', 'sh', '-c', 'pg_isready -U $POSTGRES_USER -d $POSTGRES_DB')) -StageName $StageName -NoThrow -Quiet).ExitCode -eq 0
  }
  if (-not $ok) { throw (New-StageError -Stage $StageName -Message 'La base de datos no respondió en 2 minutos.') }
}

function Backup-Database {
  param([string]$OutFile, [string]$StageName)
  Wait-DatabaseReady -StageName $StageName
  $inside = '/tmp/a2t-respaldo.sql'
  # El volcado se escribe dentro del contenedor y se copia: por la consola sería lento y llenaría el log.
  [void](Invoke-Docker -Arguments ((Get-ComposeArgs) + @('exec', '-T', 'db', 'sh', '-c', "pg_dump -U `$POSTGRES_USER -d `$POSTGRES_DB -f $inside")) -StageName $StageName)
  [void](Invoke-Docker -Arguments ((Get-ComposeArgs) + @('cp', "db:$inside", $OutFile)) -StageName $StageName)
  [void](Invoke-Docker -Arguments ((Get-ComposeArgs) + @('exec', '-T', 'db', 'rm', '-f', $inside)) -StageName $StageName -NoThrow -Quiet)
  if (-not (Test-Path -LiteralPath $OutFile) -or (Get-Item -LiteralPath $OutFile).Length -lt 200) {
    throw (New-StageError -Stage $StageName -Message "El respaldo de la base de datos quedó vacío ($OutFile).")
  }
}

function Restore-Database {
  param([string]$SqlFile, [string]$StageName)
  Wait-DatabaseReady -StageName $StageName
  $inside = '/tmp/a2t-restaurar.sql'
  [void](Invoke-Docker -Arguments ((Get-ComposeArgs) + @('cp', $SqlFile, "db:$inside")) -StageName $StageName)
  # Se borra el esquema entero: la versión nueva pudo haber creado tablas que la anterior no conoce.
  $psql = 'psql -v ON_ERROR_STOP=1 -q -U $POSTGRES_USER -d $POSTGRES_DB'
  $script = "$psql -c 'DROP SCHEMA public CASCADE' -c 'CREATE SCHEMA public' && $psql -f $inside; r=`$?; rm -f $inside; exit `$r"
  [void](Invoke-Docker -Arguments ((Get-ComposeArgs) + @('exec', '-T', 'db', 'sh', '-c', $script)) -StageName $StageName)
}

function Wait-AppVersion {
  # Espera a que la app responda y verifica la versión que informa.
  param([object]$Expected, [string]$StageName)
  $ok = Wait-Until -Condition { Test-AppHealthy } -TimeoutSeconds 180 -IntervalSeconds 3 -Message 'Esperando a que la app responda…'
  if (-not $ok) {
    $logs = Invoke-Docker -Arguments ((Get-ComposeArgs) + @('logs', '--tail', '30', 'api')) -StageName $StageName -NoThrow -Quiet
    throw (New-StageError -Stage $StageName -Message "La app no respondió en $($script:HealthUrl) después de 3 minutos." -Tail $logs.Tail)
  }
  $got = (Get-InstalledAppVersion).Version
  if ($Expected -and $got -ne [version]$Expected) {
    throw (New-StageError -Stage $StageName -Message ("La app respondió con la versión {0} y se esperaba la {1}." -f $got, (Format-AppVersion ([version]$Expected))))
  }
  return $got
}

function Restore-PreviousVersion {
  # Deshace lo indicado: imágenes, código y base. Se usa al fallar una actualización y con -Rollback.
  param([string]$BackupDir, [bool]$Images, [bool]$Code, [bool]$Database, [object]$ExpectedVersion)
  $stageName = 'Volver a la versión anterior'
  Hide-Screen
  Write-Heading $stageName
  Write-Ui '    Tarda menos de un minuto.'
  [void](Invoke-Docker -Arguments ((Get-ComposeArgs) + @('stop', 'api', $script:Prof.WorkerService)) -StageName $stageName -NoThrow)
  if ($Images) {
    foreach ($img in Get-AppImages) {
      if ((Invoke-Docker -Arguments @('image', 'inspect', "$($img):anterior") -StageName $stageName -NoThrow -Quiet).ExitCode -eq 0) {
        [void](Invoke-Docker -Arguments @('tag', "$($img):anterior", "$($img):latest") -StageName $stageName)
      }
    }
    Write-Ok 'Imágenes de la versión anterior'
  }
  if ($Code) {
    $failed = Join-Path $script:Dir 'app-descartada'
    if (Test-Path -LiteralPath $failed) { Remove-Item -LiteralPath $failed -Recurse -Force }
    if (Test-Path -LiteralPath (Join-Path $script:Dir 'app')) { Move-Item -LiteralPath (Join-Path $script:Dir 'app') -Destination $failed }
    Move-Item -LiteralPath (Get-PreviousAppDir) -Destination (Join-Path $script:Dir 'app')
    Write-Ok "Código de la versión anterior (el que se dejó quedó en $failed)"
  }
  if ($Database) {
    Restore-Database -SqlFile (Join-Path $BackupDir 'db.sql') -StageName $stageName
    Write-Ok 'Base de datos restaurada desde el respaldo'
  }
  [void](Invoke-Docker -Arguments ((Get-ComposeArgs) + @('up', '-d', '--no-build', '--force-recreate', 'api', $script:Prof.WorkerService)) -StageName $stageName)
  $v = Wait-AppVersion -Expected $ExpectedVersion -StageName $stageName
  Write-Ok ('La app responde con la versión {0}' -f (Format-AppVersion $v))
}

function Show-UpdateHeader {
  param([object]$Installed, [object]$Target, [string]$TargetLabel)
  $modeText = if ($script:State.Mode -eq 'Gpu') { 'GPU' } else { 'CPU' }
  $installedText = if ($Installed) { Format-AppVersion $Installed } else { 'desconocida' }
  Write-Ui ''
  Write-Ui ('    Instalada    {0} ({1}, {2})' -f $installedText, $modeText, $script:Dir)
  if ($Target) {
    Write-Ui ('    Nueva        {0}' -f $TargetLabel)
    $script:Title = "Actualizando de $installedText a $TargetLabel"
  }
}

function Invoke-Update {
  $script:Title = 'Actualizando'
  $script:Hint = 'Podés seguir usando Audio2text mientras tanto. No cierres esta ventana.'
  $script:Plan = Get-UpdatePlan -Mode $script:State.Mode

  # --- 1. Verificaciones ----------------------------------------------------------------------
  Start-Stage 1
  if ($DryRun) {
    [void](Update-DockerPaths)
    Add-DockerToPath
    $dockerReady = Test-DockerReady
  }
  else {
    Invoke-StageDockerStart -SkipGpuTest
    $dockerReady = $true
    Update-StageProgress -Fraction 0.4 -Status 'Esperando a la app…'
    [void](Wait-Until -Quiet -Condition { Test-AppHealthy } -TimeoutSeconds 120 -IntervalSeconds 3)
  }
  $installedInfo = Get-InstalledAppVersion
  $installed = $installedInfo.Version

  Update-StageProgress -Fraction 0.6 -Status 'Buscando la última versión publicada…'
  $internet = Test-Internet
  $published = @()
  $target = $null
  $zipUrl = $null
  $targetLabel = ''
  if ($script:RefExplicit) {
    # Solo para pruebas: una rama en lugar de una versión publicada.
    $zipUrl = "https://codeload.github.com/$($script:Repo)/zip/refs/heads/$Ref"
    $targetLabel = "rama $Ref"
  }
  elseif ($internet) {
    $published = @(Get-PublishedReleaseList)
    $release = Select-TargetRelease -Published $published -Wanted $Version
    if (-not $release) {
      $what = if ($Version) { "la versión $Version" } else { 'ninguna versión' }
      throw (New-ExitError -Code 3 -Message "No se encontró $what publicada en https://github.com/$($script:Repo)/releases.")
    }
    $target = $release.Version
    $zipUrl = Get-ReleaseZipUrl -Repo $script:Repo -Tag $release.Tag
    $targetLabel = Format-AppVersion $target
  }
  Show-UpdateHeader -Installed $installed -Target ($target -or $zipUrl) -TargetLabel $targetLabel

  if ($target) {
    switch (Get-UpdateDecision -Installed $installed -Target $target) {
      'Same' {
        Write-Ui ''
        Write-Ui ('Ya tenés la última versión ({0}).' -f (Format-AppVersion $target)) -ForegroundColor Green
        if ($DryRun -or $Yes -or -not (Read-YesNo '¿Reinstalarla igual, por si algo quedó roto?' $false)) { throw (New-ExitError -Code 0 -Message '') }
      }
      'Older' {
        throw (New-ExitError -Code 3 -Message ('La versión instalada ({0}) es más nueva que la {1}. Para volver a una versión anterior usá «Volver a la versión anterior» (-Rollback).' -f (Format-AppVersion $installed), (Format-AppVersion $target)))
      }
    }
    $notes = @(Get-NotesBetween -Published $published -From $installed -To $target)
    if ($notes.Count -gt 0) {
      Write-Heading 'Qué cambia'
      Write-Wrapped $notes '    '
    }
  }

  $running = Get-RunningJobCount
  $runningCount = 0
  if ($null -ne $running) { $runningCount = [int]$running }
  $free = [long]-1
  try { $free = [long](Get-PSDrive -Name ($env:SystemDrive.TrimEnd(':'))).Free } catch { }
  $blockers = @(Get-UpdateBlockers -RunningJobs $runningCount -FreeBytes $free -NeededBytes $script:UpdateMinFreeBytes -Internet $internet -DockerReady $dockerReady)
  if ($blockers.Count -gt 0) {
    Write-Ui ''
    foreach ($b in $blockers) { Write-Bad $b }
    throw (New-ExitError -Code 3 -Message 'No se actualizó nada.')
  }
  $jobsBefore = $null
  if ($installedInfo.Running) { try { $jobsBefore = @(Get-AllJobs).Count } catch { } }

  if ($DryRun) {
    Write-Heading 'Pasos'
    foreach ($s in $script:Plan) { Write-Ui ('    {0}. {1}' -f $s.Number, $s.Name) }
    Write-Ui ''
    Write-Ui 'Simulación terminada: no se actualizó ni se guardó nada.' -ForegroundColor Cyan
    throw (New-ExitError -Code 0 -Message '')
  }
  Write-Ui ''
  Write-Wrapped @('Primero se respalda la base de datos y se guarda la versión actual, para poder volver atrás.', 'La app deja de responder menos de un minuto, al final.')
  Write-Ui ''
  if (-not $Yes -and -not (Read-YesNo ('  ¿Actualizar a {0}?' -f $targetLabel))) { throw (New-ExitError -Code 2 -Message 'Actualización cancelada.') }

  try {
    # --- 2. Respaldo --------------------------------------------------------------------------
    Start-Stage 2
    $backupDir = Join-Path (Get-BackupRoot) (Get-BackupName -Date (Get-Date) -Version $installed)
    New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
    $script:Upd.BackupDir = $backupDir
    $installedText = if ($installed) { Format-AppVersion $installed } else { '' }
    $info = [pscustomobject]@{ Version = $installedText; CreatedAt = (Get-Date).ToUniversalTime().ToString('o'); Mode = $script:State.Mode; UpdatedTo = $null; Name = (Split-Path -Leaf $backupDir); Path = $backupDir }
    Save-BackupInfo -Info $info
    Update-StageProgress -Fraction 0.2 -Status 'Respaldando la base de datos…'
    Backup-Database -OutFile (Join-Path $backupDir 'db.sql') -StageName 'Respaldo'
    Copy-Item -LiteralPath $script:EnvFile -Destination (Join-Path $backupDir 'env.txt')
    Update-StageProgress -Fraction 0.7 -Status 'Guardando la versión actual…'
    foreach ($img in Get-AppImages) {
      [void](Invoke-Docker -Arguments @('tag', "$($img):latest", "$($img):anterior") -StageName 'Respaldo')
    }
    $script:Upd.ImagesTagged = $true
    Write-Ok "Respaldo en $backupDir"

    # --- 3. Código ----------------------------------------------------------------------------
    Start-Stage 3
    $oldRegistry = Join-Path $script:Dir 'app\backend\app\models\registry.yaml'
    $oldRegistryText = if (Test-Path -LiteralPath $oldRegistry) { [IO.File]::ReadAllText($oldRegistry) } else { '' }
    Invoke-StageCode -Url $zipUrl -Label $targetLabel -KeepPrevious
    $newVersion = Get-CodeVersion (Join-Path $script:Dir 'app')
    if ($target -and $newVersion -ne $target) {
      throw (New-StageError -Stage 'Descarga de la app' -Message ('El código bajado dice ser la versión {0} y se pidió la {1}.' -f $newVersion, (Format-AppVersion $target)))
    }

    # --- 4. Construcción ----------------------------------------------------------------------
    Start-Stage 4
    Write-Ui 'La app sigue funcionando mientras se construye la versión nueva.'
    Invoke-StageBuild

    # --- 5. Modelos ---------------------------------------------------------------------------
    # Después de construir: la descarga corre en la imagen nueva, que conoce los modelos agregados.
    Start-Stage 5
    $newRegistry = Join-Path $script:Dir 'app\backend\app\models\registry.yaml'
    $newRegistryText = if (Test-Path -LiteralPath $newRegistry) { [IO.File]::ReadAllText($newRegistry) } else { '' }
    $missingTranslators = @(Get-MissingTranslationModels -ModelsDir (Join-Path $script:Dir 'models') -Mode $script:State.Mode)
    if (Test-RegistryChanged -Old $oldRegistryText -New $newRegistryText) {
      Write-Ui 'La lista de modelos cambió: se bajan los que falten.'
      Invoke-StageModels
    }
    elseif ($missingTranslators.Count -gt 0) {
      Write-Ui ('Falta descargar: {0}.' -f ($missingTranslators -join ', '))
      Invoke-StageModels
    }
    else { Write-Ok 'Los modelos no cambiaron' }

    # --- 6. Inicio y verificación -------------------------------------------------------------
    Start-Stage 6
    $stageName = 'Inicio y verificación'
    $now = Get-RunningJobCount
    if ($now -gt 0) {
      Hide-Screen   # el aviso explica la pregunta que sigue
      Write-Warn ('Empezó a procesarse una transcripción durante la construcción.')
      $wait = $Yes -or (Read-YesNo 'Esperar a que termine (si no, se corta y vuelve a procesarse desde el principio)?')
      if ($wait) { [void](Wait-Until -Condition { (Get-RunningJobCount) -eq 0 } -TimeoutSeconds 86400 -IntervalSeconds 15 -Message 'Esperando a que termine la transcripción en proceso…') }
    }
    $script:Hint = 'La app deja de responder por un momento: es lo esperado. No cierres esta ventana.'
    $script:Upd.Started = $true
    Update-StageProgress -Fraction 0.1 -Status 'Iniciando la versión nueva…'
    [void](Invoke-Docker -Arguments ((Get-ComposeArgs) + @('up', '-d')) -StageName $stageName)
    Update-StageProgress -Fraction 0.3 -Status 'Esperando que la app responda…'
    [void](Wait-AppVersion -Expected $newVersion -StageName $stageName)
    Write-Ok ('La app responde con la versión {0}' -f (Format-AppVersion $newVersion))

    Update-StageProgress -Fraction 0.6 -Status 'Verificando la base de datos…'
    $alembic = Invoke-Docker -Arguments ((Get-ComposeArgs) + @('exec', '-T', 'api', 'alembic', 'current')) -StageName $stageName
    if (-not (@($alembic.Tail) -match '\(head\)')) {
      throw (New-StageError -Stage $stageName -Message 'La base de datos no quedó en la última versión del esquema (alembic current no indica head).' -Tail $alembic.Tail)
    }
    Write-Ok 'Base de datos al día'

    if ($null -ne $jobsBefore) {
      Update-StageProgress -Fraction 0.8 -Status 'Verificando las transcripciones…'
      $jobs = @(Get-AllJobs)
      if ($jobs.Count -lt $jobsBefore) {
        throw (New-StageError -Stage $stageName -Message ('Antes había {0} transcripciones y ahora la app muestra {1}.' -f $jobsBefore, $jobs.Count))
      }
      $done = @($jobs | Where-Object { $_.status -eq 'completed' } | Select-Object -First 1)
      if ($done.Count -gt 0) { [void](Invoke-AppApi -Path ("/api/v1/jobs/{0}/result?include_words=false" -f $done[0].id)) }
      Write-Ok ('Las {0} transcripciones siguen disponibles' -f $jobs.Count)
    }
    if ($SimulateFailure) { throw (New-StageError -Stage $stageName -Message 'Falla simulada (-SimulateFailure) para probar la vuelta atrás.') }
  }
  catch {
    $err = $_
    $ex = $err.Exception
    if ($ex.Data.Contains('A2TExitCode')) { throw }
    Hide-Screen
    Write-Ui ''
    Write-Bad 'No se pudo actualizar'
    Write-Ui ''
    if ($ex -is [A2T.InstallStageException]) {
      Write-Ui ('    Etapa: {0}' -f $ex.Stage)
      if ($ex.Command) { Write-Detail ('    Comando: {0}' -f $ex.Command) }
    }
    Write-Wrapped @($ex.Message) '    '
    if ($ex -is [A2T.InstallStageException] -and $ex.Tail) {
      Write-Ui ''
      Write-Ui '    Lo último que informó:'
      foreach ($l in $ex.Tail) { Write-Ui "      $l" -ForegroundColor Yellow }
    }
    if ($script:LogPath) { Write-Ui ''; Write-Ui "    Detalle técnico: $($script:LogPath)" }
    if (-not $script:Upd.ImagesTagged) {
      throw (New-ExitError -Code 1 -Message 'No se llegó a cambiar nada: la app sigue en la versión anterior.')
    }
    try {
      Restore-PreviousVersion -BackupDir $script:Upd.BackupDir -Images $true -Code $script:Upd.CodeSwapped -Database $script:Upd.Started -ExpectedVersion $installed
    }
    catch {
      Write-Bad ('Tampoco se pudo volver a la versión anterior: {0}' -f $_.Exception.Message)
      throw (New-ExitError -Code 1 -Message ("El respaldo está en $($script:Upd.BackupDir) (db.sql y env.txt). Pedí ayuda con el log a quien administra Audio2text."))
    }
    $installedText = if ($installed) { Format-AppVersion $installed } else { 'anterior' }
    throw (New-ExitError -Code 1 -Message ("Se volvió a la versión $installedText; la app funciona como antes de actualizar."))
  }

  # --- Listo ------------------------------------------------------------------------------------
  Set-UpdaterShortcut
  $info.UpdatedTo = Format-AppVersion $newVersion
  Save-BackupInfo -Info $info
  foreach ($name in (Get-BackupsToPrune -Names @(Get-Backups | ForEach-Object { $_.Name }) -Keep $script:KeepBackups)) {
    Remove-Item -LiteralPath (Join-Path (Get-BackupRoot) $name) -Recurse -Force -ErrorAction SilentlyContinue
  }
  $tag = if ($target) { 'v' + (Format-AppVersion $newVersion) } else { $Ref }
  Add-Member -InputObject $script:State -NotePropertyName 'Ref' -NotePropertyValue $tag -Force
  Add-Member -InputObject $script:State -NotePropertyName 'AppVersion' -NotePropertyValue (Format-AppVersion $newVersion) -Force
  Save-InstallState -Path $script:StatePath -State $script:State
  Hide-Screen

  $fromText = if ($installed) { Format-AppVersion $installed } else { 'la versión anterior' }
  Write-Ui ''
  Write-Ok ('Audio2text quedó actualizado: de {0} a {1}' -f $fromText, (Format-AppVersion $newVersion))
  Write-Ui ''
  if ($null -ne $jobsBefore) { Write-Ui ('    Tus {0} transcripciones siguen disponibles.' -f $jobsBefore) }
  Write-Ui "    Respaldo: $backupDir"
  Write-Wrapped @(('Para volver a {0}: «Actualizar Audio2text» > Volver a la versión anterior.' -f $fromText)) '    '
  Write-WarningList
  Start-Process $script:AppUrl
}

function Invoke-Rollback {
  $script:Title = 'Volviendo a la versión anterior de Audio2text'
  [void](Update-DockerPaths)
  Add-DockerToPath
  if (-not $DryRun) { Invoke-StageDockerStart -SkipGpuTest; [void](Wait-Until -Quiet -Condition { Test-AppHealthy } -TimeoutSeconds 120 -IntervalSeconds 3) }
  $current = (Get-InstalledAppVersion).Version
  $previousCode = Get-CodeVersion (Get-PreviousAppDir)
  $backup = Select-RollbackBackup -Backups (Get-Backups) -PreviousCodeVersion $previousCode
  $missing = @()
  foreach ($img in Get-AppImages) {
    if (-not (Test-DockerReady) -or (Invoke-Docker -Arguments @('image', 'inspect', "$($img):anterior") -StageName 'verificación' -NoThrow -Quiet).ExitCode -ne 0) { $missing += $img }
  }
  if (-not $backup -or $missing.Count -gt 0) {
    throw (New-ExitError -Code 3 -Message 'No hay una versión anterior guardada para volver: solo se guarda la que había antes de la última actualización, y se usa una vez.')
  }
  $currentText = if ($current) { Format-AppVersion $current } else { 'desconocida' }
  Write-Ui ''
  Write-Ui ('    Instalada    {0}' -f $currentText)
  Write-Ui ('    Se vuelve a  {0}  (respaldo {1})' -f (Format-AppVersion $previousCode), $backup.Name)
  $since = [datetime]::Parse([string]$backup.CreatedAt, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)
  try {
    $changed = Get-JobsChangedSince -Jobs (Get-AllJobs) -Since $since
    $warning = Get-RollbackWarning -NewJobs $changed.New -EditedJobs $changed.Edited
    if ($warning) { Write-Warn $warning }
  }
  catch { Write-Warn 'No se pudo consultar a la app qué cambió desde el respaldo: los cambios posteriores en la base se pierden.' }
  if ($DryRun) {
    Write-Ui ''
    Write-Ui 'Simulación terminada: no se cambió nada.' -ForegroundColor Cyan
    throw (New-ExitError -Code 0 -Message '')
  }
  if (-not $Yes -and -not (Read-YesNo ('  ¿Volver a la versión {0}?' -f (Format-AppVersion $previousCode)) $false)) {
    throw (New-ExitError -Code 2 -Message 'No se cambió nada.')
  }
  Restore-PreviousVersion -BackupDir $backup.Path -Images $true -Code $true -Database $true -ExpectedVersion $previousCode
  Add-Member -InputObject $script:State -NotePropertyName 'Ref' -NotePropertyValue ('v' + (Format-AppVersion $previousCode)) -Force
  Add-Member -InputObject $script:State -NotePropertyName 'AppVersion' -NotePropertyValue (Format-AppVersion $previousCode) -Force
  Save-InstallState -Path $script:StatePath -State $script:State
  Write-Ui ''
  Write-Ok ('Audio2text volvió a la versión {0}' -f (Format-AppVersion $previousCode))
  Write-Ui ('    El código de {0} quedó en {1}, por si hace falta revisarlo.' -f $currentText, (Join-Path $script:Dir 'app-descartada'))
  Start-Process $script:AppUrl
}

function Invoke-UpdateMain {
  # Encuentra la instalación y lanza -Update o -Rollback.
  $previous = Read-InstallState -Path $script:StatePath
  $dir = $InstallDir
  if (-not $dir -and $previous) { $dir = $previous.InstallDir }
  if (-not $dir -and (Test-Path -LiteralPath 'C:\Audio2text\app\docker\docker-compose.yml')) { $dir = 'C:\Audio2text' }
  if (-not $dir -or -not (Test-Path -LiteralPath (Join-Path $dir 'app\docker\docker-compose.yml'))) {
    throw (New-ExitError -Code 3 -Message 'No se encontró una instalación de Audio2text. Indicá la carpeta con -InstallDir, o instalala con Instalar-Audio2text.bat.')
  }
  $script:Dir = (Resolve-Path -LiteralPath $dir).Path
  if ($previous -and $previous.InstallDir -ieq $script:Dir) { $script:State = $previous }
  else { $script:State = New-InstallState -InstallDir $script:Dir -Mode (Get-InstalledMode) -ModeReason 'Detectado al actualizar.'; 1..9 | ForEach-Object { Complete-Stage -State $script:State -Number $_ } }
  $facts = $null
  try { $facts = Get-SystemFacts; if ($facts.Nvidia) { $script:GpuName = $facts.Nvidia.Name } } catch { }
  Set-InstallContext -InstallMode $script:State.Mode
  if ($Rollback) { Invoke-Rollback } else { Invoke-Update }
}

# ---------------------------------------------------------------------------------------------
# Programa principal
# ---------------------------------------------------------------------------------------------
$script:ExitCode = 0
$script:Relaunched = $false
$logPath = $null
$script:Fancy = Initialize-Screen
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  # Actualizar y volver atrás no necesitan permisos de administrador: Docker y la carpeta ya son del usuario.
  if (-not $DryRun -and -not $Update -and -not $Rollback -and -not (Test-IsAdmin)) {
    Write-Ui 'El instalador necesita permisos de administrador; Windows te los va a pedir.'
    $argLine = ConvertTo-CommandLine (@('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath) + $script:ForwardArgs)
    $script:Relaunched = $true   # La ventana elevada hace su propia pausa al final.
    try { $child = Start-Process -FilePath 'powershell.exe' -ArgumentList $argLine -Verb RunAs -Wait -PassThru }
    catch { throw (New-ExitError -Code 2 -Message 'No se otorgaron los permisos de administrador. Instalación cancelada.') }
    $msg = if ($child.ExitCode -eq 0) { 'La instalación siguió en la ventana de administrador y terminó bien.' }
    else { "La instalación siguió en la ventana de administrador y terminó con código $($child.ExitCode). Los detalles están en esa ventana y en el log ($($script:LogDir))." }
    throw (New-ExitError -Code $child.ExitCode -Message $msg)
  }

  if ($DryRun) {
    $what = if ($Update -or $Rollback) { 'del actualizador (no se cambia nada)' } else { 'del instalador (no se instala ni se guarda nada)' }
    Write-Ui "Audio2text: simulación $what." -ForegroundColor Cyan
  }
  else {
    $logPath = Start-InstallLog -LogDir $script:LogDir
    Unregister-Resume
    $script:LogPath = $logPath
    Write-Log "Audio2text: instalador · $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') · Windows $([Environment]::OSVersion.Version) · PowerShell $($PSVersionTable.PSVersion)"
    Write-Host ''
    Write-Host $(if ($script:Fancy) { '  ' + (Add-Ink 'Audio2text' 'Title') } else { '  Audio2text' })
  }

  if ($Update -or $Rollback) {
    Invoke-UpdateMain
    throw (New-ExitError -Code 0 -Message '')
  }

  $previous = $null
  if (-not $DryRun) { $previous = Read-InstallState -Path $script:StatePath }

  # --- Solo la prueba de rendimiento -------------------------------------------------------
  if ($Benchmark) {
    if (-not $previous -or -not (Test-StageDone -State $previous -Number 8)) {
      throw (New-ExitError -Code 3 -Message 'No hay una instalación terminada para medir. Ejecutá primero el instalador completo.')
    }
    $script:State = $previous
    $script:Dir = $previous.InstallDir
    $facts = Get-SystemFacts
    if ($facts.Nvidia) { $script:GpuName = $facts.Nvidia.Name }
    Set-InstallContext -InstallMode $script:State.Mode
    $script:Title = 'Midiendo el rendimiento'
    $script:Plan = @(
      [pscustomobject]@{ Number = 1; Name = 'Arranque de Docker'; Weight = 5; ReferenceSeconds = 60 },
      [pscustomobject]@{ Number = 2; Name = 'Prueba de rendimiento'; Weight = 95; ReferenceSeconds = 600 })
    Start-Stage 1
    Invoke-StageDockerStart -SkipGpuTest
    Start-Stage 2
    Invoke-StageBenchmark
    Complete-Stage -State $script:State -Number 9
    Save-InstallState -Path $script:StatePath -State $script:State
    Hide-Screen
    foreach ($l in $script:BenchSummary) { Write-Ui "  $l" }
    throw (New-ExitError -Code 0 -Message '')
  }

  # --- Etapa 1: detección, carpeta y verificaciones ---------------------------------------
  Write-Ui ''
  Write-Ui '  Detección y verificaciones' -ForegroundColor White
  $facts = Get-SystemFacts
  Write-DetectionLog -Facts $facts

  $givenDir = $InstallDir
  if (-not $givenDir -and $previous) {
    $givenDir = $previous.InstallDir
    Write-Ui "    Se retoma la instalación en $givenDir."
  }
  if (-not $givenDir -and $DryRun) {
    Write-Bad 'Con -DryRun hay que indicar la carpeta con -InstallDir <ruta>.'
    throw (New-ExitError -Code 3 -Message '')
  }
  if ($previous -and $InstallDir -and ($previous.InstallDir -ine (Get-InstallDirInfo -Path $InstallDir -Facts $facts).Path)) {
    Write-Warn "Había una instalación en curso en $($previous.InstallDir); se empieza una nueva en $InstallDir."
    $previous = $null
  }
  $folder = Resolve-InstallFolder -Facts $facts -Given $givenDir -PreviousState $previous
  $script:Dir = $folder.Path
  Write-Ui "    Carpeta: $($script:Dir)"
  if ($folder.Check.IsReinstall -and -not $previous -and -not $DryRun) {
    if (-not $InstallDir -and -not (Read-YesNo 'Hay una instalación anterior de Audio2text en esa carpeta. ¿Reinstalar conservando los datos y la configuración?')) {
      throw (New-ExitError -Code 2 -Message 'Instalación cancelada.')
    }
  }

  # Modo
  $resumeWithState = $Resume -and $previous
  if ($resumeWithState) {
    $installMode = $previous.Mode
    $modeReason = $previous.ModeReason
    Write-Ui "    Se conserva el modo guardado: $installMode."
  }
  else {
    $resolved = Resolve-ModeInteractive -Facts $facts -Interactive (-not $DryRun) -InstallPath $script:Dir
    $facts = $resolved.Facts
    $installMode = $resolved.Result.Mode
    $modeReason = $resolved.Result.Reason
    foreach ($w in $resolved.Result.Warnings) { Write-Warn $w }
  }
  if ($facts.Nvidia) { $script:GpuName = $facts.Nvidia.Name }

  switch ($installMode) {
    'Gpu' { Write-Ui '    Modo: GPU' -ForegroundColor Green }
    'Cpu' { Write-Ui '    Modo: CPU' -ForegroundColor Green }
    'DriverNeeded' { Write-Ui '    Modo: falta el driver de NVIDIA' -ForegroundColor Yellow }
    default { Write-Ui '    Modo: no se puede instalar' -ForegroundColor Red }
  }
  Write-Ui "    Motivo: $modeReason"
  if ($installMode -eq 'Error') { throw (New-ExitError -Code 3 -Message $modeReason) }

  if ($DryRun) {
    $planMode = if ($installMode -eq 'DriverNeeded') { 'Gpu' } else { $installMode }
    if ($installMode -eq 'DriverNeeded') {
      Write-Ui 'Al instalar se va a ofrecer abrir la página de drivers de NVIDIA o seguir en modo CPU.'
    }
    $problems = Test-Prerequisites -Facts $facts -InstallMode $planMode -Folder $folder -CheckSpace (-not $folder.Check.IsReinstall)
    Write-StagePlan -InstallMode $planMode
    if ($problems.Count -gt 0) {
      Write-Ui ''
      Write-Ui 'La instalación no podría seguir:' -ForegroundColor Red
      foreach ($p in $problems) { Write-Ui "  - $p" -ForegroundColor Red }
      throw (New-ExitError -Code 3 -Message '')
    }
    Write-Ui ''
    Write-Ui 'Simulación terminada: no se instaló ni se guardó nada.' -ForegroundColor Cyan
    throw (New-ExitError -Code 0 -Message '')
  }

  # Estado: nuevo, retomado o con cambio de modo (§5.1.4).
  if ($previous) {
    $script:State = $previous
    if ($script:State.Mode -ne $installMode) {
      $change = $true
      if ($Mode -eq 'Auto') {
        $change = Read-YesNo ("La instalación anterior es para {0}; ahora se detecta {1} ({2}). ¿Cambiar a {1}? Se conservan los trabajos." -f $script:State.Mode.ToUpper(), $installMode.ToUpper(), $modeReason)
      }
      if ($change) {
        Write-Ui "Cambio de modo: $($script:State.Mode) -> $installMode. Motivo: $modeReason" -ForegroundColor Yellow
        $script:State.Mode = $installMode
        $script:State.ModeReason = $modeReason
        Reset-StagesFrom -State $script:State -Number 4
      }
      else {
        Write-Ui "Se conserva el modo $($script:State.Mode) de la instalación anterior."
        $installMode = $script:State.Mode
      }
    }
  }
  else {
    $script:State = New-InstallState -InstallDir $script:Dir -Mode $installMode -ModeReason $modeReason
  }
  $refToUse = $Ref
  if (-not $script:RefExplicit -and ($script:State.PSObject.Properties.Name -contains 'Ref') -and $script:State.Ref) { $refToUse = $script:State.Ref }
  Add-Member -InputObject $script:State -NotePropertyName 'Ref' -NotePropertyValue $refToUse -Force
  Set-InstallContext -InstallMode $script:State.Mode

  $checkSpace = -not $folder.Check.IsReinstall -and -not (Test-StageDone -State $script:State -Number 6)
  while ($true) {
    $problems = Test-Prerequisites -Facts $facts -InstallMode $script:State.Mode -Folder $folder -CheckSpace $checkSpace
    if ($problems.Count -eq 0) { break }
    $onlySpace = @($problems | Where-Object { $_ -notmatch '^Falta espacio' }).Count -eq 0
    if ($onlySpace -and -not $InstallDir -and -not $previous) {
      Write-Ui 'Elegí otra carpeta, en una unidad con más espacio libre.' -ForegroundColor Yellow
      $folder = Resolve-InstallFolder -Facts $facts -Given $null -PreviousState $null
      $script:Dir = $folder.Path
      $script:State.InstallDir = $script:Dir
      Set-InstallContext -InstallMode $script:State.Mode
      continue
    }
    throw (New-ExitError -Code 3 -Message ("No se puede instalar:`n  - " + ($problems -join "`n  - ")))
  }

  # Si ya estaba todo hecho, se ofrece actualizar con el actualizador (respaldo y vuelta atrás).
  if ((Get-NextStage -State $script:State) -gt 9 -and -not $Resume) {
    if (Read-YesNo 'Audio2text ya está instalado. ¿Actualizarlo a la última versión publicada?' $false) {
      Save-InstallState -Path $script:StatePath -State $script:State
      Invoke-Update
      throw (New-ExitError -Code 0 -Message '')
    }
  }

  Complete-Stage -State $script:State -Number 1
  Save-InstallState -Path $script:StatePath -State $script:State

  # --- Etapas 2 a 9 --------------------------------------------------------------------------
  $handlers = @{
    2 = { Invoke-StageWsl }
    3 = { Invoke-StageDockerDesktop }
    4 = { Invoke-StageDockerStart }
    5 = { Invoke-StageCode }
    6 = { Invoke-StageBuild }
    7 = { Invoke-StageModels }
    8 = { Invoke-StageStartApp }
    9 = { Invoke-StageBenchmark }
  }
  $alwaysRun = @(4, 8)   # Docker y la app tienen que estar corriendo en cada ejecución.
  for ($n = 2; $n -le 9; $n++) {
    $name = $script:Plan[$n - 1].Name
    if ((Test-StageDone -State $script:State -Number $n) -and ($alwaysRun -notcontains $n)) {
      if (Test-StageStillValid -Number $n) {
        Write-Ui ("Etapa {0}/9 ({1}): ya estaba hecha." -f $n, $name) -ForegroundColor DarkCyan
        continue
      }
      Write-Ui ("Etapa {0}/9 ({1}): estaba hecha, pero la verificación falló; se repite." -f $n, $name) -ForegroundColor Yellow
    }
    Start-Stage $n
    & $handlers[$n]
    Complete-Stage -State $script:State -Number $n
    if ($n -eq 5) {
      # Código nuevo: hay que reconstruir las imágenes.
      $script:State.CompletedStages = @($script:State.CompletedStages | Where-Object { $_ -ne 6 })
    }
    Save-InstallState -Path $script:StatePath -State $script:State
    Update-StageProgress -Fraction 1 -Status 'Listo'
  }

  Write-FinalSummary
}
catch {
  Hide-Screen
  $ex = $_.Exception
  if ($ex.Data.Contains('A2TExitCode')) {
    $script:ExitCode = [int]$ex.Data['A2TExitCode']
    if ($ex.Message) {
      $color = if ($script:ExitCode -eq 0) { 'Cyan' } elseif ($script:ExitCode -eq 2) { 'Yellow' } else { 'Red' }
      Write-Ui ''
      foreach ($l in ($ex.Message -split "`n")) { Write-Ui "  $l" -ForegroundColor $color }
    }
  }
  else {
    $script:ExitCode = 1
    if ($script:State -and -not $DryRun) {
      try { Save-InstallState -Path $script:StatePath -State $script:State } catch { }
    }
    if ($logPath) { Show-StageFailure -ErrorObject $_ -LogPath $logPath }
    else { Show-StageFailure -ErrorObject $_ -LogPath '(sin log en la simulación)' -NoExplorer }
  }
}
finally {
  Hide-Screen
  if ($logPath) { Stop-InstallLog }
}

if (-not $DryRun -and -not $NoPause -and -not $script:Relaunched -and $Host.Name -eq 'ConsoleHost' -and [Environment]::UserInteractive) {
  [void](Read-Host 'Presioná Enter para cerrar')
}
exit $script:ExitCode
