### Task 6: Orquestador `install.ps1` (etapas 1–9, `-DryRun`)

**Files:**
- Create: `install/install.ps1`
- Test: `install/tests/Install.DryRun.Tests.ps1`

**Interfaces:**
- Consumes: todos los módulos de las Tasks 1–5.
- Produces: `install.ps1 [-InstallDir <string>] [-Mode Auto|Gpu|Cpu] [-Resume] [-DryRun] [-Benchmark]`.
  - Códigos de salida: `0` OK, `1` falla de etapa (con log), `2` cancelado por el usuario, `3` verificación previa no superada.

**Comportamiento por etapa** (la lógica pura ya está en los módulos; acá va el IO):
1. **Detección:**
   - `Get-SystemFacts` → `Resolve-InstallMode`. Con `DriverNeeded`: menú de §5.1.2 (abrir la página con el modelo copiado, `Set-Clipboard`; seguir en CPU; salir).
   - Carpeta: `FolderBrowserDialog`, con `Read-Host` como alternativa, y `Test-InstallDirCandidate`. Después `Get-SpaceShortfall` y RAM.
   - Escribe en el log el modo, el motivo y los datos de la detección.
2. **WSL2:** `wsl --status`; si falta, `wsl --install --no-distribution`, y si no, `wsl --update`. Si pide reiniciar, `RunOnce` (`HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce`, valor `Audio2textInstall` = `"<bat>" -Resume`) y reinicio después de una tecla.
3. **Docker Desktop:** si `docker.exe` no está en `C:\Program Files\Docker\Docker\resources\bin`, descarga con `HttpWebRequest` en bloques (para medir bytes y alimentar `Get-RollingRate`) a `%TEMP%`, instala y reinicia si el código de salida es 3010.
4. **Arranque:**
   - Arranca `Docker Desktop.exe` si no responde y espera con `Wait-Until { docker info }` 300 s, con el mensaje "Esperando a Docker…".
   - En GPU, prueba la GPU. Si falla, menú: reintentar, pasar a CPU (actualiza el estado y lo registra en el log) o salir.
5. **Código:** descarga el zip, lo descomprime en `%TEMP%` y reemplaza `<carpeta>\app` conservando `app\docker\.env`. Después `Merge-DockerEnv` y escritura sin BOM.
6. **Imágenes:** `docker compose -f app\docker\docker-compose.yml --env-file app\docker\.env --profile <p> build --progress=plain`, con `OnLine` → `ConvertFrom-BuildKitLine` para la fracción.
7. **Modelos:**
   - Pide el token. Si queda vacío, no hay pyannote.
   - Ejecuta `docker compose ... run --rm -e HF_HUB_OFFLINE=0 -e HF_TOKEN -v "<carpeta>\models:/models" <worker> python scripts/download_models.py --models <DownloadModels>`, y por separado `--models argos --argos-pairs es-en en-es es-pt pt-es`.
   - El token va en `-Environment` y en `-Redact`.
   - El avance se calcula midiendo el tamaño de `<carpeta>\models` cada 2 s contra `ExpectedModelBytes`.
8. **Levantar:**
   - `up -d`, `Wait-Until` sobre `http://127.0.0.1:8000/api/v1/health` (180 s) y `exec -T api python -m app.cli keys create --label instalador`. Se toma la línea `API Key (shown once): ...`, se guarda en `api-key.txt` con `icacls` (solo el usuario actual) y se redacta en el log.
   - Acceso directo `.url` en el escritorio y `Start-Process http://127.0.0.1:8000`.
9. **Benchmark:** `New-SpeechSample` → `New-BenchmarkManifest` → `Get-BenchmarkCommand` → `ConvertFrom-BenchmarkCsv` → `Format-BenchmarkSummary`.

**Fin:** muestra el modo, la URL, la ruta de la key, el resumen de rendimiento y cómo iniciar, detener y desinstalar (`docker compose ... down` y borrar la carpeta). Avisa que hay que cerrar sesión para usar Docker sin elevación (`docker-users`).

**`-Benchmark`:** solo la etapa 9, con el estado existente. **`-DryRun`:** solo la etapa 1, sin selector de carpeta (exige `-InstallDir`); imprime el plan de etapas con los tiempos de referencia y no escribe estado ni registro.

- [ ] **Step 1: Escribir el test que falla** (`Install.DryRun.Tests.ps1`): ejecuta `powershell -NoProfile -File install\install.ps1 -DryRun -InstallDir "$TestDrive\Mis Apps\Martín"` y comprueba lo siguiente.
  - El código de salida es `0`, o `3` si falta espacio en el equipo de CI; en ese caso, la salida contiene "Falta espacio".
  - La salida contiene `Modo: CPU` y "No se encontró una GPU NVIDIA" (esta PC no tiene NVIDIA). Si se ejecuta en una PC con NVIDIA, acepta `Modo: GPU`.
  - La salida contiene las 9 etapas.
  - No se creó `%LOCALAPPDATA%\Audio2text\install-state.json`, porque el test guarda y compara su existencia antes y después.
  - En el registro no existe `RunOnce\Audio2textInstall`.
- [ ] **Step 2: Ver que falla.** Run: `Invoke-Pester install\tests\Install.DryRun.Tests.ps1`. Expected: FAIL, porque falta `install.ps1`.
- [ ] **Step 3: Implementar `install.ps1`** según la lista de comportamiento.
- [ ] **Step 4: Correr todos los tests de Pester y el DryRun a mano.**
  - Run: `Invoke-Pester install\tests`. Expected: todo PASS.
  - Run: `powershell -File install\install.ps1 -DryRun -InstallDir C:\Audio2text-prueba`. Expected: "Modo: CPU" con el motivo y la tabla de etapas.
- [ ] **Step 5: Commit** `feat(installer): install.ps1 orchestrating the 9 stages with dry-run`

---

