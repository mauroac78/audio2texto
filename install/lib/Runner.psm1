# Ejecución de comandos externos con log, redacción de secretos y espera con timeout.
# Windows PowerShell 5.1.

Set-StrictMode -Version 2.0

if (-not ('A2T.ProcessPump' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;

namespace A2T {
  public class InstallStageException : Exception {
    public string Stage;
    public string Command;
    public string[] Tail;
    public int ExitCode;
    public InstallStageException(string message, string stage, string command, string[] tail, int exitCode) : base(message) {
      Stage = stage; Command = command; Tail = tail; ExitCode = exitCode;
    }
  }

  public class ProcessPump {
    private Process p;
    private ConcurrentQueue<string> q = new ConcurrentQueue<string>();

    public ProcessPump(string file, string args, Hashtable env, string workDir) {
      ProcessStartInfo psi = new ProcessStartInfo(file, args);
      psi.UseShellExecute = false;
      psi.RedirectStandardOutput = true;
      psi.RedirectStandardError = true;
      psi.CreateNoWindow = true;
      psi.StandardOutputEncoding = Encoding.UTF8;
      psi.StandardErrorEncoding = Encoding.UTF8;
      if (!String.IsNullOrEmpty(workDir)) { psi.WorkingDirectory = workDir; }
      if (env != null) {
        foreach (DictionaryEntry e in env) {
          psi.EnvironmentVariables[(string)e.Key] = e.Value == null ? null : e.Value.ToString();
        }
      }
      p = new Process();
      p.StartInfo = psi;
      p.OutputDataReceived += (s, e) => { if (e.Data != null) { q.Enqueue(e.Data); } };
      p.ErrorDataReceived += (s, e) => { if (e.Data != null) { q.Enqueue(e.Data); } };
      p.Start();
      p.BeginOutputReadLine();
      p.BeginErrorReadLine();
    }

    public bool TryDequeue(out string line) { return q.TryDequeue(out line); }
    public bool HasExited { get { return p.HasExited; } }
    public void WaitForExit() { p.WaitForExit(); }
    public int ExitCode { get { return p.ExitCode; } }
  }
}
'@
}

function ConvertTo-CommandLine {
  # Une argumentos con las reglas de comillas de Windows (CommandLineToArgvW).
  [CmdletBinding()]
  param([Parameter(Position = 0)][AllowEmptyCollection()][AllowEmptyString()][string[]]$Arguments = @())
  $parts = foreach ($a in $Arguments) {
    if ($null -eq $a -or $a -eq '') { '""'; continue }
    if ($a -notmatch '[\s"]') { $a; continue }
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('"')
    $bs = 0
    foreach ($c in $a.ToCharArray()) {
      if ($c -eq '\') { $bs++; continue }
      if ($c -eq '"') { [void]$sb.Append('\' * (2 * $bs + 1)); [void]$sb.Append('"') }
      else { [void]$sb.Append('\' * $bs); [void]$sb.Append($c) }
      $bs = 0
    }
    [void]$sb.Append('\' * (2 * $bs))
    [void]$sb.Append('"')
    $sb.ToString()
  }
  return ($parts -join ' ')
}

function Protect-Text {
  param([string]$Text, [string[]]$Redact)
  if ($null -eq $Text) { return $Text }
  foreach ($s in $Redact) { if ($s) { $Text = $Text.Replace($s, '***') } }
  return $Text
}

# ---------------------------------------------------------------------------------------------
# Log y pantalla
# El log guarda todo, también el detalle de Docker. En pantalla se ve solo lo que le sirve a quien
# instala: mensajes comunes, o un cuadro que se redibuja mientras hay una etapa en curso.
# ---------------------------------------------------------------------------------------------
if (-not ('A2T.Terminal' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace A2T {
  public static class Terminal {
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int n);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetConsoleMode(IntPtr h, out uint mode);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetConsoleMode(IntPtr h, uint mode);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool WriteConsoleW(IntPtr h, string text, int chars, out int written, IntPtr reserved);

    // Prende las secuencias ANSI. Falso si la salida no es una consola o no las entiende.
    public static bool EnableAnsi() {
      IntPtr h = GetStdHandle(-11);
      uint mode;
      if (!GetConsoleMode(h, out mode)) { return false; }
      return (mode & 4) != 0 || SetConsoleMode(h, mode | 4);
    }

    // Directo a la consola en Unicode: no depende de la página de códigos.
    public static void Write(string text) {
      IntPtr h = GetStdHandle(-11);
      int done = 0;
      while (done < text.Length) {
        int n = Math.Min(8000, text.Length - done);
        int written;
        if (!WriteConsoleW(h, text.Substring(done, n), n, out written, IntPtr.Zero) || written <= 0) { return; }
        done += written;
      }
    }
  }
}
'@
}

$script:LogStream = $null
$script:Screen = @{ Fancy = $false; Live = $false; Frame = $null; Since = $null; LastDraw = [DateTime]::MinValue; WindowTitle = $null }

function Start-InstallLog {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$LogDir)
  Stop-InstallLog
  if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
  $path = Join-Path $LogDir ('install-{0}.log' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
  $file = New-Object IO.FileStream($path, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite)
  $script:LogStream = New-Object IO.StreamWriter($file, (New-Object Text.UTF8Encoding $true))
  $script:LogStream.AutoFlush = $true
  return $path
}

function Stop-InstallLog {
  if ($script:LogStream) { try { $script:LogStream.Dispose() } catch { } }
  $script:LogStream = $null
}

function Write-Log {
  [CmdletBinding()]
  param([Parameter(Position = 0)][AllowEmptyString()][AllowNull()][string]$Text)
  if (-not $script:LogStream) { return }
  # Un disco lleno no tiene que frenar la instalación.
  try { $script:LogStream.WriteLine($(if ($Text) { '{0:HH:mm:ss}  {1}' -f (Get-Date), $Text } else { '' })) } catch { }
}

function Write-Ui {
  # Mensaje para quien instala. Con el cuadro en pantalla va solo al log.
  [CmdletBinding()]
  param(
    [Parameter(Position = 0)][AllowEmptyString()][AllowNull()][string]$Text,
    [ConsoleColor]$ForegroundColor
  )
  Write-Log $Text
  if ($script:Screen.Live) { return }
  if ($PSBoundParameters.ContainsKey('ForegroundColor')) { Write-Host $Text -ForegroundColor $ForegroundColor } else { Write-Host $Text }
}

function Write-Detail {
  # Detalle técnico: al log. Sin una consola que sepa dibujar, también a la salida.
  [CmdletBinding()]
  param([Parameter(Position = 0)][AllowEmptyString()][AllowNull()][string]$Text)
  Write-Log $Text
  if (-not $script:Screen.Fancy) { Write-Host $Text -ForegroundColor DarkGray }
}

function Initialize-Screen {
  # Verdadero si se puede dibujar. Con la salida redirigida (o A2T_PLANO=1) queda el texto común.
  $script:Screen.Fancy = $false
  if ($env:A2T_PLANO -or $Host.Name -ne 'ConsoleHost') { return $false }
  try {
    if ([Console]::IsOutputRedirected) { return $false }
    $script:Screen.Fancy = [A2T.Terminal]::EnableAnsi()
  }
  catch { $script:Screen.Fancy = $false }
  return $script:Screen.Fancy
}

function Show-Screen {
  # Muestra o actualiza el cuadro. Usa la pantalla alternativa de la terminal: al ocultarlo vuelve lo
  # que había antes, y cambiar el tamaño de la ventana no deja restos.
  [CmdletBinding()]
  param([Parameter(Mandatory)][hashtable]$Frame)
  $script:Screen.Frame = $Frame
  if (-not $script:Screen.Fancy) { return }
  if (-not $script:Screen.Live) {
    if (-not $script:Screen.Since) { $script:Screen.Since = Get-Date }
    try { $script:Screen.WindowTitle = $Host.UI.RawUI.WindowTitle } catch { }
    [A2T.Terminal]::Write("$([char]27)[?1049h$([char]27)[?25l$([char]27)[2J")
    $script:Screen.Live = $true
  }
  Update-Screen -Force
}

function Test-ScreenLive { return [bool]$script:Screen.Live }

function Set-ScreenStatus {
  [CmdletBinding()]
  param([Parameter(Mandatory, Position = 0)][string]$Text)
  if ($script:Screen.Frame) { $script:Screen.Frame.Status = $Text }
  Update-Screen -Force
}

function Update-Screen {
  # Redibuja como mucho dos veces por segundo, para que el reloj muestre que sigue andando.
  [CmdletBinding()]
  param([switch]$Force)
  if (-not $script:Screen.Live -or -not $script:Screen.Frame) { return }
  $now = [DateTime]::UtcNow
  if (-not $Force -and ($now - $script:Screen.LastDraw).TotalMilliseconds -lt 500) { return }
  $script:Screen.LastDraw = $now
  # Un error al dibujar no tiene que frenar la instalación.
  try {
    $size = $Host.UI.RawUI.WindowSize
    $lines = Format-ScreenFrame -Frame $script:Screen.Frame -Width $size.Width -Height $size.Height -ElapsedSeconds ((Get-Date) - $script:Screen.Since).TotalSeconds
    $e = [string][char]27
    [A2T.Terminal]::Write("$e[?25l$e[H" + ($lines -join "$e[K`r`n") + "$e[K$e[J")
    $Host.UI.RawUI.WindowTitle = '{0:0} % · {1}' -f [math]::Floor($script:Screen.Frame.Percent), $script:Screen.Frame.Title
  }
  catch { }
}

function Hide-Screen {
  # Antes de una pregunta, un error o el final. El cuadro vuelve solo con el próximo avance.
  if (-not $script:Screen.Live) { return }
  $script:Screen.Live = $false
  [A2T.Terminal]::Write("$([char]27)[0m$([char]27)[?25h$([char]27)[?1049l")
  if ($script:Screen.WindowTitle) { try { $Host.UI.RawUI.WindowTitle = $script:Screen.WindowTitle } catch { } }
}

function Invoke-Logged {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$FilePath,
    [AllowEmptyCollection()][string[]]$ArgumentList = @(),
    [scriptblock]$OnLine,
    [scriptblock]$OnTick,
    [int]$TickSeconds = 2,
    [string[]]$Redact = @(),
    [hashtable]$Environment,
    [string]$WorkingDirectory,
    [scriptblock]$LogWriter = { param($l) Write-Detail $l }
  )
  $cmdLine = ConvertTo-CommandLine $ArgumentList
  & $LogWriter (Protect-Text "> $FilePath $cmdLine" $Redact)
  $pump = New-Object A2T.ProcessPump($FilePath, $cmdLine, $Environment, $WorkingDirectory)
  $tail = New-Object System.Collections.Generic.Queue[string]
  $lastTick = Get-Date
  $handle = {
    $line = $null
    while ($pump.TryDequeue([ref]$line)) {
      $safe = Protect-Text $line $Redact
      & $LogWriter $safe
      $tail.Enqueue($safe)
      while ($tail.Count -gt 20) { [void]$tail.Dequeue() }
      if ($OnLine) { & $OnLine $safe }
    }
  }
  while (-not $pump.HasExited) {
    . $handle
    if ($OnTick -and ((Get-Date) - $lastTick).TotalSeconds -ge $TickSeconds) { & $OnTick; $lastTick = Get-Date }
    Update-Screen
    Start-Sleep -Milliseconds 100
  }
  $pump.WaitForExit()
  . $handle
  if ($OnTick) { & $OnTick }
  return @{ ExitCode = $pump.ExitCode; Tail = @($tail.ToArray()) }
}

function Assert-Success {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][object]$Result,
    [Parameter(Mandatory)][string]$Stage,
    [Parameter(Mandatory)][string]$Command
  )
  if ($Result.ExitCode -eq 0) { return }
  $msg = "Falló la etapa '$Stage': el comando '$Command' terminó con código $($Result.ExitCode)."
  throw (New-Object A2T.InstallStageException($msg, $Stage, $Command, [string[]]@($Result.Tail), [int]$Result.ExitCode))
}

function New-StageError {
  # Para fallas que no vienen de un comando externo (validaciones, timeouts).
  param([string]$Stage, [string]$Message, [string[]]$Tail = @())
  return (New-Object A2T.InstallStageException($Message, $Stage, '', $Tail, -1))
}

function Wait-Until {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][scriptblock]$Condition,
    [int]$TimeoutSeconds = 300,
    [int]$IntervalSeconds = 5,
    [string]$Message = 'Esperando…',
    [scriptblock]$Clock = { [double]([DateTime]::UtcNow - [DateTime]'2000-01-01').TotalSeconds },
    [scriptblock]$Sleep = { param($s) for ($i = 0; $i -lt $s * 2; $i++) { Start-Sleep -Milliseconds 500; Update-Screen } },
    [switch]$Quiet
  )
  $start = [double](& $Clock)
  $deadline = $start + $TimeoutSeconds
  if (-not $Quiet) { Write-Ui "    $Message"; Set-ScreenStatus $Message }
  while ($true) {
    $ok = $false
    try { $ok = [bool](& $Condition | Select-Object -Last 1) } catch { $ok = $false }
    if ($ok) { return $true }
    $now = [double](& $Clock)
    if ($now -ge $deadline) { return $false }
    & $Sleep $IntervalSeconds
  }
}

function Show-StageFailure {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][object]$ErrorObject,
    [Parameter(Mandatory)][string]$LogPath,
    [switch]$NoExplorer
  )
  $ex = $ErrorObject
  if ($ex -is [System.Management.Automation.ErrorRecord]) { $ex = $ex.Exception }
  Hide-Screen
  Write-Ui ''
  Write-Ui '  × La instalación se detuvo' -ForegroundColor Red
  Write-Ui ''
  if ($ex -is [A2T.InstallStageException]) {
    Write-Ui ("    Etapa:   {0}" -f $ex.Stage)
    if ($ex.Command) { Write-Detail ("    Comando: {0}" -f $ex.Command) }
    Write-Ui ("    {0}" -f $ex.Message)
    if ($ex.Tail -and $ex.Tail.Count -gt 0) {
      Write-Ui ''
      Write-Ui '    Lo último que informó:'
      foreach ($l in $ex.Tail) { Write-Ui "      $l" -ForegroundColor Yellow }
    }
  }
  else {
    Write-Ui "    $($ex.Message)"
    if ($ErrorObject -is [System.Management.Automation.ErrorRecord] -and $ErrorObject.ScriptStackTrace) {
      Write-Ui $ErrorObject.ScriptStackTrace -ForegroundColor DarkYellow
    }
  }
  Write-Ui ''
  Write-Ui '    Volvé a abrir el instalador: sigue desde esta etapa.'
  Write-Ui "    Detalle técnico: $LogPath"
  if (-not $NoExplorer -and (Test-Path -LiteralPath $LogPath)) {
    Start-Process explorer.exe -ArgumentList "/select,`"$LogPath`""
  }
}

Export-ModuleMember -Function ConvertTo-CommandLine, Protect-Text, Start-InstallLog, Stop-InstallLog, Write-Log, Write-Ui, Write-Detail, Initialize-Screen,
Show-Screen, Test-ScreenLive, Set-ScreenStatus, Update-Screen, Hide-Screen, Invoke-Logged, Assert-Success, New-StageError, Wait-Until, Show-StageFailure
