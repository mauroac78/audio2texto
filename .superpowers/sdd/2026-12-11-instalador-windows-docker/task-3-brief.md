### Task 3: Estado y reanudación — `State.psm1`

**Files:**
- Create: `install/lib/State.psm1`
- Test: `install/tests/State.Tests.ps1`

**Interfaces:**
- Produces:
  - `Read-InstallState -Path <string>` → `[pscustomobject]` o `$null`.
  - `Save-InstallState -Path <string> -State <pscustomobject>`: escritura atómica, a un `.tmp` y después `Move-Item -Force`, en UTF-8 sin BOM.
  - `New-InstallState -InstallDir -Mode -ModeReason` → objeto con `Version=1; InstallDir; Mode; ModeReason; CompletedStages=@(); UpdatedAt`.
  - `Complete-Stage -State $s -Number <int>` y `Test-StageDone -State $s -Number <int>` → `[bool]`.

- [ ] **Step 1: Escribir los tests que fallan.**
  - Roundtrip en `$TestDrive` con una ruta con espacios y acento.
  - `Complete-Stage` dos veces no duplica.
  - Un archivo corrupto devuelve `$null`: no lanza error.
  - El estado parcial (etapas 1–5) indica que la siguiente es la 6, con `Get-NextStage -State $s` → `6`, que también se agrega a Interfaces.
- [ ] **Step 2: Ver que fallan.** Run: `Invoke-Pester install\tests\State.Tests.ps1`. Expected: FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Ver que pasan.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(installer): resumable install state`

---

