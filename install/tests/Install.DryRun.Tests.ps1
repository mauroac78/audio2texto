$script:Installer = Resolve-Path "$PSScriptRoot\..\install.ps1" -ErrorAction SilentlyContinue
$script:StatePath = Join-Path $env:LOCALAPPDATA 'Audio2text\install-state.json'
$script:RunOnceKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'

function Test-RunOnceEntry {
  $null -ne (Get-ItemProperty -Path $script:RunOnceKey -Name 'Audio2textInstall' -ErrorAction SilentlyContinue)
}

Describe "install.ps1 -DryRun" {
  It "exists" {
    $script:Installer | Should Not BeNullOrEmpty
  }

  $stateBefore = Test-Path -LiteralPath $script:StatePath
  $runOnceBefore = Test-RunOnceEntry
  $dir = Join-Path $TestDrive 'Mis Apps\Martín'
  $out = ''
  $code = -1
  if ($script:Installer) {
    $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script:Installer -DryRun -InstallDir $dir 2>&1 | Out-String
    $code = $LASTEXITCODE
  }

  It "exits 0, or 3 when this machine lacks disk space" {
    if ($code -eq 3) { $out | Should Match 'Falta espacio' } else { $code | Should Be 0 }
  }
  It "reports the detected mode with its reason" {
    if ($out -match 'Modo: GPU') { $out | Should Match 'GPU NVIDIA' }
    else {
      $out | Should Match 'Modo: CPU'
      $out | Should Match 'No se encontró una GPU NVIDIA'
    }
  }
  It "lists the 9 stages" {
    foreach ($name in 'Detección y verificaciones', 'WSL2', 'Docker Desktop', 'Arranque de Docker', 'Descarga de la app',
      'Construcción de la app', 'Modelos', 'Inicio de la app', 'Prueba de rendimiento') {
      $out | Should Match ([regex]::Escape($name))
    }
  }
  It "shows the chosen folder with spaces and accents" {
    $out | Should Match ([regex]::Escape($dir))
  }
  It "writes no state and no resume entry" {
    (Test-Path -LiteralPath $script:StatePath) | Should Be $stateBefore
    (Test-RunOnceEntry) | Should Be $runOnceBefore
  }
  It "requires -InstallDir" {
    if ($script:Installer) {
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script:Installer -DryRun 2>&1 | Out-Null
      $LASTEXITCODE | Should Be 3
    }
  }
}
