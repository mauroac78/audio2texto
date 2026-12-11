### Task 4: Ejecución con log y manejo de fallas — `Runner.psm1`

**Files:**
- Create: `install/lib/Runner.psm1`
- Test: `install/tests/Runner.Tests.ps1`

**Interfaces:**
- Produces:
  - `Start-InstallLog -LogDir <string>` → ruta del log (inicia `Start-Transcript`).
  - `Invoke-Logged -FilePath <string> -ArgumentList <string[]> [-OnLine <scriptblock>] [-Redact <string[]>] [-Environment <hashtable>]` → `@{ ExitCode; Tail=[string[]] }`.
    - Escribe cada línea de stdout y stderr en el log, después de reemplazar cada valor de `-Redact` por `***`.
    - Llama a `OnLine` por cada línea, que es lo que permite leer el avance.
    - Guarda las últimas 20 líneas.
    - Usa `System.Diagnostics.Process` con lectura asíncrona de las dos salidas.
  - `Assert-Success -Result $r -Stage <string> -Command <string>`: si `ExitCode -ne 0`, lanza `InstallStageError`, con Stage, Command, Tail y ExitCode.
  - `Wait-Until -Condition <scriptblock> -TimeoutSeconds <int> -IntervalSeconds <int> -Message <string> [-Clock <scriptblock>] [-Sleep <scriptblock>]` → `[bool]`. El reloj y la espera se pueden inyectar para los tests.
  - `Show-StageFailure -Error $e -LogPath <string>`: escribe en rojo y abre el Explorador con `/select,` sobre el log.

- [ ] **Step 1: Escribir los tests que fallan.**
  - `Invoke-Logged -FilePath cmd.exe -ArgumentList '/c','echo hola & echo secreto & exit 3' -Redact 'secreto'` → `ExitCode` 3, el `Tail` contiene `hola` y **no** contiene `secreto`.
  - `Assert-Success` con `ExitCode` 3 lanza un error cuyo mensaje contiene la etapa y el comando.
  - `Wait-Until` con un reloj simulado que avanza 10 s por llamada y una condición siempre falsa devuelve `$false` después de 300 s, sin dormir de verdad.
  - Si la condición se cumple en la tercera llamada, devuelve `$true`.
- [ ] **Step 2: Ver que fallan.** Run: `Invoke-Pester install\tests\Runner.Tests.ps1`. Expected: FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Ver que pasan.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(installer): logged command runner, failure report and wait helper`

---

