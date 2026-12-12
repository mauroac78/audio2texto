Import-Module "$PSScriptRoot\..\lib\Detect.psm1" -Force

Describe "ConvertFrom-NvidiaSmiCsv" {
  It "parses name, driver and VRAM" {
    $r = ConvertFrom-NvidiaSmiCsv "NVIDIA GeForce RTX 3060, 560.94, 12288"
    $r.Name | Should Be "NVIDIA GeForce RTX 3060"
    $r.DriverVersion | Should Be ([version]"560.94")
    $r.VramMiB | Should Be 12288
  }
  It "uses the first GPU when there are several" {
    (ConvertFrom-NvidiaSmiCsv "NVIDIA RTX 4090, 566.03, 24564`r`nNVIDIA RTX 3060, 566.03, 12288").VramMiB | Should Be 24564
  }
  It "returns null on error text" {
    ConvertFrom-NvidiaSmiCsv "NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver." | Should BeNullOrEmpty
  }
  It "returns null on empty text" {
    ConvertFrom-NvidiaSmiCsv "" | Should BeNullOrEmpty
  }
  It "reads the compute capability when it was asked for" {
    $r = ConvertFrom-NvidiaSmiCsv "NVIDIA GeForce RTX 5080 Laptop GPU, 621.47, 16303, 12.0"
    $r.Name | Should Be "NVIDIA GeForce RTX 5080 Laptop GPU"
    $r.VramMiB | Should Be 16303
    $r.ComputeCapability | Should Be ([version]"12.0")
  }
  It "leaves the compute capability empty when it was not asked for" {
    (ConvertFrom-NvidiaSmiCsv "NVIDIA GeForce RTX 3060, 560.94, 12288").ComputeCapability | Should BeNullOrEmpty
  }
  It "leaves the compute capability empty when nvidia-smi reports [N/A]" {
    $r = ConvertFrom-NvidiaSmiCsv "NVIDIA GeForce GTX 1060, 531.79, 6144, [N/A]"
    $r.Name | Should Be "NVIDIA GeForce GTX 1060"
    $r.ComputeCapability | Should BeNullOrEmpty
  }
}

Describe "ConvertFrom-WslVersionText" {
  It "reads the Spanish output of wsl --version" {
    ConvertFrom-WslVersionText "Versión de WSL: 3.0.5.0`r`nVersión de kernel: 6.18.58.1-1" | Should Be ([version]"3.0.5.0")
  }
  It "reads the English output" {
    ConvertFrom-WslVersionText "WSL version: 2.1.5.0`nKernel version: 5.15.146.1-2" | Should Be ([version]"2.1.5.0")
  }
  It "ignores NUL characters from UTF-16 output" {
    ConvertFrom-WslVersionText ("WSL version: 2.0.14.0" -replace '(.)', "`$1`0") | Should Be ([version]"2.0.14.0")
  }
  It "returns null when there is no version (old inbox wsl.exe)" {
    ConvertFrom-WslVersionText "Invalid command line option: --version" | Should BeNullOrEmpty
  }
}

Describe "Find-DockerDesktop" {
  It "finds a per-user install (LOCALAPPDATA\Programs\DockerDesktop)" {
    $exists = { param($p) $p -eq 'C:\Users\Martín López\AppData\Local\Programs\DockerDesktop\resources\bin\docker.exe' }
    $r = Find-DockerDesktop -Candidates @('C:\Program Files\Docker\Docker', 'C:\Users\Martín López\AppData\Local\Programs\DockerDesktop') -PathExists $exists
    $r.Dir | Should Be 'C:\Users\Martín López\AppData\Local\Programs\DockerDesktop'
    $r.DesktopExe | Should Be 'C:\Users\Martín López\AppData\Local\Programs\DockerDesktop\Docker Desktop.exe'
    $r.Resources | Should Be 'C:\Users\Martín López\AppData\Local\Programs\DockerDesktop\resources\bin'
  }
  It "prefers the first candidate that has docker.exe" {
    $r = Find-DockerDesktop -Candidates @('C:\Program Files\Docker\Docker', 'E:\Otro') -PathExists { param($p) $true }
    $r.Bin | Should Be 'C:\Program Files\Docker\Docker\resources\bin\docker.exe'
  }
  It "skips empty candidates and returns null when nothing is installed" {
    Find-DockerDesktop -Candidates @('', $null, 'C:\Program Files\Docker\Docker') -PathExists { param($p) $false } | Should BeNullOrEmpty
  }
}

Describe "Test-HfTokenFormat" {
  $good = 'hf_' + ('aB3' * 11) + 'x'   # 37 caracteres, como un token real
  It "accepts a well-formed token" {
    Test-HfTokenFormat -Token $good | Should BeNullOrEmpty
  }
  It "explains Ctrl+V when the prompt got the control character instead of the text" {
    Test-HfTokenFormat -Token ([string][char]0x16) | Should Match 'clic derecho'
  }
  It "rejects other control characters too" {
    Test-HfTokenFormat -Token ($good + [char]0x1B) | Should Match 'clic derecho'
  }
  It "rejects a token that does not start with hf_" {
    Test-HfTokenFormat -Token ('xx_' + ('a' * 34)) | Should Match 'hf_'
  }
  It "rejects a token that is too short (only part of it was pasted)" {
    Test-HfTokenFormat -Token 'hf_abc123' | Should Match 'corto'
  }
  It "rejects spaces inside the token" {
    Test-HfTokenFormat -Token ('hf_' + ('a' * 17) + ' ' + ('b' * 17)) | Should Match 'espacio'
  }
  It "never echoes the token in the message" {
    $partial = 'hf_SECRETpart1'
    Test-HfTokenFormat -Token $partial | Should Not Match 'SECRET'
  }
}

Describe "Get-HfTokenAccess" {
  It "200 -> Ok" { (Get-HfTokenAccess -StatusCode 200).Result | Should Be 'Ok' }
  It "302 redirect to the file -> Ok" { (Get-HfTokenAccess -StatusCode 302).Result | Should Be 'Ok' }
  It "401 -> Invalid" {
    $r = Get-HfTokenAccess -StatusCode 401
    $r.Result | Should Be 'Invalid'
    $r.Message | Should Match 'no es válido'
  }
  It "403 -> NotAccepted, with the model page and the fine-grained hint" {
    $r = Get-HfTokenAccess -StatusCode 403
    $r.Result | Should Be 'NotAccepted'
    $r.Message | Should Match 'speaker-diarization-community-1'
    $r.Message | Should Match 'gated'
  }
  It "no answer (0) -> Unknown" { (Get-HfTokenAccess -StatusCode 0).Result | Should Be 'Unknown' }
  It "500 -> Unknown" { (Get-HfTokenAccess -StatusCode 500).Result | Should Be 'Unknown' }
}

Describe "Get-SystemFacts with nvidia-smi" {
  $dir = Join-Path ([IO.Path]::GetTempPath()) ('a2t-smi-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $dir -Force | Out-Null

  It "asks for the compute capability" {
    $fake = Join-Path $dir 'nuevo.cmd'
    Set-Content -Path $fake -Encoding Ascii -Value "@echo NVIDIA GeForce RTX 5080 Laptop GPU, 621.47, 16303, 12.0"
    $global:A2TFakeSmi = $fake
    Mock -ModuleName Detect Get-NvidiaSmiPath { $global:A2TFakeSmi }
    $f = Get-SystemFacts
    $f.Nvidia.ComputeCapability | Should Be ([version]"12.0")
  }
  It "asks again without it when an old driver rejects the field" {
    $fake = Join-Path $dir 'viejo.cmd'
    Set-Content -Path $fake -Encoding Ascii -Value @(
      '@echo off',
      'echo %* | findstr /c:"compute_cap" >nul && (echo Field "compute_cap" is not a valid field to query.& exit /b 2)',
      'echo NVIDIA GeForce GTX 1070, 531.79, 8192'
    )
    $global:A2TFakeSmi = $fake
    Mock -ModuleName Detect Get-NvidiaSmiPath { $global:A2TFakeSmi }
    $f = Get-SystemFacts
    $f.Nvidia.Name | Should Be "NVIDIA GeForce GTX 1070"
    $f.Nvidia.DriverVersion | Should Be ([version]"531.79")
    $f.Nvidia.ComputeCapability | Should BeNullOrEmpty
  }

  Remove-Variable -Name A2TFakeSmi -Scope Global -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}
