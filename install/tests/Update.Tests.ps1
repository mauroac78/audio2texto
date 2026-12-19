Import-Module "$PSScriptRoot\..\lib\Update.psm1" -Force

function New-Release($Tag, $Body = '', [switch]$Draft, [switch]$Pre) {
  [pscustomobject]@{ tag_name = $Tag; draft = [bool]$Draft; prerelease = [bool]$Pre; body = $Body }
}

Describe "Versions" {
  It "reads tags with or without v and fills the patch number" {
    (ConvertTo-AppVersion 'v0.2.0') | Should Be ([version]'0.2.0')
    (ConvertTo-AppVersion '1.4') | Should Be ([version]'1.4.0')
  }
  It "rejects anything that is not a version" {
    ConvertTo-AppVersion 'master' | Should BeNullOrEmpty
    ConvertTo-AppVersion 'v0.2.0-rc1' | Should BeNullOrEmpty
    ConvertTo-AppVersion '' | Should BeNullOrEmpty
  }
  It "compares numerically, so 0.10.0 is newer than 0.9.0" {
    (ConvertTo-AppVersion '0.10.0') -gt (ConvertTo-AppVersion '0.9.0') | Should Be $true
  }
  It "formats with three numbers" {
    Format-AppVersion ([version]'0.3') | Should Be '0.3.0'
  }
  It "takes the project's version from pyproject, not a dependency's" {
    $text = "[build-system]`nrequires = [`"setuptools>=69.0`"]`n`n[project]`nname = `"x`"`nversion = `"0.2.0`"`ndependencies = []`n[project.optional-dependencies]`nversion = `"9.9.9`""
    Get-PyprojectVersion $text | Should Be ([version]'0.2.0')
    Get-PyprojectVersion "[tool.x]`nversion = `"1.0.0`"" | Should BeNullOrEmpty
  }
  It "prefers the version from health and falls back to openapi" {
    $openapi = [pscustomobject]@{ info = [pscustomobject]@{ version = '0.2.0' } }
    Get-ApiReportedVersion -Health ([pscustomobject]@{ status = 'ok'; version = '0.3.0' }) -OpenApi $openapi | Should Be ([version]'0.3.0')
    Get-ApiReportedVersion -Health ([pscustomobject]@{ status = 'ok' }) -OpenApi $openapi | Should Be ([version]'0.2.0')
    Get-ApiReportedVersion -Health $null -OpenApi $null | Should BeNullOrEmpty
  }
}

Describe "Releases" {
  $releases = @(
    (New-Release 'v0.2.0' "### Nuevo`n- **Corregir.** algo"),
    (New-Release 'v0.4.0-beta' 'x'),
    (New-Release 'v0.5.0' 'x' -Draft),
    (New-Release 'v0.4.0' "### Arreglos`n- Otro [enlace](https://x)`n`n---`nPie"),
    (New-Release 'v0.3.0' "### Nuevo`n- Actualizador"),
    (New-Release 'v0.6.0' 'x' -Pre)
  )
  $published = Get-PublishedReleases $releases

  It "offers only published versions, newest first" {
    @($published | ForEach-Object { $_.Tag }) -join ',' | Should Be 'v0.4.0,v0.3.0,v0.2.0'
  }
  It "picks the newest, or the one asked for" {
    (Select-TargetRelease $published).Tag | Should Be 'v0.4.0'
    (Select-TargetRelease $published -Wanted '0.3.0').Tag | Should Be 'v0.3.0'
    Select-TargetRelease $published -Wanted 'v0.9.0' | Should BeNullOrEmpty
    Select-TargetRelease @() | Should BeNullOrEmpty
  }
  It "decides between update, reinstall and older" {
    Get-UpdateDecision -Installed ([version]'0.2.0') -Target ([version]'0.4.0') | Should Be 'Update'
    Get-UpdateDecision -Installed ([version]'0.4.0') -Target ([version]'0.4.0') | Should Be 'Same'
    Get-UpdateDecision -Installed ([version]'0.4.0') -Target ([version]'0.3.0') | Should Be 'Older'
    Get-UpdateDecision -Installed $null -Target ([version]'0.4.0') | Should Be 'Unknown'
  }
  It "shows the notes of every version after the installed one, oldest first" {
    $notes = (Get-NotesBetween -Published $published -From ([version]'0.2.0') -To ([version]'0.4.0')) -join "`n"
    $notes | Should Match '(?s)Versión 0\.3\.0.*Actualizador.*Versión 0\.4\.0.*Otro enlace'
    $notes | Should Not Match 'Corregir'
    $notes | Should Not Match 'Pie'
    $notes | Should Not Match '\*\*|\]\('
  }
  It "does not label a single version" {
    $notes = (Get-NotesBetween -Published $published -From ([version]'0.3.0') -To ([version]'0.4.0')) -join "`n"
    $notes | Should Not Match 'Versión 0'
    $notes | Should Match '^Arreglos'
  }
  It "builds the zip address of a tag" {
    Get-ReleaseZipUrl -Repo 'mauroac78/audio2texto' -Tag 'v0.3.0' | Should Be 'https://codeload.github.com/mauroac78/audio2texto/zip/refs/tags/v0.3.0'
  }
}

Describe "Backups" {
  It "names a backup by date, time and version" {
    Get-BackupName -Date ([datetime]'2026-12-20 09:05') -Version ([version]'0.2.0') | Should Be '2026-12-20_0905_0.2.0'
    Get-BackupName -Date ([datetime]'2026-12-20 09:05') -Version $null | Should Be '2026-12-20_0905_desconocida'
  }
  It "keeps the three newest and ignores folders it did not make" {
    $names = '2026-12-20_0905_0.2.0', '2027-01-03_1100_0.4.0', 'mis-cosas', '2026-12-28_1800_0.3.0', '2026-11-01_0800_0.1.0'
    (Get-BackupsToPrune -Names $names -Keep 3) -join ',' | Should Be '2026-11-01_0800_0.1.0'
    @(Get-BackupsToPrune -Names $names[0..1] -Keep 3).Count | Should Be 0
  }
  It "detects a change in the model list, ignoring line endings" {
    Test-RegistryChanged -Old "a: 1`r`nb: 2`r`n" -New "a: 1`nb: 2" | Should Be $false
    Test-RegistryChanged -Old "a: 1" -New "a: 2" | Should Be $true
  }
}

Describe "Before updating" {
  It "counts only the transcriptions a restart would cut" {
    $jobs = @(
      [pscustomobject]@{ status = 'running' },
      [pscustomobject]@{ status = 'queued' },
      [pscustomobject]@{ status = 'cancelling' },
      [pscustomobject]@{ status = 'completed' }
    )
    @(Get-RunningJobs $jobs).Count | Should Be 2
    @(Get-RunningJobs @()).Count | Should Be 0
  }
  It "has no objection when all is well" {
    @(Get-UpdateBlockers -RunningJobs 0 -FreeBytes 50GB -NeededBytes 10GB).Count | Should Be 0
  }
  It "explains each reason to wait" {
    $p = Get-UpdateBlockers -RunningJobs 2 -FreeBytes 2GB -NeededBytes 10GB -Internet $false -DockerReady $false
    @($p).Count | Should Be 4
    ($p -join "`n") | Should Match '2 transcripciones en proceso'
    ($p -join "`n") | Should Match 'Falta espacio'
    (Get-UpdateBlockers -RunningJobs 1) -join '' | Should Match 'Hay 1 transcripción en proceso'
  }
  It "skips the space check when free space is unknown" {
    @(Get-UpdateBlockers -FreeBytes -1 -NeededBytes 10GB).Count | Should Be 0
  }
  It "warns what going back loses" {
    Get-RollbackWarning -NewJobs 0 -EditedJobs 0 | Should Be ''
    Get-RollbackWarning -NewJobs 1 -EditedJobs 2 | Should Match '1 transcripción nueva y 2 transcripciones corregidas'
  }
}

Describe "Update stages and going back" {
  It "has six stages whose weights add up to 100" {
    foreach ($mode in 'Gpu', 'Cpu') {
      $plan = Get-UpdatePlan -Mode $mode
      $plan.Count | Should Be 6
      ($plan | Measure-Object -Property Weight -Sum).Sum | Should Be 100
    }
  }
  It "builds the images before downloading models, so the new image knows the new models" {
    $names = @((Get-UpdatePlan -Mode Gpu) | ForEach-Object { $_.Name })
    [array]::IndexOf($names, 'Construcción de imágenes') | Should BeLessThan ([array]::IndexOf($names, 'Modelos'))
  }
  $backups = @(
    [pscustomobject]@{ Name = '2026-12-20_0905_0.2.0'; Version = '0.2.0'; UpdatedTo = '0.3.0' },
    [pscustomobject]@{ Name = '2026-12-28_1800_0.3.0'; Version = '0.3.0'; UpdatedTo = $null },
    [pscustomobject]@{ Name = '2026-11-01_0800_0.1.0'; Version = '0.1.0'; UpdatedTo = '0.2.0' }
  )
  It "goes back to the newest finished update, if the saved code matches it" {
    (Select-RollbackBackup -Backups $backups -PreviousCodeVersion ([version]'0.2.0')).Name | Should Be '2026-12-20_0905_0.2.0'
  }
  It "refuses when the saved code is from another version, or missing" {
    Select-RollbackBackup -Backups $backups -PreviousCodeVersion ([version]'0.1.0') | Should BeNullOrEmpty
    Select-RollbackBackup -Backups $backups -PreviousCodeVersion $null | Should BeNullOrEmpty
    Select-RollbackBackup -Backups @() -PreviousCodeVersion ([version]'0.2.0') | Should BeNullOrEmpty
  }
  It "counts transcriptions created or corrected after the backup" {
    $since = [datetime]::Parse('2026-12-20T12:00:00Z', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)
    $jobs = @(
      [pscustomobject]@{ created_at = '2026-12-21T10:00:00Z'; updated_at = '2026-12-21T10:00:00Z'; edited_segments = 0 },
      [pscustomobject]@{ created_at = '2026-12-01T10:00:00Z'; updated_at = '2026-12-22T10:00:00Z'; edited_segments = 3 },
      [pscustomobject]@{ created_at = '2026-12-01T10:00:00Z'; updated_at = '2026-12-22T10:00:00Z'; edited_segments = 0 },
      [pscustomobject]@{ created_at = '2026-12-01T10:00:00Z'; updated_at = '2026-12-02T10:00:00Z'; edited_segments = 5 }
    )
    $r = Get-JobsChangedSince -Jobs $jobs -Since $since
    $r.New | Should Be 1
    $r.Edited | Should Be 1
  }
}

Describe "Actualizar-Audio2text.bat" {
  # El .bat real con un install.ps1 de prueba, que mueve app\ como la actualización de verdad.
  function Invoke-Updater($Name, $StartIn, $NextBat = '') {
    $root = Join-Path $TestDrive $Name
    $install = Join-Path $root 'app\install'
    foreach ($d in $install, "$install\lib", "$install\assets", "$root\local") { New-Item -ItemType Directory -Force -Path $d | Out-Null }
    Copy-Item -LiteralPath "$PSScriptRoot\..\Actualizar-Audio2text.bat" -Destination $install
    $next = Join-Path $root 'nuevo.bat'
    if ($NextBat) { [IO.File]::WriteAllText($next, $NextBat) } else { Copy-Item -LiteralPath "$PSScriptRoot\..\Actualizar-Audio2text.bat" -Destination $next }
    Set-Content -LiteralPath "$install\install.ps1" -Encoding UTF8 -Value @"
param([switch]`$Update)
try { Move-Item -LiteralPath '$root\app' -Destination '$root\app-anterior' -ErrorAction Stop } catch { Write-Output 'EN USO'; exit 1 }
New-Item -ItemType Directory -Path '$install' | Out-Null
Copy-Item -LiteralPath '$next' -Destination '$install\Actualizar-Audio2text.bat'
Write-Output 'MOVIDA'
exit 7
"@
    $psi = New-Object Diagnostics.ProcessStartInfo 'cmd.exe', "/c `"`"$install\Actualizar-Audio2text.bat`" -Update`""
    $psi.WorkingDirectory = Join-Path $root $StartIn
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.EnvironmentVariables['LOCALAPPDATA'] = "$root\local"
    $p = [Diagnostics.Process]::Start($psi)
    $out = $p.StandardOutput.ReadToEnd()
    $p.WaitForExit()
    return [pscustomobject]@{ Out = $out.Trim(); Code = $p.ExitCode }
  }
  It "can replace app\ when opened from inside it, as the Start menu does" {
    $r = Invoke-Updater 'menu' 'app\install'
    $r.Out | Should Be 'MOVIDA'
    $r.Code | Should Be 7
  }
  It "does not go on reading the .bat of the new version" {
    $new = "echo OTRO`r`n" * 600
    $r = Invoke-Updater 'nueva' 'app\install' $new
    $r.Out | Should Be 'MOVIDA'
    $r.Code | Should Be 7
  }
}
