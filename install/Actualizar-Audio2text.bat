@echo off
rem ===========================================================================================
rem  Audio2text - actualizador para Windows
rem
rem  Actualiza la instalacion a la ultima version publicada en GitHub, o vuelve a la version
rem  que habia antes de la ultima actualizacion. Antes de actualizar respalda la base de datos y,
rem  si algo falla, vuelve solo a la version anterior.
rem
rem  Corre desde una copia: la actualizacion reemplaza app\.
rem  Sin install.ps1 al lado, lo baja.
rem
rem  Argumentos (se pasan a install.ps1): -Update o -Rollback para no mostrar el menu,
rem                                      -InstallDir "carpeta", -Version 0.3.0, -DryRun, -Yes
rem
rem  Este archivo es solo ASCII y con fin de linea CRLF a proposito: cmd.exe lee mal los
rem  caracteres acentuados y las etiquetas con fin de linea LF.
rem ========================================================================================
setlocal

rem Abierto desde PowerShell 7, Windows PowerShell heredaria sus modulos y fallaria al cargarlos.
set "PSModulePath=%ProgramFiles%\WindowsPowerShell\Modules;%SystemRoot%\system32\WindowsPowerShell\v1.0\Modules"

set "A2T_CACHE=%LOCALAPPDATA%\Audio2text\actualizador"
set "A2T_PS1=%A2T_CACHE%\install.ps1"
if not exist "%~dp0install.ps1" goto download

rem Copia local del actualizador (install.ps1, lib y assets) fuera de la carpeta que se reemplaza.
set "A2T_SRC=%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'Stop'; $tmp = $env:A2T_CACHE + '.copia'; try { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }; New-Item -ItemType Directory -Force -Path $tmp | Out-Null; foreach ($f in 'install.ps1', 'lib', 'assets') { Copy-Item -LiteralPath (Join-Path $env:A2T_SRC $f) -Destination $tmp -Recurse -Force }; if (Test-Path -LiteralPath $env:A2T_CACHE) { Remove-Item -LiteralPath $env:A2T_CACHE -Recurse -Force }; Move-Item -LiteralPath $tmp -Destination $env:A2T_CACHE } catch { Write-Host ('No se pudo preparar el actualizador: ' + $_.Exception.Message) -ForegroundColor Red; exit 1 }"
if errorlevel 1 goto fail
goto menu

:download
if not defined A2T_BASE set "A2T_BASE=https://raw.githubusercontent.com/mauroac78/audio2texto/master/install/"
echo Descargando el actualizador desde %A2T_BASE%
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; $files = 'install.ps1', 'lib/Progress.psm1', 'lib/Mode.psm1', 'lib/Detect.psm1', 'lib/State.psm1', 'lib/Runner.psm1', 'lib/Bench.psm1', 'lib/Update.psm1', 'assets/benchmark-es.txt'; $tmp = $env:A2T_CACHE + '.descarga'; try { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }; foreach ($f in $files) { $out = Join-Path $tmp $f; New-Item -ItemType Directory -Force -Path (Split-Path -Parent $out) | Out-Null; Write-Host ('  ' + $f); Invoke-WebRequest -UseBasicParsing -Uri ($env:A2T_BASE + $f) -OutFile $out }; if (Test-Path -LiteralPath $env:A2T_CACHE) { Remove-Item -LiteralPath $env:A2T_CACHE -Recurse -Force }; Move-Item -LiteralPath $tmp -Destination $env:A2T_CACHE } catch { Write-Host ('No se pudo descargar: ' + $_.Exception.Message) -ForegroundColor Red; if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }; exit 1 }"
if not errorlevel 1 goto menu
if exist "%A2T_PS1%" goto menu
goto fail

:menu
rem Windows no deja mover app\ si este archivo queda parado ahi.
cd /d "%LOCALAPPDATA%"
setlocal EnableDelayedExpansion
if not "%~1"=="" goto run
echo.
echo Audio2text
echo   1) Actualizar a la ultima version
echo   2) Volver a la version anterior
echo   3) Salir
choice /c 123 /n /m "Elegi una opcion (1, 2 o 3): "
if errorlevel 3 exit /b 0
if errorlevel 2 goto rollback
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%A2T_PS1%" -Update & exit /b !errorlevel!

rem ------------------- Sale en la misma linea: al volver, este archivo puede ser otro.

:run
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%A2T_PS1%" %* & exit /b !errorlevel!

:rollback
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%A2T_PS1%" -Rollback & exit /b !errorlevel!

:fail
echo.
echo No se pudo preparar el actualizador. Revisa la conexion a internet y volve a intentarlo.
pause
exit /b 1
