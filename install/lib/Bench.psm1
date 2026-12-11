# Prueba de rendimiento: muestras con voz sintética, manifiesto, comando y resumen.
# Windows PowerShell 5.1.

Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'Mode.psm1')
Import-Module (Join-Path $PSScriptRoot 'Runner.psm1')

$script:Es = [Globalization.CultureInfo]::GetCultureInfo('es-AR')
$script:Inv = [Globalization.CultureInfo]::InvariantCulture

function New-SpeechSample {
  # Graba el texto con la voz del sistema en un WAV de 16 kHz mono. Devuelve la voz usada.
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$TextPath,
    [Parameter(Mandatory)][string]$OutWav
  )
  Add-Type -AssemblyName System.Speech
  $text = [IO.File]::ReadAllText($TextPath, [Text.Encoding]::UTF8)
  $dir = Split-Path -Parent $OutWav
  if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try {
    $voices = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled })
    if ($voices.Count -eq 0) { throw 'No hay voces de síntesis instaladas en Windows.' }
    $es = $voices | Where-Object { $_.VoiceInfo.Culture.Name -like 'es-*' } | Select-Object -First 1
    $voice = if ($es) { $es } else { $voices[0] }
    $synth.SelectVoice($voice.VoiceInfo.Name)
    $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
    $synth.SetOutputToWaveFile($OutWav, $fmt)
    $synth.Speak($text)
    $synth.SetOutputToNull()
    return $voice.VoiceInfo.Name
  }
  finally { $synth.Dispose() }
}

function New-BenchmarkManifest {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][ValidateSet('Gpu', 'Cpu')][string]$Mode,
    [string]$ContainerDir = '/bench'
  )
  $p = Get-ModeProfile -Mode $Mode
  $items = @([ordered]@{
      name     = 'sample_es_73s'
      audio    = "$ContainerDir/samples/sample_es.wav"
      ref_txt  = "$ContainerDir/samples/sample_es.ref.txt"
      language = 'es'
    })
  if ($p.LongSample) {
    $items += [ordered]@{
      name     = 'sample_es_10min'
      audio    = "$ContainerDir/samples/sample_es_10min.wav"
      language = 'es'
    }
  }
  return (ConvertTo-Json -InputObject $items -Depth 3)
}

function Get-ComposeBaseArgs {
  param([string]$ComposeFile, [string]$EnvFile, [string]$ComposeProfile)
  return @('compose', '-f', $ComposeFile, '--env-file', $EnvFile, '--profile', $ComposeProfile)
}

function Get-BenchmarkCommand {
  # Argumentos para docker.exe: docker compose ... run --rm --no-deps -v <bench>:/bench <worker> ...
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][ValidateSet('Gpu', 'Cpu')][string]$Mode,
    [Parameter(Mandatory)][bool]$HasDiarization,
    [Parameter(Mandatory)][string]$ComposeFile,
    [Parameter(Mandatory)][string]$EnvFile,
    [Parameter(Mandatory)][string]$BenchDir,
    [Parameter(Mandatory)][string]$ReportName
  )
  $p = Get-ModeProfile -Mode $Mode
  $bench = @('python', 'scripts/benchmark.py', '--manifest', '/bench/manifest.json', '--out-dir', '/bench', '--report-name', $ReportName) +
    $p.BenchmarkArgs + @('--models') + $p.BenchmarkModels
  if ($HasDiarization) { $bench += '--diarize' }

  $args = (Get-ComposeBaseArgs $ComposeFile $EnvFile $p.ComposeProfile) +
    @('run', '--rm', '--no-deps', '-v', "$($BenchDir):/bench", $p.WorkerService)
  if ($p.LongSample) {
    # 73 s x 8 ≈ 10 min. Se arma dentro del contenedor, que ya tiene FFmpeg.
    $loop = 'ffmpeg -y -loglevel error -stream_loop 7 -i /bench/samples/sample_es.wav -c copy /bench/samples/sample_es_10min.wav'
    $args += @('sh', '-c', "$loop && exec $($bench -join ' ')")
  }
  else {
    $args += $bench
  }
  return $args
}

function ConvertTo-NullableDouble([string]$v) {
  if ([string]::IsNullOrWhiteSpace($v)) { return $null }
  return [double]::Parse($v, $script:Inv)
}

function ConvertFrom-BenchmarkCsv {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$Path)
  $rows = Import-Csv -LiteralPath $Path -Encoding UTF8
  foreach ($r in $rows) {
    @{
      Sample  = $r.sample
      Model   = $r.model
      Seconds = ConvertTo-NullableDouble $r.total_inference_seconds
      Rtf     = ConvertTo-NullableDouble $r.rtf
      VramMiB = ConvertTo-NullableDouble $r.peak_vram_mb
    }
  }
}

function Format-BenchmarkSummary {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Rows,
    [Parameter(Mandatory)][ValidateSet('Gpu', 'Cpu')][string]$Mode
  )
  $title = if ($Mode -eq 'Gpu') { 'Resultado de la prueba de rendimiento (GPU)' } else { 'Resultado de la prueba de rendimiento (CPU)' }
  $out = @($title, '')
  $out += '{0,-16} {1,-16} {2,10} {3,8} {4,10}' -f 'Modelo', 'Muestra', 'Tiempo', 'RTF', 'VRAM (MB)'
  $out += ('-' * 64)
  foreach ($r in $Rows) {
    $secs = if ($null -ne $r.Seconds) { $r.Seconds.ToString('0.0', $script:Es) + ' s' } else { '-' }
    $rtf = if ($null -ne $r.Rtf) { $r.Rtf.ToString('0.00', $script:Es) + '×' } else { '-' }
    $vram = if ($null -ne $r.VramMiB) { [string][math]::Round([double]$r.VramMiB, [MidpointRounding]::AwayFromZero) } else { '-' }
    $out += '{0,-16} {1,-16} {2,10} {3,8} {4,10}' -f $r.Model, $r.Sample, $secs, $rtf, $vram
  }
  $out += ''
  $out += 'RTF = tiempo de proceso / duración del audio. Menos es mejor: 0,10× procesa 10 minutos de audio en 1 minuto.'
  $out += 'Referencia, PC original solo con CPU (audio de 73 s): small 0,30× · large-v3-turbo 0,80×'
  return $out
}

Export-ModuleMember -Function New-SpeechSample, New-BenchmarkManifest, Get-ComposeBaseArgs, Get-BenchmarkCommand, ConvertFrom-BenchmarkCsv, Format-BenchmarkSummary
