### Task 1: Avance y tiempo restante — `Progress.psm1`

**Files:**
- Create: `install/lib/Progress.psm1`
- Test: `install/tests/Progress.Tests.ps1`

**Interfaces:**
- Produces:
  - `Get-StagePlan -Mode <'Gpu'|'Cpu'>` → array de `[pscustomobject]@{ Number; Name; Weight; ReferenceSeconds }`, 9 etapas.
    - Pesos GPU `1,4,10,4,2,35,35,3,6`; CPU `1,5,13,2,2,35,30,3,9`.
    - Referencias en segundos: GPU `30,180,600,120,30,1500,900,90,600`; CPU `30,180,600,60,30,1200,400,90,600`.
    - Nombres: `Detección y verificaciones`, `WSL2`, `Docker Desktop`, `Arranque de Docker`, `Código`, `Construcción de imágenes`, `Modelos`, `Levantar la app`, `Prueba de rendimiento`.
  - `Get-OverallPercent -Plan $plan -CurrentStage <int> -StageFraction <double 0..1>` → `[double]` 0–100.
  - `Get-EtaSeconds -Plan $plan -CurrentStage <int> -StageFraction <double> -StageElapsedSeconds <double> [-BytesPerSecond <double>] [-BytesRemaining <long>]` → `[int]`.
    - Sin bytes: el resto de la etapa actual sale del ritmo real (`elapsed/fraction*(1-fraction)`) cuando `fraction ≥ 0.05`; si no, de su referencia.
    - Con bytes: `BytesRemaining/BytesPerSecond`.
    - A eso se suman las referencias de las etapas siguientes.
  - `Format-Eta -Seconds <int>` → `"≈ 1 h 05 min"`, `"≈ 12 min"`, `"< 1 min"`.
  - `ConvertFrom-BuildKitLine -Line <string>` → `$null` o `@{ Step=<int>; Total=<int> }`, para líneas como `#12 [worker 5/9] RUN pip install`.
  - `Get-RollingRate` (clase o función con estado) → promedio de bytes/s de los últimos 30 s.

- [ ] **Step 1: Escribir los tests que fallan**

```powershell
Import-Module "$PSScriptRoot\..\lib\Progress.psm1" -Force
Describe "Get-StagePlan" {
  It "has 9 stages whose weights add up to 100 in both modes" {
    ((Get-StagePlan -Mode Gpu).Weight | Measure-Object -Sum).Sum | Should Be 100
    ((Get-StagePlan -Mode Cpu).Weight | Measure-Object -Sum).Sum | Should Be 100
  }
}
Describe "Get-OverallPercent" {
  It "counts finished stages plus the current fraction" {
    $p = Get-StagePlan -Mode Gpu
    Get-OverallPercent -Plan $p -CurrentStage 6 -StageFraction 0.5 | Should Be 38.5   # 21 + 35*0.5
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
  It "formats" { Format-Eta 3900 | Should Be "≈ 1 h 05 min"; Format-Eta 720 | Should Be "≈ 12 min"; Format-Eta 30 | Should Be "< 1 min" }
}
Describe "ConvertFrom-BuildKitLine" {
  It "parses step counters" { (ConvertFrom-BuildKitLine "#12 [worker 5/9] RUN pip install").Step | Should Be 5 }
  It "ignores other lines" { ConvertFrom-BuildKitLine "#12 0.512 Collecting torch" | Should BeNullOrEmpty }
}
```

- [ ] **Step 2: Correrlos y ver que fallan**

Run: `Invoke-Pester install\tests\Progress.Tests.ps1`
Expected: FAIL, porque no se encuentra el módulo.

- [ ] **Step 3: Implementar `Progress.psm1`** con las firmas de Interfaces. La regex de BuildKit es `^#\d+ \[[^\]]*?(\d+)/(\d+)\]`.

- [ ] **Step 4: Correr los tests**

Run: `Invoke-Pester install\tests\Progress.Tests.ps1`
Expected: todo PASS.

- [ ] **Step 5: Commit** `feat(installer): progress and ETA calculation`

---

