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
    (Get-StagePlan -Mode Cpu)[5].Name | Should Be "Construcción de imágenes"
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

Describe "ConvertFrom-BuildKitLine" {
  It "parses step counters" {
    $r = ConvertFrom-BuildKitLine "#12 [worker 5/9] RUN pip install"
    $r.Step | Should Be 5
    $r.Total | Should Be 9
  }
  It "ignores other lines" {
    ConvertFrom-BuildKitLine "#12 0.512 Collecting torch" | Should BeNullOrEmpty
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
