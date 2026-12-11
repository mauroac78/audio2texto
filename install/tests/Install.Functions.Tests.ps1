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
