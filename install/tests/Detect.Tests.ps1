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
}
