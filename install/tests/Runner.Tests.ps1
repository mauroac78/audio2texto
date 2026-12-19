Import-Module "$PSScriptRoot\..\lib\Runner.psm1" -Force

Describe "Invoke-Logged" {
  It "returns the exit code, keeps the tail and redacts secrets in tail and log" {
    $logged = New-Object System.Collections.Generic.List[string]
    $r = Invoke-Logged -FilePath cmd.exe -ArgumentList '/c', 'echo hola & echo secreto & exit 3' -Redact 'secreto' -LogWriter { param($l) $logged.Add($l) }
    $r.ExitCode | Should Be 3
    ($r.Tail -join "`n") | Should Match "hola"
    ($r.Tail -join "`n") | Should Not Match "secreto"
    ($logged -join "`n") | Should Not Match "secreto"
    ($logged -join "`n") | Should Match "\*\*\*"
  }
  It "captures stderr too" {
    $r = Invoke-Logged -FilePath cmd.exe -ArgumentList '/c', 'echo fallo 1>&2' -LogWriter { param($l) }
    ($r.Tail -join "`n") | Should Match "fallo"
  }
  It "calls OnLine for every line" {
    $seen = New-Object System.Collections.Generic.List[string]
    Invoke-Logged -FilePath cmd.exe -ArgumentList '/c', 'echo uno & echo dos' -OnLine { param($l) $seen.Add($l.Trim()) } -LogWriter { param($l) } | Out-Null
    ($seen -join ",") | Should Be "uno,dos"
  }
  It "passes environment variables to the child only" {
    $r = Invoke-Logged -FilePath cmd.exe -ArgumentList '/c', 'echo %A2T_TEST_VAR%' -Environment @{ A2T_TEST_VAR = 'valor-hijo' } -LogWriter { param($l) }
    ($r.Tail -join "`n") | Should Match "valor-hijo"
    $env:A2T_TEST_VAR | Should BeNullOrEmpty
  }
  It "keeps only the last 20 lines in the tail" {
    $r = Invoke-Logged -FilePath cmd.exe -ArgumentList '/c', 'for /L %i in (1,1,30) do @echo linea %i' -LogWriter { param($l) }
    $r.Tail.Count | Should Be 20
    $r.Tail[19].Trim() | Should Be "linea 30"
  }
}

Describe "ConvertTo-CommandLine" {
  It "quotes arguments with spaces and escapes quotes" {
    ConvertTo-CommandLine @('compose', '-f', 'D:\Mis Apps\Martín\app\docker\docker-compose.yml', 'say "hi"', '') |
      Should Be 'compose -f "D:\Mis Apps\Martín\app\docker\docker-compose.yml" "say \"hi\"" ""'
  }
  It "doubles trailing backslashes inside quotes" {
    ConvertTo-CommandLine @('C:\Mis Apps\') | Should Be '"C:\Mis Apps\\"'
  }
}

Describe "Assert-Success" {
  It "throws a stage error with stage, command and tail" {
    $r = @{ ExitCode = 3; Tail = @('linea final') }
    $err = $null
    try { Assert-Success -Result $r -Stage 'Construcción de la app' -Command 'docker compose build' } catch { $err = $_ }
    $err | Should Not BeNullOrEmpty
    $err.Exception.Message | Should Match 'Construcción de la app'
    $err.Exception.Message | Should Match 'docker compose build'
    $err.Exception.Stage | Should Be 'Construcción de la app'
    $err.Exception.ExitCode | Should Be 3
    ($err.Exception.Tail -join '') | Should Be 'linea final'
  }
  It "does nothing on exit code 0" {
    { Assert-Success -Result @{ ExitCode = 0; Tail = @() } -Stage 'x' -Command 'y' } | Should Not Throw
  }
}

Describe "Wait-Until" {
  It "gives up after the timeout without really sleeping" {
    $script:t = 0
    $start = Get-Date
    $ok = Wait-Until -Condition { $false } -TimeoutSeconds 300 -IntervalSeconds 10 -Message 'Esperando a Docker…' `
      -Clock { $script:t } -Sleep { param($s) $script:t += $s } -Quiet
    $ok | Should Be $false
    $script:t | Should Be 300
    ((Get-Date) - $start).TotalSeconds | Should BeLessThan 5
  }
  It "returns true as soon as the condition holds" {
    $script:calls = 0
    $script:t = 0
    $ok = Wait-Until -Condition { $script:calls++; $script:calls -ge 3 } -TimeoutSeconds 300 -IntervalSeconds 10 -Message 'x' `
      -Clock { $script:t } -Sleep { param($s) $script:t += $s } -Quiet
    $ok | Should Be $true
    $script:calls | Should Be 3
  }
  It "treats a throwing condition as not ready" {
    $script:t = 0
    Wait-Until -Condition { throw 'todavía no' } -TimeoutSeconds 20 -IntervalSeconds 10 -Message 'x' `
      -Clock { $script:t } -Sleep { param($s) $script:t += $s } -Quiet | Should Be $false
  }
}

Describe "Install log" {
  It "keeps messages and technical detail, with the secrets already hidden" {
    $log = Start-InstallLog -LogDir (Join-Path $TestDrive 'logs')
    try {
      Write-Ui 'Mensaje con acentos: ¿año?' 6>$null
      Invoke-Logged -FilePath cmd.exe -ArgumentList '/c', 'echo detalle secreto' -Redact 'secreto' 6>$null | Out-Null
    }
    finally { Stop-InstallLog }
    $text = [IO.File]::ReadAllText($log)
    $text | Should Match 'Mensaje con acentos: ¿año\?'
    $text | Should Match 'detalle \*\*\*'
    $text | Should Not Match 'secreto'
  }
  It "does nothing without an open log" {
    { Write-Log 'nada' } | Should Not Throw
  }
}
