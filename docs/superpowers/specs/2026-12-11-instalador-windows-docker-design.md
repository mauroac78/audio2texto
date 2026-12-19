# Diseño — Instalador de Windows con Docker (GPU o CPU)

Fecha: 2026-12-11 · Estado: propuesto (v2: detección de GPU con instalación para CPU como alternativa)

## 1. Intención

Instalar Audio2text en **otra PC propia**, haciendo doble clic en un solo archivo, y **medir cuánto rinde**. El instalador primero analiza si la PC tiene una GPU NVIDIA que se pueda usar:

- **Si la tiene:** instala todo para procesar con GPU.
- **Si no la tiene:** hace una instalación **solo para CPU**, que funciona como la app de hoy (mismos modelos y mismas funciones).

En los dos casos usa Docker. Al terminar, la app queda funcionando en `http://127.0.0.1:8000` y hay un informe de velocidad por modelo.

Es una herramienta personal: no es un instalador para distribuir a terceros.

## 2. Objetivos, no objetivos y antiobjetivos

**Objetivos**
- Un archivo, `Instalar-Audio2text.bat`, que se copia a la PC nueva y se ejecuta con doble clic.
- **Detecta la GPU y elige el modo** (GPU o CPU), explicando por qué. Si hay una placa NVIDIA con el driver faltante o viejo, ayuda a instalarlo u ofrece seguir en modo CPU.
- Instala lo que falte (WSL2, Docker Desktop), baja el código, construye las imágenes del modo elegido, descarga los modelos, levanta la app y crea la API key.
- Muestra el avance por etapa y en total, con el tiempo restante estimado.
- Si algo falla, guarda un log completo, informa en qué paso falló y dónde está el log. Al volver a ejecutarlo, retoma desde ese paso.
- Al final corre una prueba de rendimiento del modo instalado y muestra un resumen.

**No objetivos**
- Instalar el driver de NVIDIA automáticamente (§5.1.2).
- Usar GPU AMD o Intel: CUDA es solo de NVIDIA, así que esas PCs van en modo CPU.
- Instalar sin Docker (como hoy en esta PC). El modo CPU también usa Docker.
- Instalar en Linux o Mac.
- Firmar el instalador, armar un `.msi` o publicar imágenes en un registro.
- Desinstalar: alcanza con `docker compose down` y borrar la carpeta. Se explica en el resumen final.

**Antiobjetivos** (cosas que lo harían fallar aunque "funcione")
- Instalar en modo GPU sin haber comprobado que la GPU funciona **dentro de Docker**.
- Caer en modo CPU sin avisar: el cambio de modo siempre se informa y se registra en el log.
- Guardar el token de Hugging Face en disco.
- Exponer la app fuera de la PC: queda solo en `127.0.0.1`.
- Seguir adelante en silencio cuando un paso falla.
- Una barra que se queda quieta sin decir qué está haciendo.

## 3. Restricciones

- Docker Desktop necesita **permisos de administrador, WSL2 y casi siempre un reinicio**. El script se eleva solo (UAC) y, si hace falta reiniciar, se registra para **retomar automáticamente** después del reinicio.
- **CUDA, cuDNN y PyTorch van dentro de la imagen `worker-gpu`.** En Windows solo hace falta el **driver de NVIDIA** (≥ 570, para CUDA 12.8) y Docker Desktop con WSL2, que pasa la GPU a los contenedores.
- El repositorio `mauroac78/audio2texto` es **público**: el código se baja como `.zip` de `master`, sin Git ni credenciales. Por eso los arreglos de Docker (commit `2c09912`) tienen que estar subidos antes de usar el instalador.
- Los modelos de pyannote son **de acceso restringido**: hace falta un token de Hugging Face con las condiciones aceptadas. El instalador lo pide una vez y lo pasa solo al contenedor de descarga, por variable de entorno.
- Windows PowerShell 5.1, que viene con Windows; no se instala PowerShell 7.

## 4. Enfoques considerados

**Cómo se obtienen las imágenes**

| Enfoque | A favor | En contra |
|---|---|---|
| **A. Bajar el código y construir en la PC nueva** ✅ elegido | Sin infraestructura nueva; siempre construye la última versión de `master` | Primera instalación más larga (estimado: GPU 40–70 min, CPU 30–50 min) |
| B. Publicar imágenes en un registro y solo descargarlas | Instalación rápida | Hay que publicar con cada cambio: demasiado mantenimiento para un uso personal |
| C. Copiar código y modelos desde esta PC | No necesita token | No descarga todo solo; faltan `medium` y `large-v3`, que son los que interesa medir con GPU |

**Cómo es la instalación sin GPU**

| Enfoque | A favor | En contra |
|---|---|---|
| **A. Docker con el perfil `cpu`** ✅ elegido | El mismo instalador, las mismas etapas, actualizaciones y logs en los dos modos | Necesita Docker y WSL2 aunque no haya GPU (15–20 GB) |
| B. Sin Docker, como hoy (Python, FFmpeg, Node, `start_audio2text.bat`) | Más liviano, sin reinicio | Un segundo instalador con sus propios pasos y fallas: dos caminos para mantener |

## 5. Diseño

### 5.1 Detección del modo

#### 5.1.1 Reglas

La detección es una función pura (`Resolve-InstallMode`) que recibe los datos ya medidos y devuelve el modo y el motivo, para poder testearla.

| Lo que encuentra | Resultado |
|---|---|
| Ninguna placa NVIDIA (`Win32_VideoController`), por ejemplo AMD, Intel o ninguna | **CPU**, con el motivo: "No se encontró una GPU NVIDIA (encontrada: …)" |
| Placa NVIDIA y `nvidia-smi` responde con driver ≥ 570 | **GPU** (se confirma después dentro de Docker, §5.1.3) |
| Placa NVIDIA, pero sin `nvidia-smi` o con driver < 570 | **Falta driver** (§5.1.2) |
| Parámetro `-Mode Gpu` o `-Mode Cpu` | El modo pedido. Con `Gpu` en una PC sin NVIDIA: error claro, no instala |

- Además del modo, se muestra el nombre de la placa y la VRAM (desde `nvidia-smi`).
- Con menos de 6 GB de VRAM, avisa que `large-v3` puede quedarse sin memoria y que conviene `large-v3-turbo`, pero sigue en modo GPU.

#### 5.1.2 Placa NVIDIA con el driver faltante o viejo

Muestra la placa detectada, la versión del driver (o "no instalado") y la mínima (570). Después ofrece:

1. **Abrir la página oficial de drivers de NVIDIA** (`https://www.nvidia.com/es-la/drivers/`), con el modelo detectado copiado al portapapeles para buscarlo. Al volver, se elige "Ya lo instalé, volver a verificar". Si el driver pide reiniciar, el instalador se registra para retomar.
2. **Seguir en modo CPU.**
3. **Salir.**

#### 5.1.3 Confirmación dentro de Docker (solo modo GPU)

- En la etapa 4 se ejecuta `docker run --rm --gpus all nvidia/cuda:12.8.1-base-ubuntu22.04 nvidia-smi`, con la misma versión de CUDA que `worker-gpu`.
- Si falla, se muestra el error y se ofrece **reintentar** (por ejemplo, después de reiniciar Docker Desktop), **seguir en modo CPU** o **salir**. Nunca se cambia de modo sin preguntar.

#### 5.1.4 Reinstalaciones

El modo se guarda en el estado. Al volver a ejecutar el instalador, se detecta de nuevo. Si el resultado cambió (por ejemplo, se instaló una GPU después de una instalación para CPU), pregunta si cambiar de modo. Al cambiar, construye la otra imagen, descarga los modelos que falten y conserva los trabajos.

### 5.2 Archivos

- `install/Instalar-Audio2text.bat`: lanzador. Pide elevación y ejecuta el `.ps1` con `-ExecutionPolicy Bypass`. Si el `.ps1` no está al lado, lo descarga de `raw.githubusercontent.com/.../master/install/install.ps1` junto con sus módulos. Así **alcanza con copiar un solo archivo**.
- `install/install.ps1`: el instalador, organizado en etapas.
- `install/lib/Progress.psm1`: avance ponderado, tiempo restante y lectura de la salida de BuildKit. Funciones puras.
- `install/lib/Mode.psm1`: detección del modo y configuración de cada modo (modelos, espacio, `.env`, benchmark). Funciones puras.
- `install/tests/*.Tests.ps1`: tests con Pester 3.4, que viene con Windows 10 y 11.

### 5.3 Etapas y peso en la barra general

| # | Etapa | Peso GPU / CPU | Cómo se mide el avance |
|---|---|---|---|
| 1 | Detección del modo (§5.1), carpeta (§5.3.1) y verificaciones: Windows 10 22H2 / 11 x64, administrador, espacio, RAM (GPU ≥ 16 GB; CPU ≥ 8 GB, con aviso por debajo de 16), virtualización activa, internet | 1 / 1 | Pasos |
| 2 | WSL2: `wsl --install --no-distribution` / `wsl --update`. Reinicio si hace falta | 4 / 5 | Pasos |
| 3 | Docker Desktop: descarga del instalador oficial (~600 MB) y `install --quiet --accept-license --backend=wsl-2`. Reinicio si hace falta | 10 / 13 | Bytes descargados y después pasos |
| 4 | Arranque de Docker. En modo GPU, además, la prueba de GPU en un contenedor (§5.1.3) | 4 / 2 | Pasos |
| 5 | Código: `.zip` de `master` en `<carpeta>\app` y el `docker\.env` del modo | 2 / 2 | Bytes |
| 6 | Construcción de imágenes: `docker compose --profile gpu build` o `--profile cpu build` | 35 / 35 | Pasos de BuildKit (`#N [x/y]`) de la salida `--progress=plain` |
| 7 | Modelos del modo (§5.6) en `<carpeta>\models` | 35 / 30 | Tamaño de la carpeta contra el tamaño esperado de cada modelo |
| 8 | Levantar la app (`up -d` con el perfil del modo), esperar `/api/v1/health`, crear la API key y abrir el navegador | 3 / 3 | Pasos |
| 9 | Prueba de rendimiento (§5.7) | 6 / 9 | Cantidad de corridas terminadas |

#### 5.3.1 Elección de la carpeta de instalación

- Al empezar, el instalador **pregunta dónde instalar** con el selector de carpetas de Windows. Propone `C:\Audio2text` y permite crear una carpeta nueva. Si el selector no se puede abrir, lo pregunta por texto, con el mismo valor por defecto.
- Debajo de la carpeta elegida van `app\` (código), `models\`, `data\` (trabajos procesados), `benchmarks\` y `api-key.txt`.
- **Validaciones antes de seguir:**
  - Tiene que ser una unidad local (no de red ni extraíble) y una ruta escribible.
  - No puede estar dentro de `Program Files` ni de `Windows`.
  - Tiene que estar vacía, o ser una instalación anterior de Audio2text (si tiene `app\docker\.env`). En ese caso pregunta si reinstalar conservando los datos.
- **Espacio en disco, según el modo:**

  | Modo | En la unidad elegida (modelos y trabajos) | En C: (imágenes de Docker, en su disco de WSL) |
  |---|---|---|
  | GPU | 20 GB o más | 35 GB o más |
  | CPU | 10 GB o más | 20 GB o más |

  - Si las dos están en C:, se suman.
  - Si no alcanza, informa cuánto falta en cada unidad y vuelve a preguntar.
- Se puede saltear la pregunta con `-InstallDir <ruta>`.
- Al retomar después de un reinicio, usa la carpeta guardada en el estado y no vuelve a preguntar.
- Las rutas con espacios están soportadas: van entre comillas en los comandos, y `MODELS_HOST_DIR` se escribe con barras `/` en el `.env`.

**Tiempo restante:** en las etapas que se miden por bytes, se calcula con la velocidad promedio de los últimos 30 segundos. En las demás, con una duración de referencia por etapa y modo, que se corrige con el ritmo real de la etapa en curso. El total suma lo que falta de la etapa actual más la referencia de las siguientes. Se muestra con `Write-Progress`, con dos barras: la general y la de la etapa, más una línea de texto sobre lo que está haciendo. El título indica el modo: "Instalando Audio2text (GPU: <placa>)" o "(CPU)".

### 5.4 Estado, reinicios y reintentos

- Estado en `%LOCALAPPDATA%\Audio2text\install-state.json`: modo, motivo del modo, carpeta, etapas completadas y fecha.
- Antes de reiniciar, se registra una entrada en `HKCU\...\RunOnce` que vuelve a ejecutar el `.bat` con `-Resume`. Se le avisa al usuario y se espera una tecla antes de reiniciar.
- Al ejecutarlo de nuevo, cada etapa completada se **verifica** (por ejemplo, que Docker responda) en vez de rehacerse. Si la verificación falla, la etapa se repite.

### 5.5 Log y errores

- Cada ejecución guarda el log en `%LOCALAPPDATA%\Audio2text\logs\install-AAAAMMDD-HHMMSS.log` (`Start-Transcript`), y la salida de cada comando externo también se escribe ahí.
- Al principio del log van el modo elegido, el motivo y los datos de la detección: placas encontradas, salida de `nvidia-smi` y versión del driver.
- **Si un paso falla:** se muestra en rojo la etapa y el comando que falló, las últimas 20 líneas de su salida y la ruta del log, que además se abre en el Explorador. El estado queda guardado para retomar.
- **El token de Hugging Face nunca se escribe en el log**: se lee con `Read-Host -AsSecureString` y se enmascara en la salida.

### 5.6 Configuración y modelos por modo

**En los dos modos**, el `app\docker\.env` lleva:
- `POSTGRES_PASSWORD` aleatoria de 32 caracteres, `MODELS_HOST_DIR=<carpeta>/models` y `DATA_HOST_DIR=<carpeta>/data` (salvo en una reinstalación cuyo `.env` no la tenía: sus trabajos siguen en el volumen `app_data`).
- `DEFAULT_DIARIZATION_MODEL=pyannote-community-1`, `KEEP_PLAYBACK_AUDIO=true`, `EXTRACT_VIDEO_FRAMES=true` y `API_BIND_IP=127.0.0.1`.
- Si el `.env` ya existe (reinstalación), **se conserva**, en particular la contraseña de la base de datos. Solo se actualizan las claves del modo.

| | GPU | CPU |
|---|---|---|
| `ALLOWED_MODELS` | `tiny,base,small,medium,large-v3,large-v3-turbo` | `tiny,base,small,large-v3-turbo` (como hoy) |
| `DEFAULT_WHISPER_MODEL` | `large-v3-turbo` | `small` |
| Específicas | `GPU_COMPUTE_TYPE=float16` | — |
| Modelos a descargar | `small`, `medium`, `large-v3`, `large-v3-turbo` (~6,7 GB) | `tiny`, `base`, `small`, `large-v3-turbo` (~2,2 GB) |
| En los dos | `pyannote-community-1` (si hay token) y Argos es↔en, es↔pt | |

- Los modelos se descargan con un contenedor temporal de la imagen del worker del modo, con la carpeta de modelos montada en modo escritura (en la operación normal es de solo lectura) y `HF_HUB_OFFLINE=0`: `python scripts/download_models.py --models ...`.
- `HF_TOKEN` solo se pasa a ese contenedor. Si no se ingresa token, se saltea pyannote y se avisa que la identificación de hablantes no va a estar disponible.

### 5.7 Prueba de rendimiento

- **Muestras:** las graba el instalador en Windows con la voz sintética del sistema (`System.Speech`), a partir del texto de referencia de `sample_long_es` (179 palabras, unos 73 s, en español). El texto se versiona en `install/assets/benchmark-es.txt`. Si no hay una voz en español, usa la que haya y lo informa.
  - Modo GPU: además arma una versión de unos 10 minutos repitiendo el audio con FFmpeg dentro del contenedor, para medir con una duración realista.
  - Modo CPU: solo el audio de 73 s, para no sumar más de 15 minutos a la instalación.
- **Ejecución:** `benchmark.py` dentro del worker del modo, con un `--manifest` que apunta a las muestras:

  | | GPU | CPU |
  |---|---|---|
  | Opciones | `--device cuda --compute-type float16` | `--device cpu --compute-type int8` |
  | Modelos | `small medium large-v3-turbo large-v3` | `tiny base small large-v3-turbo` |
  | Diarización | `--diarize` si está pyannote | `--diarize` si está pyannote |

- **Resultado:** una tabla por modelo con el tiempo, la relación con la duración del audio (RTF) y, en GPU, la VRAM máxima. Se compara con la referencia de esta PC con CPU: `small` 0,30×, `large-v3-turbo` 0,80× en el audio de 73 s. El informe completo se guarda en `<carpeta>\benchmarks\`.
- Se puede volver a correr sola con `install.ps1 -Benchmark`.

### 5.8 Final

- Muestra el modo instalado, la URL, la API key (guardada también en `<carpeta>\api-key.txt`, con permisos solo para el usuario), el resumen de rendimiento y cómo iniciar, detener y desinstalar.
- Crea un acceso directo en el escritorio, "Audio2text", que abre `http://127.0.0.1:8000`. Docker Desktop arranca con Windows y los contenedores con `restart: unless-stopped`.

## 6. Pruebas

- **Pester (en esta PC, que no tiene GPU NVIDIA):**
  - **Detección del modo**, con datos simulados:
    - sin placas → CPU;
    - Intel/AMD → CPU;
    - NVIDIA con driver 560 → GPU;
    - NVIDIA con driver 531 → falta driver;
    - NVIDIA sin `nvidia-smi` → falta driver;
    - `-Mode Cpu` con NVIDIA → CPU;
    - `-Mode Gpu` sin NVIDIA → error;
    - menos de 6 GB de VRAM → GPU con aviso.
  - **Configuración por modo:** modelos, espacio requerido, `.env` y opciones del benchmark. Que se conserve la contraseña al reinstalar, y que al cambiar de modo solo cambien las claves del modo.
  - **Avance:** el cálculo del avance y del tiempo restante, y la lectura de los pasos de BuildKit.
  - **Carpeta:** las validaciones (de red, `Program Files`, no vacía, instalación anterior).
  - **Reanudación** a partir del estado.
- **`install.ps1 -DryRun`:** detecta el modo, corre las verificaciones y muestra el plan sin instalar nada. En esta PC tiene que elegir **CPU**, con el motivo.
- **pytest:** que existan los archivos y que el `.bat` apunte al `.ps1` en `master`.
- **Prueba real:** en la PC con GPU (modo GPU) y, si se puede, en una sin GPU (modo CPU). Si falla, el log tiene lo necesario para corregir.

## 7. Decisiones del constructor (mi criterio, se pueden cambiar)

- Carpeta de instalación: la elige el usuario (pedido explícito), con `C:\Audio2text` como sugerencia.
- Avance en la consola con `Write-Progress`, en vez de una ventana gráfica: es más simple y robusto, y el log queda limpio.
  Desde 2026-12-19 el avance se dibuja con secuencias ANSI (`Format-ScreenFrame` en `Progress.psm1` y `Show-Screen` en `Runner.psm1`), y el log se escribe aparte con todo el detalle. Con la salida redirigida o `A2T_PLANO=1` queda texto común.
- Driver mínimo 570: la imagen `worker-gpu` usa CUDA 12.8 (base `12.8.1-cudnn-runtime`) y torch `cu128`, que son los primeros con soporte para las RTX 50 (Blackwell, `sm_120`). Siguen sirviendo para las placas anteriores (Turing a Ada). Cambió el 11/12/2026, al ver que la PC de prueba tiene una RTX 5080 Laptop.
- Trabajos en `<carpeta>\data`: el compose monta `/data` desde `DATA_HOST_DIR` cuando está definida (si no, sigue el volumen `app_data`). La base de datos queda en el volumen `pg_data`, dentro del disco de WSL, porque Postgres no funciona bien sobre una carpeta de Windows. Leer y escribir en una carpeta de Windows desde el contenedor es algo más lento que en un volumen de Docker.
- **El driver de NVIDIA no se instala automáticamente** (acordado): el instalador abre la página oficial con el modelo copiado y vuelve a verificar. NVIDIA no ofrece un enlace estable que abra la búsqueda ya filtrada por modelo.
- Aviso de VRAM con menos de 6 GB, por `large-v3`.
- Modelos a medir: en GPU, `small`, `medium`, `large-v3-turbo` y `large-v3`; en CPU, `tiny`, `base`, `small` y `large-v3-turbo`, que son los mismos que se usan hoy.
