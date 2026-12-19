# Audio2text en Modal — Guía de publicación

Para que varias personas usen Audio2text por internet sin dejar una PC prendida. La web y la GPU corren en [Modal](https://modal.com) y la base de datos en [Neon](https://neon.com) (PostgreSQL). Las dos se apagan sin uso.

**Las grabaciones salen de tu PC:** se suben y se procesan en servidores de Modal, en Estados Unidos, y los textos quedan ahí. La pantalla de ingreso lo avisa. Si eso no es aceptable para tus grabaciones, usá la [instalación con Docker](deployment.md).

## 1. Cómo funciona

| Parte | Qué hace | Cuándo está prendida |
|---|---|---|
| `web` | La página y la API, en CPU | Cuando alguien la usa; se apaga a los 15 minutos. Vuelve sola en unos 7 segundos |
| `process_queue` | Transcribe, separa voces y traduce. Hasta dos trabajos a la vez, cada uno en su GPU L4 | Se prende sola al haber trabajos y se apaga unos 2 minutos después del último |
| `check_queue` | Retoma lo que quedó cortado, aplica la retención y prende la GPU si hace falta | Un momento cada 30 minutos |
| Volume `a2t-datos` | Los archivos de los trabajos | Siempre guardado |
| Volume `a2t-modelos` | Los modelos descargados | Siempre guardado |
| Neon | Usuarios, trabajos, cola y el texto de las transcripciones, para buscar en ellas | Se prende con cada consulta |

Todo está definido en [docker/modal/modal_app.py](../docker/modal/modal_app.py).

## 2. Qué necesitás

- Una cuenta de **Modal con tarjeta cargada**: sin tarjeta no deja usar GPU. Revisá el **límite de gasto** en la configuración de la cuenta antes de compartir la app.
- Una cuenta de **Neon**; alcanza con el plan gratis. Creá un proyecto en **AWS US East 1**, cerca de Modal.
- Una cuenta de **Hugging Face**, con las condiciones de [pyannote community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) aceptadas y un token de lectura.
- En la PC desde la que publicás: este repositorio, Python 3.11 y Node.js.

Los comandos de esta guía son de PowerShell y se corren desde la raíz del repositorio.

## 3. Primera publicación

**1. Instalá el cliente de Modal e ingresá a tu cuenta** (abre el navegador):

```powershell
python -m pip install modal
python -m modal setup
```

En Windows, corré esto en cada ventana nueva de PowerShell antes de usar Modal; sin esto, la salida puede fallar por los acentos:

```powershell
$env:PYTHONUTF8 = '1'
```

**2. Generá la clave del administrador.** Queda copiada en el portapapeles, sin mostrarse. Guardala en tu gestor de contraseñas: es la que vas a usar para entrar.

```powershell
python -c "import secrets; print('a2t_' + secrets.token_urlsafe(32), end='')" | Set-Clipboard
```

**3. Creá el Secret** en la página de Modal: **Secrets → Create new secret → Custom**, con el nombre `a2t-secretos` y estas claves:

| Clave | Valor |
|---|---|
| `DATABASE_URL` | La cadena de conexión de Neon con *connection pooling* activado (el servidor lleva `-pooler`) |
| `DATABASE_URL_DIRECT` | La misma cadena sin `-pooler`; todo lo demás queda igual |
| `HF_TOKEN` | El token de Hugging Face |
| `BOOTSTRAP_API_KEY` | La clave del paso 2 |
| `DEEPSEEK_API_KEY` | Opcional: tu clave de [DeepSeek](https://platform.deepseek.com/api_keys), para los [resúmenes](#6-resúmenes-con-deepseek-opcional) |

Estos valores van solo ahí: nunca en el repositorio, en un chat ni en un comando.

**4. Compilá la web y revisá el Secret.** La revisión no muestra ningún valor; dice qué falta y si la base responde:

```powershell
npm --prefix web ci
npm --prefix web run build
python -m modal run docker/modal/modal_app.py::check_secret
```

**5. Descargá los modelos** (una sola vez; es el paso más largo):

```powershell
python -m modal run docker/modal/modal_app.py::download_models
```

**6. Creá las tablas y publicá:**

```powershell
python -m modal run docker/modal/modal_app.py::migrate
python -m modal deploy docker/modal/modal_app.py
```

Al terminar muestra la dirección de la app, que termina en `.modal.run`. Entrá con la clave del paso 2.

## 4. Dar acceso a otras personas

En **Usuarios**, creá una clave para cada persona y pasásela por un medio privado. Se muestra una sola vez. Cada persona ve solo sus trabajos; un administrador ve los de todos. Si alguien pierde su clave, generale una nueva desde el mismo lugar: conserva sus trabajos.

Cualquiera que tenga la dirección llega a la pantalla de ingreso, pero sin una clave no entra.

## 5. Actualizar

El actualizador de Windows es solo para la instalación con Docker. En Modal se publica desde el repositorio, preferentemente sin trabajos en proceso ni subidas en curso:

```powershell
git checkout master
git pull
npm --prefix web ci
npm --prefix web run build
python -m modal run docker/modal/modal_app.py::migrate
python -m modal deploy docker/modal/modal_app.py
```

Si la versión nueva agrega modelos (lo dice el [registro de cambios](../CHANGELOG.md)), corré antes `download_models`. «Acerca de» muestra la versión publicada.

Para volver a una versión anterior que no tenga migraciones de por medio, hacé `git checkout vX.Y.Z`, compilá la web y publicá. La 0.7.0 es la primera que se puede publicar en Modal.

## 6. Resúmenes con DeepSeek (opcional)

Con una clave de DeepSeek, cada transcripción terminada tiene un botón **Resumen**: un párrafo, los puntos principales con su minuto y lo que se le pida en un cuadro (viene con las tareas y los acuerdos). No hace falta crear nada más en Modal.

1. Creá una clave en [platform.deepseek.com](https://platform.deepseek.com/api_keys) y cargale saldo a esa cuenta.
2. En Modal, abrí **Secrets → a2t-secretos → Edit** y agregá `DEEPSEEK_API_KEY` con esa clave. No toques las demás.
3. Publicá de nuevo: `python -m modal deploy docker/modal/modal_app.py`.

Qué tener en cuenta:

- Al tocar «Resumir» se manda a DeepSeek **el texto** de esa transcripción, con los nombres de los hablantes, y lo que se pidió. El audio y el nombre del archivo no se mandan. Si nadie lo toca, no se manda nada.
- Lo paga tu cuenta de DeepSeek, también cuando lo usa otra persona con su clave de Audio2text. El resumen queda guardado: volver a abrirlo no cuesta nada.
- Para apagarlo, borrá `DEEPSEEK_API_KEY` del Secret y publicá de nuevo.
- Para usar otro servicio compatible con OpenAI, agregá también `SUMMARY_BASE_URL` y `SUMMARY_MODEL`.

## 7. Costos y tiempos

Se paga a Modal por el tiempo que están prendidas la GPU y la web. Los precios están en [modal.com/pricing](https://modal.com/pricing). Como referencia, la primera tanda de pruebas (18/12/2026), con un audio de 1 hora y varios cortos, costó alrededor de **USD 0,12**.

| Medido en Modal con audio generado | Tiempo |
|---|---|
| 1 hora de audio, con separación de voces | 3 min 26 s |
| 1 hora de audio traducida al inglés con Hy-MT3, sin separar voces | 3 min 48 s |
| 3 horas de audio, con separación de voces (antes de acortar el paso final) | 13 min 56 s |
| Subir 43 MB | 20 s |

**Dos audios a la vez.** Si llegan dos trabajos juntos, Modal prende dos GPU; el tercero espera. Cada audio cuesta casi lo mismo que de a uno, porque se paga por el tiempo que cada GPU está prendida, pero el gasto máximo por hora se duplica. Para cambiarlo, editá `MAX_GPUS` en [modal_app.py](../docker/modal/modal_app.py) y publicá de nuevo; con `1` vuelve a procesar de a uno.

La revisión de cada 30 minutos despierta la base unos 5 minutos: son unas 4 horas por día, pensadas para entrar en el plan gratis de Neon.

## 8. Si algo falla

| Qué pasa | Qué hacer |
|---|---|
| «Falta la interfaz compilada» al publicar | Corré `npm --prefix web run build` |
| La primera visita tarda unos segundos | Es normal: la web estaba apagada |
| Un trabajo queda en cola | Fijate en la app si el procesamiento está pausado. Si no, la revisión periódica prende la GPU en menos de 30 minutos |
| La GPU se cortó a mitad de un trabajo | Sigue sola en alrededor de un minuto, desde la última etapa terminada |
| La subida es lenta | La red puede estar bloqueando los WebSockets; en ese caso sube trozo por trozo, a unos 0,3 MB/s |
| No entra nadie o la base no responde | Corré `check_secret` y mirá los registros |

Ver los registros:

```powershell
python -m modal app logs audio2text
```

## 9. Apagar la app

Este comando la saca de internet. Los archivos, los modelos y la base quedan guardados, y se vuelve a publicar con `modal deploy`:

```powershell
python -m modal app stop audio2text
```

Para borrar todo, eliminá además los Volumes `a2t-datos` y `a2t-modelos`, el Secret `a2t-secretos` y el proyecto de Neon. Eso no se puede deshacer.

## 10. Cuidados

- **Un solo contenedor web** (`max_containers=1`): el límite de pedidos y las subidas en paralelo se llevan en memoria. No lo subas.
- **`TRUST_PROXY_HEADERS` queda en `false`:** Modal ya entrega la IP real de cada persona. Activarlo permitiría falsificarla.
- **No hay copia de seguridad automática** de los archivos ni de la base. Exportá lo que no quieras perder.
- El porqué de cada decisión y todas las mediciones están en el [plan de Modal](superpowers/plans/2026-12-18-modal.md).
