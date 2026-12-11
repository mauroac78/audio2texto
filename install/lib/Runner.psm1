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

function Start-InstallLog {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$LogDir)
  if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
  $path = Join-Path $LogDir ('install-{0}.log' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
  Start-Transcript -LiteralPath $path -Append | Out-Null
  return $path
}

function Stop-InstallLog {
  try { Stop-Transcript | Out-Null } catch { }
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
    [scriptblock]$LogWriter = { param($l) Write-Host $l -ForegroundColor DarkGray }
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
    [scriptblock]$Sleep = { param($s) Start-Sleep -Seconds $s },
    [switch]$Quiet
  )
  $start = [double](& $Clock)
  $deadline = $start + $TimeoutSeconds
  if (-not $Quiet) { Write-Host $Message }
  while ($true) {
    $ok = $false
    try { $ok = [bool](& $Condition | Select-Object -Last 1) } catch { $ok = $false }
    if ($ok) { return $true }
    $now = [double](& $Clock)
    if ($now -ge $deadline) { return $false }
    if (-not $Quiet) {
      Write-Progress -Id 3 -ParentId 2 -Activity $Message -Status ('{0:0} s de {1} s' -f ($now - $start), $TimeoutSeconds) -PercentComplete ([math]::Min(100, ($now - $start) / $TimeoutSeconds * 100))
    }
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
  Write-Host ''
  Write-Host '==================== LA INSTALACIÓN SE DETUVO ====================' -ForegroundColor Red
  if ($ex -is [A2T.InstallStageException]) {
    Write-Host ("Etapa:   {0}" -f $ex.Stage) -ForegroundColor Red
    if ($ex.Command) { Write-Host ("Comando: {0}" -f $ex.Command) -ForegroundColor Red }
    Write-Host $ex.Message -ForegroundColor Red
    if ($ex.Tail -and $ex.Tail.Count -gt 0) {
      Write-Host '--- Últimas líneas de la salida ---' -ForegroundColor Yellow
      foreach ($l in $ex.Tail) { Write-Host $l -ForegroundColor Yellow }
    }
  }
  else {
    Write-Host $ex.Message -ForegroundColor Red
    if ($ErrorObject -is [System.Management.Automation.ErrorRecord] -and $ErrorObject.ScriptStackTrace) {
      Write-Host $ErrorObject.ScriptStackTrace -ForegroundColor DarkYellow
    }
  }
  Write-Host ''
  Write-Host "Log completo: $LogPath" -ForegroundColor Cyan
  Write-Host 'Volvé a ejecutar el instalador para retomar desde esta etapa.' -ForegroundColor Cyan
  if (-not $NoExplorer -and (Test-Path -LiteralPath $LogPath)) {
    Start-Process explorer.exe -ArgumentList "/select,`"$LogPath`""
  }
}

Export-ModuleMember -Function ConvertTo-CommandLine, Protect-Text, Start-InstallLog, Stop-InstallLog, Invoke-Logged, Assert-Success, New-StageError, Wait-Until, Show-StageFailure
