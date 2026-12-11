Import-Module "$PSScriptRoot\..\lib\State.psm1" -Force

Describe "Install state" {
  It "round-trips through a path with spaces and accents" {
    $path = Join-Path $TestDrive "Mis Apps\Martín\install-state.json"
    $s = New-InstallState -InstallDir "D:\Mis Apps\Martín" -Mode Gpu -ModeReason "GPU NVIDIA RTX 3060"
    Complete-Stage -State $s -Number 1
    Save-InstallState -Path $path -State $s
    $back = Read-InstallState -Path $path
    $back.InstallDir | Should Be "D:\Mis Apps\Martín"
    $back.Mode | Should Be "Gpu"
    $back.ModeReason | Should Be "GPU NVIDIA RTX 3060"
    Test-StageDone -State $back -Number 1 | Should Be $true
    Test-StageDone -State $back -Number 2 | Should Be $false
  }
  It "writes UTF-8 without BOM" {
    $path = Join-Path $TestDrive "nobom.json"
    Save-InstallState -Path $path -State (New-InstallState -InstallDir "C:\A" -Mode Cpu -ModeReason "x")
    $bytes = [IO.File]::ReadAllBytes($path)
    $bytes[0] | Should Be ([byte][char]'{')
  }
  It "does not duplicate completed stages" {
    $s = New-InstallState -InstallDir "C:\A" -Mode Cpu -ModeReason "x"
    Complete-Stage -State $s -Number 3
    Complete-Stage -State $s -Number 3
    @($s.CompletedStages).Count | Should Be 1
  }
  It "returns null for a corrupt file instead of throwing" {
    $path = Join-Path $TestDrive "corrupt.json"
    Set-Content -LiteralPath $path -Value "{ no es json"
    Read-InstallState -Path $path | Should BeNullOrEmpty
  }
  It "returns null for a missing file" {
    Read-InstallState -Path (Join-Path $TestDrive "missing.json") | Should BeNullOrEmpty
  }
  It "a partial state (stages 1-5) resumes at stage 6" {
    $s = New-InstallState -InstallDir "C:\A" -Mode Gpu -ModeReason "x"
    1..5 | ForEach-Object { Complete-Stage -State $s -Number $_ }
    $path = Join-Path $TestDrive "partial.json"
    Save-InstallState -Path $path -State $s
    Get-NextStage -State (Read-InstallState -Path $path) | Should Be 6
  }
  It "a fresh state starts at stage 1 and a finished one returns 10" {
    $s = New-InstallState -InstallDir "C:\A" -Mode Gpu -ModeReason "x"
    Get-NextStage -State $s | Should Be 1
    1..9 | ForEach-Object { Complete-Stage -State $s -Number $_ }
    Get-NextStage -State $s | Should Be 10
  }
  It "Reset-StagesFrom forgets a stage and the ones after it" {
    $s = New-InstallState -InstallDir "C:\A" -Mode Gpu -ModeReason "x"
    1..7 | ForEach-Object { Complete-Stage -State $s -Number $_ }
    Reset-StagesFrom -State $s -Number 4
    Get-NextStage -State $s | Should Be 4
    @($s.CompletedStages).Count | Should Be 3
  }
}
