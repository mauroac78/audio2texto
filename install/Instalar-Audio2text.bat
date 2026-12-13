@echo off
rem ===========================================================================================
rem  Audio2text - instalador para Windows (GPU NVIDIA o CPU, con Docker)
rem
rem  Alcanza con copiar este archivo a la PC y ejecutarlo con doble clic.
rem  Si install.ps1 no esta al lado, se descarga de GitHub junto con sus modulos en
rem  %LOCALAPPDATA%\Audio2text\installer. install.ps1 pide permisos de administrador (UAC).
rem
rem  Argumentos (se pasan a install.ps1): -InstallDir "carpeta", -Mode Auto/Gpu/Cpu,
rem                                      -DryRun, -Benchmark, -Ref "rama"
rem  Variables opcionales: A2T_REF  = rama de la que se bajan el instalador y el codigo.
rem                        A2T_BASE = otra URL base para los archivos del instalador (pruebas).
rem
rem  Este archivo es solo ASCII y con fin de linea CRLF a proposito: cmd.exe lee mal los
rem  caracteres acentuados y las etiquetas con fin de linea LF.
rem ===========================================================================================
setlocal

rem Abierto desde PowerShell 7, Windows PowerShell heredaria sus modulos y fallaria al cargarlos.
set "PSModulePath=%ProgramFiles%\WindowsPowerShell\Modules;%SystemRoot%\system32\WindowsPowerShell\v1.0\Modules"

if defined A2T_BASE goto base_ready
set "A2T_BASE=https://raw.githubusercontent.com/mauroac78/audio2texto/master/install/"
if defined A2T_REF set "A2T_BASE=https://raw.githubusercontent.com/mauroac78/audio2texto/%A2T_REF%/install/"
:base_ready

set "A2T_PS1=%~dp0install.ps1"
if exist "%A2T_PS1%" goto run

set "A2T_CACHE=%LOCALAPPDATA%\Audio2text\installer"
set "A2T_PS1=%A2T_CACHE%\install.ps1"
echo Descargando el instalador desde %A2T_BASE%
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; $files = 'install.ps1', 'lib/Progress.psm1', 'lib/Mode.psm1', 'lib/Detect.psm1', 'lib/State.psm1', 'lib/Runner.psm1', 'lib/Bench.psm1', 'lib/Update.psm1', 'assets/benchmark-es.txt'; $tmp = $env:A2T_CACHE + '.descarga'; try { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }; foreach ($f in $files) { $out = Join-Path $tmp $f; New-Item -ItemType Directory -Force -Path (Split-Path -Parent $out) | Out-Null; Write-Host ('  ' + $f); Invoke-WebRequest -UseBasicParsing -Uri ($env:A2T_BASE + $f) -OutFile $out }; if (Test-Path -LiteralPath $env:A2T_CACHE) { Remove-Item -LiteralPath $env:A2T_CACHE -Recurse -Force }; Move-Item -LiteralPath $tmp -Destination $env:A2T_CACHE } catch { Write-Host ('No se pudo descargar: ' + $_.Exception.Message) -ForegroundColor Red; if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }; exit 1 }"
if not errorlevel 1 goto run
if exist "%A2T_PS1%" goto run_cached
echo.
echo No se pudo descargar el instalador. Revisa la conexion a internet y volve a intentarlo.
pause
exit /b 1

:run_cached
echo No se pudo bajar la ultima version: se usa la copia guardada en %A2T_CACHE%.

:run
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%A2T_PS1%" -Launcher "%~f0" %*
set "A2T_RC=%errorlevel%"
if not "%A2T_RC%"=="0" pause
exit /b %A2T_RC%
