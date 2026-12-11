# Diseño — Instalador de Windows con Docker para una PC con GPU

Fecha: 2026-12-11 · Estado: propuesto

## 1. Intención

Instalar Audio2text en **otra PC propia con GPU NVIDIA**, haciendo doble clic en un solo archivo, para **medir cuánto rinde con GPU**. Al terminar, la app queda funcionando en `http://127.0.0.1:8000` y hay un informe de velocidad por modelo.

Es una herramienta personal: no es un instalador para distribuir a terceros.

## 2. Objetivos, no objetivos y antiobjetivos

**Objetivos**
- Un archivo, `Instalar-Audio2text.bat`, que se copia a la PC nueva y se ejecuta con doble clic.
- Instala lo que falte (WSL2, Docker Desktop), baja el código, construye las imágenes, descarga los modelos, levanta la app y crea la API key.
- Muestra el avance por etapa y en total, con el tiempo restante estimado.
- Si algo falla, guarda un log completo, informa en qué paso falló y dónde está el log. Al volver a ejecutarlo, retoma desde ese paso.
- Al final corre una prueba de rendimiento con GPU y muestra un resumen.

**No objetivos**
- Instalar en PCs sin GPU NVIDIA: la verificación inicial lo informa y se detiene.
- Instalar en Linux o Mac.
- Firmar el instalador, armar un `.msi` o publicar imágenes en un registro.
- Desinstalar: alcanza con `docker compose down` y borrar la carpeta. Se documenta en el resumen final.

**Antiobjetivos** (cosas que lo harían fallar aunque "funcione")
- Guardar el token de Hugging Face en disco.
- Exponer la app fuera de la PC: queda solo en `127.0.0.1`.
- Seguir adelante en silencio cuando un paso falla.
- Una barra que se queda quieta sin decir qué está haciendo.

## 3. Restricciones

- Docker Desktop necesita **permisos de administrador, WSL2 y casi siempre un reinicio**. El script se eleva solo (UAC) y, si hace falta reiniciar, se registra para **retomar automáticamente** después del reinicio.
- El repositorio `mauroac78/audio2texto` es **público**: el código se baja como `.zip` de `master`, sin necesidad de Git ni de credenciales. Por eso los arreglos de Docker (commit `2c09912`) tienen que estar subidos antes de usar el instalador.
- Los modelos de pyannote son **de acceso restringido**: hace falta un token de Hugging Face con las condiciones aceptadas. El instalador lo pide una vez y lo pasa solo al contenedor de descarga, por variable de entorno.
- Windows PowerShell 5.1, que viene con Windows; no se instala PowerShell 7.
- El driver de NVIDIA de Windows lo instala el usuario. El script verifica que exista y que sea suficiente para CUDA 12.

## 4. Enfoques considerados

| Enfoque | A favor | En contra |
|---|---|---|
| **A. Bajar el código y construir en la PC nueva** ✅ elegido | Sin infraestructura nueva; siempre construye la última versión de `master` | Primera instalación más larga (estimado: 40–70 min) |
| B. Publicar imágenes en un registro y solo descargarlas | Instalación rápida | Hay que publicar con cada cambio: demasiado mantenimiento para un uso personal |
| C. Copiar código y modelos desde esta PC | No necesita token | No descarga todo solo; faltan `medium` y `large-v3`, que son los que interesa medir |

## 5. Diseño

### 5.1 Archivos

- `install/Instalar-Audio2text.bat`: lanzador. Pide elevación y ejecuta el `.ps1` con `-ExecutionPolicy Bypass`. Si el `.ps1` no está al lado, lo descarga de `raw.githubusercontent.com/.../master/install/install.ps1`. Así **alcanza con copiar un solo archivo**.
- `install/install.ps1`: el instalador, organizado en etapas.
- `install/lib/Progress.psm1`: cálculo del avance ponderado y del tiempo restante. Son funciones puras, sin acceso a red ni disco, para poder testearlas.
- `install/tests/*.Tests.ps1`: tests con Pester 3.4, que viene con Windows 10 y 11.

### 5.2 Etapas y peso en la barra general

| # | Etapa | Peso | Cómo se mide el avance |
|---|---|---|---|
| 1 | Carpeta de instalación (§5.2.1) y verificaciones: Windows 10 22H2 / 11 x64, administrador, espacio libre (§5.2.1), ≥ 16 GB de RAM, virtualización activa, internet, `nvidia-smi` y driver ≥ 551 | 1 | Pasos |
| 2 | WSL2: `wsl --install --no-distribution` / `wsl --update`. Reinicio si hace falta | 4 | Pasos |
| 3 | Docker Desktop: descarga del instalador oficial (~600 MB) y `install --quiet --accept-license --backend=wsl-2`. Reinicio si hace falta | 10 | Bytes descargados y después pasos |
| 4 | Arranque de Docker y prueba de GPU en un contenedor: `docker run --rm --gpus all nvidia/cuda:12.6.3-base-ubuntu22.04 nvidia-smi` | 4 | Pasos |
| 5 | Código: `.zip` de `master` en `C:\Audio2text\app`, más el `docker\.env` generado | 2 | Bytes |
| 6 | Construcción de imágenes: `docker compose --profile gpu build` | 35 | Pasos de BuildKit (`#N [x/y]`) de la salida `--progress=plain` |
| 7 | Modelos: `small`, `medium`, `large-v3`, `large-v3-turbo`, `pyannote-community-1`, Argos (es↔en, es↔pt), en `C:\Audio2text\models` | 35 | Tamaño de la carpeta contra el tamaño esperado de cada modelo |
| 8 | Levantar la app: `up -d`, esperar `/api/v1/health`, crear la API key y abrir el navegador | 3 | Pasos |
| 9 | Prueba de rendimiento | 6 | Cantidad de modelos procesados |

#### 5.2.1 Elección de la carpeta de instalación

- Al empezar, el instalador **pregunta dónde instalar** con el selector de carpetas de Windows. Propone `C:\Audio2text` y permite crear una carpeta nueva. Si el selector no se puede abrir, lo pregunta por texto, con el mismo valor por defecto.
- Debajo de la carpeta elegida van `app\` (código), `models\` (unos 8 GB), `data\` (trabajos procesados), `benchmarks\` y `api-key.txt`.
- **Validaciones antes de seguir:**
  - Tiene que ser una unidad local (no de red ni extraíble) y una ruta escribible.
  - No puede estar dentro de `Program Files` ni de `Windows`.
  - Tiene que estar vacía, o ser una instalación anterior de Audio2text (si tiene `app\docker\.env`). En ese caso pregunta si reinstalar conservando los datos.
- **Espacio en disco, en dos lugares:**
  - **20 GB o más en la unidad elegida**, para modelos y trabajos.
  - **35 GB o más en C:**, porque Docker Desktop guarda las imágenes en su disco de WSL, que está en C: aunque la app vaya en otra unidad.
  - Si las dos están en C:, se suman (55 GB).
  - Si no alcanza, informa cuánto falta en cada unidad y vuelve a preguntar.
- Se puede saltear la pregunta con `-InstallDir <ruta>`.
- Al retomar después de un reinicio, usa la carpeta guardada en el estado y no vuelve a preguntar.
- Las rutas con espacios están soportadas: van entre comillas en los comandos, y `MODELS_HOST_DIR` se escribe con barras `/` en el `.env`.

**Tiempo restante:** en las etapas que se miden por bytes, se calcula con la velocidad promedio de los últimos 30 segundos. En las demás, con una duración de referencia por etapa, que se corrige con el ritmo real de la etapa en curso. El total suma lo que falta de la etapa actual más la referencia de las siguientes. Se muestra con `Write-Progress`, con dos barras: la general y la de la etapa, más una línea de texto sobre lo que está haciendo.

### 5.3 Estado, reinicios y reintentos

- Estado en `%LOCALAPPDATA%\Audio2text\install-state.json`: etapas completadas, carpeta de instalación y fecha.
- Antes de reiniciar, se registra una entrada en `HKCU\...\RunOnce` que vuelve a ejecutar el `.bat` con `-Resume`. Se le avisa al usuario y se espera una tecla antes de reiniciar.
- Al ejecutarlo de nuevo, cada etapa completada se **verifica** (por ejemplo, que Docker responda) en vez de rehacerse. Si la verificación falla, la etapa se repite.

### 5.4 Log y errores

- Cada ejecución guarda el log en `%LOCALAPPDATA%\Audio2text\logs\install-AAAAMMDD-HHMMSS.log` (`Start-Transcript`), y la salida de cada comando externo también se escribe ahí.
- **Si un paso falla:** se muestra en rojo la etapa y el comando que falló, las últimas 20 líneas de su salida y la ruta del log, que además se abre en el Explorador. El estado queda guardado para retomar.
- **El token de Hugging Face nunca se escribe en el log**: se lee con `Read-Host -AsSecureString` y se enmascara en la salida.

### 5.5 Configuración generada (`app\docker\.env`)

- `POSTGRES_PASSWORD` aleatoria, de 32 caracteres.
- `MODELS_HOST_DIR=C:/Audio2text/models`.
- `ALLOWED_MODELS=tiny,base,small,medium,large-v3,large-v3-turbo` y `DEFAULT_WHISPER_MODEL=large-v3-turbo`.
- `GPU_COMPUTE_TYPE=float16`, `DEFAULT_DIARIZATION_MODEL=pyannote-community-1`.
- `KEEP_PLAYBACK_AUDIO=true`, `EXTRACT_VIDEO_FRAMES=true`, `API_BIND_IP=127.0.0.1`.
- Si el `.env` ya existe (reinstalación), **se conserva**, en particular la contraseña de la base de datos.

### 5.6 Descarga de modelos

- Se descargan con un contenedor temporal de la imagen `worker-gpu`, con la carpeta de modelos montada en modo escritura (en la operación normal es de solo lectura) y `HF_HUB_OFFLINE=0`: `python scripts/download_models.py --models ...`.
- `HF_TOKEN` solo se pasa a ese contenedor. Si el usuario no ingresa token, se saltea pyannote y se avisa que la identificación de hablantes no va a estar disponible.

### 5.7 Prueba de rendimiento

- **Muestras:**
  - Las graba el instalador en Windows con la voz sintética del sistema (`System.Speech`), con el texto de referencia que usa `sample_long_es` (unos 73 s, en español). Si no hay una voz en español, usa la que haya.
  - Además arma una versión de unos 10 minutos repitiendo el audio con FFmpeg, para medir con una duración realista.
- **Ejecución:** `benchmark.py` dentro de `worker-gpu`, con `--device cuda --compute-type float16 --models small medium large-v3-turbo large-v3`, y diarización si está pyannote.
- **Resultado:** una tabla por modelo con el tiempo, la relación con la duración del audio (RTF) y la VRAM máxima, junto a la referencia de esta PC solo CPU (`small`: 0,30× en el audio de 73 s). El informe completo se guarda en `C:\Audio2text\benchmarks\`.
- Se puede volver a correr sola con `install.ps1 -Benchmark`.

### 5.8 Final

- Muestra la URL, la API key (guardada también en `C:\Audio2text\api-key.txt`, con permisos solo para el usuario), el resumen de rendimiento y cómo iniciar, detener y desinstalar.
- Crea un acceso directo en el escritorio, "Audio2text", que abre `http://127.0.0.1:8000`. Docker Desktop arranca con Windows y los contenedores con `restart: unless-stopped`.

## 6. Pruebas

- **Pester (en esta PC, sin GPU):**
  - el cálculo del avance y del tiempo restante;
  - la lectura de los pasos de BuildKit;
  - la generación del `.env` y que se conserve la contraseña al reinstalar;
  - las verificaciones iniciales, con comandos simulados (sin GPU, driver viejo, poco disco);
  - la reanudación a partir del estado.
- **`install.ps1 -DryRun`:** corre las verificaciones y muestra el plan sin instalar nada. Se puede probar en esta PC.
- **pytest:** que existan los archivos y que el `.bat` apunte al `.ps1` en `master`.
- **Prueba real:** en la PC con GPU. Es la única forma de validar todo el recorrido. Si falla, el log tiene lo necesario para corregir.

## 7. Decisiones del constructor (mi criterio, se pueden cambiar)

- Carpeta de instalación: la elige el usuario (pedido explícito), con `C:\Audio2text` como sugerencia. En este documento, `C:\Audio2text` representa la carpeta elegida.
- Avance en la consola con `Write-Progress`, en vez de una ventana gráfica: es más simple y robusto, y el log queda limpio.
- Driver mínimo 551: la imagen `worker-gpu` usa CUDA 12.4, y las ruedas de torch `cu126` funcionan con cualquier driver de CUDA 12.
- Modelos a medir: `small`, `medium`, `large-v3-turbo` y `large-v3`. `tiny` y `base` no aportan para medir GPU.
