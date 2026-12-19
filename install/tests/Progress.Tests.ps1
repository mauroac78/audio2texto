Import-Module "$PSScriptRoot\..\lib\Progress.psm1" -Force

Describe "Get-StagePlan" {
  It "has 9 stages whose weights add up to 100 in both modes" {
    (Get-StagePlan -Mode Gpu).Count | Should Be 9
    ((Get-StagePlan -Mode Gpu).Weight | Measure-Object -Sum).Sum | Should Be 100
    ((Get-StagePlan -Mode Cpu).Weight | Measure-Object -Sum).Sum | Should Be 100
  }
  It "uses the spec weights per mode" {
    ((Get-StagePlan -Mode Gpu).Weight -join ",") | Should Be "1,4,10,4,2,35,35,3,6"
    ((Get-StagePlan -Mode Cpu).Weight -join ",") | Should Be "1,5,13,2,2,35,30,3,9"
  }
  It "names the stages in Spanish" {
    (Get-StagePlan -Mode Cpu)[5].Name | Should Be "Construcción de la app"
  }
}

Describe "Get-OverallPercent" {
  It "counts finished stages plus the current fraction" {
    $p = Get-StagePlan -Mode Gpu
    Get-OverallPercent -Plan $p -CurrentStage 6 -StageFraction 0.5 | Should Be 38.5   # 21 + 35*0.5
  }
  It "is 100 at the end of the last stage" {
    $p = Get-StagePlan -Mode Cpu
    Get-OverallPercent -Plan $p -CurrentStage 9 -StageFraction 1 | Should Be 100
  }
}

Describe "Get-EtaSeconds" {
  $p = Get-StagePlan -Mode Gpu
  It "uses byte rate when available" {
    Get-EtaSeconds -Plan $p -CurrentStage 9 -StageFraction 0.2 -StageElapsedSeconds 10 -BytesPerSecond 1MB -BytesRemaining 60MB | Should Be 60
  }
  It "uses actual pace once 5% of the stage is done, plus references of later stages" {
    Get-EtaSeconds -Plan $p -CurrentStage 8 -StageFraction 0.5 -StageElapsedSeconds 40 | Should Be (40 + 600)
  }
  It "falls back to the stage reference below 5%" {
    Get-EtaSeconds -Plan $p -CurrentStage 9 -StageFraction 0.01 -StageElapsedSeconds 1 | Should Be 600
  }
}

Describe "Format-Eta" {
  It "formats hours, minutes and under a minute" {
    Format-Eta 3900 | Should Be "≈ 1 h 05 min"
    Format-Eta 720 | Should Be "≈ 12 min"
    Format-Eta 30 | Should Be "< 1 min"
  }
}

Describe "ConvertFrom-BuildLine" {
  It "says in plain words what Docker is doing" {
    (ConvertFrom-BuildLine '#28 [worker-gpu 7/8] RUN python3.11 -m pip install --no-cache-dir --upgrade pip').Text | Should Be 'Instalando las librerías de la GPU'
    (ConvertFrom-BuildLine '#28 [worker-cpu 7/8] RUN pip install torch').Text | Should Be 'Instalando las librerías para transcribir'
    (ConvertFrom-BuildLine '#32 [api api  8/10] RUN pip install --no-cache-dir').Text | Should Be 'Instalando las librerías de la app'
    (ConvertFrom-BuildLine '#29 [api web-builder 4/6] RUN npm ci').Text | Should Be 'Descargando las librerías de la página'
    (ConvertFrom-BuildLine '#31 [api web-builder 6/6] RUN npm run build').Text | Should Be 'Armando la página'
    (ConvertFrom-BuildLine '#35 [api] exporting to image').Text | Should Be 'Guardando la versión nueva'
  }
  It "gives the step and marks the two long ones" {
    $r = ConvertFrom-BuildLine '#28 [worker-gpu 6/8] RUN pip install torch'
    $r.Key | Should Be 'worker-gpu'
    $r.Ratio | Should Be 0.75
    $r.Part | Should Be 'Libraries'
    (ConvertFrom-BuildLine '#38 [worker-gpu] exporting to image').Part | Should Be 'Export'
    (ConvertFrom-BuildLine '#35 [api] exporting to image').Part | Should Be ''
  }
  It "knows when a step ends and ignores the rest" {
    (ConvertFrom-BuildLine '#28 DONE 373.8s').Kind | Should Be 'end'
    (ConvertFrom-BuildLine '#16 CACHED').Id | Should Be '16'
    ConvertFrom-BuildLine '#12 0.512 Collecting torch' | Should BeNullOrEmpty
    ConvertFrom-BuildLine '' | Should BeNullOrEmpty
  }
}

Describe "Get-BuildProgress" {
  It "moves on with the clock during the long step, without getting ahead of itself" {
    $a = Get-BuildProgress -Steps 0.9 -LibrariesSeconds 60
    $b = Get-BuildProgress -Steps 0.9 -LibrariesSeconds 400
    $c = Get-BuildProgress -Steps 0.9 -LibrariesSeconds 4000
    $b.Fraction | Should BeGreaterThan $a.Fraction
    $c.Fraction | Should BeGreaterThan $b.Fraction
    $c.Fraction | Should BeLessThan 0.7
    $a.RemainingSeconds | Should Be 590
    $c.RemainingSeconds | Should Be 230
  }
  It "is complete when both long steps are done (also when they were cached)" {
    $r = Get-BuildProgress -Steps 1 -LibrariesDone $true -ExportDone $true
    $r.Fraction | Should Be 1
    $r.RemainingSeconds | Should Be 0
  }
}

Describe "Screen" {
  function Get-Plain($Lines) { return , @($Lines | ForEach-Object { $_ -replace "$([char]27)\[[0-9;]*m", '' }) }
  $frame = @{
    Title = 'Actualizando de 0.6.0 a 0.7.1'; Status = 'Instalando las librerías de la GPU'; Percent = 41.7; EtaSeconds = 620
    Warnings = @('No se pudo descargar Hy-MT3: por ahora se traduce con Argos.'); Hint = 'No cierres esta ventana.'; LogPath = 'C:\logs\install.log'
    Steps = @(
      [pscustomobject]@{ Name = 'Respaldo'; State = 'done'; Seconds = 65 },
      [pscustomobject]@{ Name = 'Construcción de la app'; State = 'active'; Seconds = 0 },
      [pscustomobject]@{ Name = 'Modelos'; State = 'pending'; Seconds = 0 })
  }
  It "shows the steps, the current work, the percentage and the time left" {
    $text = (Get-Plain (Format-ScreenFrame -Frame $frame -Width 110 -Height 40 -ElapsedSeconds 125)) -join "`n"
    $text | Should Match '√ Respaldo\s+1 min 05 s'
    $text | Should Match '● Construcción de la app\s+Instalando las librerías de la GPU'
    $text | Should Match '(?m)^    Modelos$'
    $text | Should Match '41 %'
    $text | Should Match 'Quedan unos 11 minutos · van 2 min 05 s'
    $text | Should Match '! No se pudo descargar Hy-MT3'
    $text | Should Match 'install\.log'
  }
  It "never wraps nor scrolls, whatever the window size" {
    foreach ($w in 12, 20, 40, 60, 80, 200) {
      foreach ($h in 1, 4, 8, 14, 20, 50) {
        $lines = Get-Plain (Format-ScreenFrame -Frame $frame -Width $w -Height $h -ElapsedSeconds 5)
        $lines.Count | Should Not BeGreaterThan $h
        @($lines | Where-Object { $_.Length -ge $w }).Count | Should Be 0
      }
    }
  }
  It "keeps the percentage in a very low window" {
    (Get-Plain (Format-ScreenFrame -Frame $frame -Width 60 -Height 5)) -join "`n" | Should Match '41 %'
  }
  It "wraps by words and keeps the indent of a bullet" {
    $lines = Split-Text '  - uno dos tres cuatro cinco seis siete' 24
    $lines[0] | Should Be '  - uno dos tres cuatro'
    $lines[1] | Should Be '    cinco seis siete'
  }
}

Describe "Get-RollingRate" {
  It "averages bytes per second over the last 30 seconds only" {
    $samples = @(
      @{ T = 0;  Bytes = 0 },
      @{ T = 10; Bytes = 500MB },   # old burst, outside the window
      @{ T = 40; Bytes = 510MB },
      @{ T = 70; Bytes = 540MB }
    )
    Get-RollingRate -Samples $samples -WindowSeconds 30 | Should Be 1MB
  }
  It "returns 0 with fewer than two samples" {
    Get-RollingRate -Samples @(@{ T = 0; Bytes = 0 }) -WindowSeconds 30 | Should Be 0
  }
}
