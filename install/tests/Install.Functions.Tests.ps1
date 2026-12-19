# Funciones sueltas de install.ps1, cargadas desde el AST (sin ejecutar el script) y con el mismo modo estricto.
$installPath = Join-Path $PSScriptRoot '..\install.ps1'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($installPath, [ref]$null, [ref]$null)
function Import-InstallFunction([string]$Name) {
  $def = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $Name }, $true)
  if (-not $def) { throw "No se encontró la función $Name en install.ps1" }
  . ([scriptblock]::Create($def.Extent.Text))
  Set-Item -Path "function:global:$Name" -Value (Get-Item "function:$Name").ScriptBlock
}

Describe "Get-FolderBytes" {
  Import-InstallFunction 'Get-FolderBytes'
  $root = Join-Path ([IO.Path]::GetTempPath()) ('a2t-bytes-' + [guid]::NewGuid().ToString('N'))

  It "returns 0 for an empty folder in strict mode (the models folder before the first download)" {
    New-Item -ItemType Directory -Path (Join-Path $root 'vacia') -Force | Out-Null
    Set-StrictMode -Version 2.0
    try { Get-FolderBytes -Path (Join-Path $root 'vacia') | Should Be 0 }
    finally { Set-StrictMode -Off }
  }
  It "returns 0 for a folder that does not exist" {
    Get-FolderBytes -Path (Join-Path $root 'no-existe') | Should Be 0
  }
  It "adds up the files in subfolders" {
    $sub = Join-Path $root 'con archivos\sub'
    New-Item -ItemType Directory -Path $sub -Force | Out-Null
    [IO.File]::WriteAllBytes((Join-Path $root 'con archivos\a.bin'), (New-Object byte[] 100))
    [IO.File]::WriteAllBytes((Join-Path $sub 'b.bin'), (New-Object byte[] 23))
    Set-StrictMode -Version 2.0
    try { Get-FolderBytes -Path (Join-Path $root 'con archivos') | Should Be 123 }
    finally { Set-StrictMode -Off }
  }

  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}

Describe "Read-HfToken" {
  foreach ($m in 'Detect', 'Progress', 'Runner') { Import-Module (Join-Path $PSScriptRoot "..\lib\$m.psm1") -Force }
  foreach ($n in 'Read-HfToken', 'Write-Mark', 'Write-Ok', 'Write-Bad') { Import-InstallFunction $n }
  $good = 'hf_' + ('aB3' * 11) + 'x'
  $global:Warnings = New-Object System.Collections.Generic.List[string]
  # Respuestas simuladas: lo que se pega, lo que se elige en el menú y lo que responde Hugging Face.
  function global:Read-Host { param([Parameter(Position = 0)]$Prompt, [switch]$AsSecureString)
    $v = $global:TypedQueue.Dequeue()
    if ($v -eq '') { return (New-Object System.Security.SecureString) }
    return (ConvertTo-SecureString -String $v -AsPlainText -Force) }
  function global:Write-Warn([string]$Text) { $global:Warnings.Add($Text) }
  function global:Read-Choice { param($Title, $Options) $global:ChoiceQueue.Dequeue() }
  function global:Get-HfTokenStatusCode { param($Token) $global:StatusQueue.Dequeue() }
  function Set-Script([string[]]$Typed, [int[]]$Choices = @(), [int[]]$Statuses = @()) {
    $global:TypedQueue = New-Object System.Collections.Queue (, $Typed)
    $global:ChoiceQueue = New-Object System.Collections.Queue (, $Choices)
    $global:StatusQueue = New-Object System.Collections.Queue (, $Statuses)
  }

  It "Enter skips speaker identification" {
    Set-Script -Typed @('')
    Read-HfToken 6>$null | Should Be ''
  }
  It "Ctrl+V (one control character) is rejected and asked again" {
    Set-Script -Typed @([string][char]0x16, '')
    Read-HfToken 6>$null | Should Be ''
    $global:TypedQueue.Count | Should Be 0
  }
  It "a short token is asked again; a good one that Hugging Face accepts is returned" {
    Set-Script -Typed @('hf_abc', $good) -Statuses @(302)
    Read-HfToken 6>$null | Should Be $good
  }
  It "401 asks for another token" {
    Set-Script -Typed @($good, '') -Statuses @(401)
    Read-HfToken 6>$null | Should Be ''
    $global:TypedQueue.Count | Should Be 0
  }
  It "403 -> 'ya acepté' checks the same token again" {
    Set-Script -Typed @($good) -Choices @(1) -Statuses @(403, 200)
    Read-HfToken 6>$null | Should Be $good
    $global:StatusQueue.Count | Should Be 0
  }
  It "403 -> 'otro token' asks again" {
    Set-Script -Typed @($good, '') -Choices @(2) -Statuses @(403)
    Read-HfToken 6>$null | Should Be ''
  }
  It "403 -> 'seguir sin' returns empty" {
    Set-Script -Typed @($good) -Choices @(3) -Statuses @(403)
    Read-HfToken 6>$null | Should Be ''
  }
  It "no answer from Hugging Face keeps the token and leaves a warning" {
    $global:Warnings.Clear()
    Set-Script -Typed @($good) -Statuses @(0)
    Read-HfToken 6>$null | Should Be $good
    $global:Warnings.Count | Should Be 1
  }

  foreach ($n in 'Read-Host', 'Read-Choice', 'Get-HfTokenStatusCode', 'Write-Warn') { Remove-Item "function:global:$n" -ErrorAction SilentlyContinue }
}
