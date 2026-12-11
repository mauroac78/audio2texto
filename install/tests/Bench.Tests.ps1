Import-Module "$PSScriptRoot\..\lib\Bench.psm1" -Force

$repo = Resolve-Path "$PSScriptRoot\..\.."
$common = @{ ComposeFile = 'D:\Mis Apps\Martín\app\docker\docker-compose.yml'; EnvFile = 'D:\Mis Apps\Martín\app\docker\.env'; BenchDir = 'D:\Mis Apps\Martín\benchmarks'; ReportName = 'gpu-2026-12-11' }

Describe "New-BenchmarkManifest" {
  It "CPU uses only the 73 s sample, with its reference text" {
    $json = New-BenchmarkManifest -Mode Cpu
    $json.TrimStart().StartsWith('[') | Should Be $true
    $m = ConvertFrom-Json $json
    $m.Count | Should Be 1
    $m[0].name | Should Be "sample_es_73s"
    $m[0].audio | Should Be "/bench/samples/sample_es.wav"
    $m[0].ref_txt | Should Be "/bench/samples/sample_es.ref.txt"
    $m[0].language | Should Be "es"
  }
  It "GPU adds the 10 min sample without reference text" {
    $m = ConvertFrom-Json (New-BenchmarkManifest -Mode Gpu)
    $m.Count | Should Be 2
    $m[1].name | Should Be "sample_es_10min"
    $m[1].audio | Should Be "/bench/samples/sample_es_10min.wav"
    ($m[1].PSObject.Properties.Name -contains 'ref_txt') | Should Be $false
  }
}

Describe "Get-BenchmarkCommand" {
  It "GPU runs cuda/float16 on the GPU models and builds the 10 min sample first" {
    $a = Get-BenchmarkCommand -Mode Gpu -HasDiarization $false @common
    $s = $a -join ' '
    $s | Should Match '--device cuda'
    $s | Should Match '--compute-type float16'
    $s | Should Match 'large-v3'
    $s | Should Match 'stream_loop'
    $s | Should Not Match '--diarize'
    ($a -contains 'worker-gpu') | Should Be $true
    ($a -contains 'D:\Mis Apps\Martín\benchmarks:/bench') | Should Be $true
    ($a -contains '--no-deps') | Should Be $true
  }
  It "CPU runs int8 on the CPU models without the long sample" {
    $a = Get-BenchmarkCommand -Mode Cpu -HasDiarization $true @common
    $s = $a -join ' '
    $s | Should Match 'int8'
    $s | Should Match 'tiny'
    $s | Should Not Match 'stream_loop'
    $s | Should Match '--diarize'
    $s | Should Match '--report-name gpu-2026-12-11'
    ($a -contains 'worker-cpu') | Should Be $true
  }
}

Describe "ConvertFrom-BenchmarkCsv" {
  It "reads the columns of the existing CPU report" {
    $rows = @(ConvertFrom-BenchmarkCsv -Path (Join-Path $repo 'docs\benchmarks\2026-12-03-cpu-benchmark.csv'))
    $rows[0].Model | Should Be "tiny"
    $rows[0].Sample | Should Be "sample_es_short"
    $rows[0].Rtf | Should Be 0.1016
    $rows[0].Seconds | Should Be 1.225
    $rows[0].VramMiB | Should BeNullOrEmpty
  }
}

Describe "Format-BenchmarkSummary" {
  It "prints a row per run and the reference of the original CPU PC" {
    $rows = @(@{ Sample = 'sample_es_73s'; Model = 'small'; Seconds = 4.5; Rtf = 0.0614; VramMiB = 2100.5 })
    $text = (Format-BenchmarkSummary -Rows $rows -Mode Gpu) -join "`n"
    $text | Should Match 'small'
    $text | Should Match '0,06×'
    $text | Should Match '2101'
    $text | Should Match '0,30×'
    $text | Should Match '0,80×'
  }
}

Describe "Benchmark text asset" {
  It "has the 179 words of sample_long_es" {
    $t = [IO.File]::ReadAllText((Join-Path $repo 'install\assets\benchmark-es.txt'), [Text.Encoding]::UTF8)
    ($t -split '\s+' | Where-Object { $_ }).Count | Should Be 179
  }
}

$hasVoice = $false
try {
  Add-Type -AssemblyName System.Speech
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $hasVoice = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled }).Count -gt 0
  $synth.Dispose()
} catch { }

Describe "New-SpeechSample" {
  It "writes a 16 kHz mono WAV longer than 30 s and prefers a Spanish voice" -Skip:(-not $hasVoice) {
    $wav = Join-Path $TestDrive 'Mis muestras\sample_es.wav'
    $voice = New-SpeechSample -TextPath (Join-Path $repo 'install\assets\benchmark-es.txt') -OutWav $wav
    $voice | Should Not BeNullOrEmpty
    $bytes = (Get-Item -LiteralPath $wav).Length
    (($bytes - 44) / (16000 * 2)) | Should BeGreaterThan 30
  }
}
