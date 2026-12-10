@echo off
setlocal EnableExtensions

set "ROOT_DIR=%~dp0"
set "BACKEND_DIR=%ROOT_DIR%backend"
set "WEB_DIR=%ROOT_DIR%web"

if not exist "%BACKEND_DIR%\.venv\Scripts\python.exe" (
    echo [ERROR] No se encontro el entorno virtual en "%BACKEND_DIR%\.venv".
    echo Ejecuta primero la instalacion de dependencias del backend.
    pause
    exit /b 1
)

if not exist "%BACKEND_DIR%\.venv\Scripts\uvicorn.exe" (
    echo [ERROR] No se encontro uvicorn.exe en "%BACKEND_DIR%\.venv\Scripts".
    pause
    exit /b 1
)

rem --- Interfaz web: recompilar si falta web\dist o si el codigo fuente es mas nuevo ---
rem   FORCE_WEB_BUILD=1 fuerza la compilacion; SKIP_WEB_BUILD=1 la omite.
set "NEED_WEB_BUILD=0"
if "%SKIP_WEB_BUILD%"=="1" goto :web_build_done
if "%FORCE_WEB_BUILD%"=="1" set "NEED_WEB_BUILD=1"
if not exist "%WEB_DIR%\dist\index.html" set "NEED_WEB_BUILD=1"
if "%NEED_WEB_BUILD%"=="0" (
    powershell -NoProfile -ExecutionPolicy Bypass -Command "$w='%WEB_DIR%'; $built=(Get-Item (Join-Path $w 'dist\index.html')).LastWriteTimeUtc; $src=@(Get-ChildItem -Path (Join-Path $w 'src') -Recurse -File) + @(Get-ChildItem -Path $w -File -Include 'index.html','package.json','package-lock.json','tailwind.config.js','postcss.config.js','vite.config.ts','tsconfig*.json' -ErrorAction SilentlyContinue); if (@($src | Where-Object { $_.LastWriteTimeUtc -gt $built }).Count -gt 0) { exit 1 } else { exit 0 }"
    if errorlevel 1 set "NEED_WEB_BUILD=1"
)
if "%NEED_WEB_BUILD%"=="0" (
    echo [INFO] Interfaz web al dia ^(web\dist^).
    goto :web_build_done
)
if not exist "%WEB_DIR%\node_modules" (
    if exist "%WEB_DIR%\dist\index.html" (
        echo [AVISO] Hay cambios en web\ pero falta web\node_modules; se usara la compilacion anterior.
    ) else (
        echo [AVISO] No se encontro web\dist\index.html; se iniciara solo la API.
    )
    goto :web_build_done
)
echo [INFO] Compilando interfaz web en web\dist ^(hay cambios en el codigo^)...
set "PATH=%BACKEND_DIR%\.venv\Scripts;%PATH%"
pushd "%WEB_DIR%"
call npm run build
if errorlevel 1 (
    popd
    echo [ERROR] Fallo la compilacion de la interfaz web.
    pause
    exit /b 1
)
popd
:web_build_done

cd /d "%BACKEND_DIR%"

if not defined MODELS_DIR set "MODELS_DIR=%BACKEND_DIR%\data\models"
if not defined ARGOS_PACKAGES_DIR set "ARGOS_PACKAGES_DIR=%MODELS_DIR%\translation\argos-opus"
if not defined ASR_BACKEND set "ASR_BACKEND=faster-whisper"
if not defined DEVICE set "DEVICE=cpu"
if not defined COMPUTE_TYPE set "COMPUTE_TYPE=int8"
if not defined HF_HUB_OFFLINE set "HF_HUB_OFFLINE=1"
if not defined EMBEDDED_WORKER set "EMBEDDED_WORKER=true"
if not defined KEEP_PLAYBACK_AUDIO set "KEEP_PLAYBACK_AUDIO=true"
rem ALLOWED_MODELS se toma de backend\.env: definirla aqui como variable de entorno pisaria ese valor
if not defined HOST set "HOST=127.0.0.1"
if not defined PORT set "PORT=8000"

if not defined DEFAULT_WHISPER_MODEL (
    if exist "%MODELS_DIR%\asr\whisper-small\model.bin" (
        set "DEFAULT_WHISPER_MODEL=small"
    ) else (
        set "DEFAULT_WHISPER_MODEL=tiny"
    )
)

echo.
echo ============================================================
echo   Audio2text - Servidor Local Web + API + Worker
echo ============================================================
echo   Dispositivo : %DEVICE% ^(%COMPUTE_TYPE%^)
echo   Motor ASR   : %ASR_BACKEND% ^(modelo por defecto: %DEFAULT_WHISPER_MODEL%^)
echo   Offline     : %HF_HUB_OFFLINE%
echo   URL Web/API : http://%HOST%:%PORT%
echo ============================================================
echo.

".venv\Scripts\python.exe" -c "from app.core.config import get_settings; from app.core.security import list_api_keys; from app.db.session import create_db_engine, create_session_factory, init_db; s=get_settings(); eng=create_db_engine(s.resolved_database_url); init_db(eng); db=create_session_factory(eng)(); act=[k for k in list_api_keys(db) if k.is_active]; db.close(); eng.dispose(); raise SystemExit(0 if act else 2)"
if errorlevel 2 (
    echo [INFO] No hay API Keys activas. Generando clave inicial "web-local":
    echo ------------------------------------------------------------
    ".venv\Scripts\python.exe" -m app.cli keys create --label web-local
    echo ------------------------------------------------------------
    echo Copiala ahora para pegarla en el navegador ^(se muestra una sola vez^).
    echo.
) else if errorlevel 1 (
    echo [ERROR] No se pudo verificar la base de datos de API Keys.
    pause
    exit /b 1
) else (
    echo [INFO] API Keys activas registradas:
    ".venv\Scripts\python.exe" -m app.cli keys list
    echo   ^(Para crear otra: backend\.venv\Scripts\python.exe -m app.cli keys create --label mi-clave^)
    echo.
)

if not "%NO_OPEN_BROWSER%"=="1" (
    start "" /b cmd /c "timeout /t 2 /nobreak >nul & start http://%HOST%:%PORT%"
)

echo Iniciando servidor... ^(Presiona Ctrl+C para detenerlo^)
echo.
".venv\Scripts\uvicorn.exe" app.main:app --host %HOST% --port %PORT%
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERROR] El servidor finalizo con codigo %EXIT_CODE%.
    pause
)
exit /b %EXIT_CODE%
