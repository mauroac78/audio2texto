# Diseño — Usuario administrador y publicación en Modal

Fecha: 2026-12-17 · Estado: propuesto

## 1. Intención

Usar Audio2text desde cualquier lugar y compartirla con otras personas, con GPU, pagando solo por lo que se procesa. Cada persona ve **solo sus trabajos**. Un **administrador** ve los de todos y controla el procesamiento.

Son dos partes independientes, en este orden:
- **Parte 1 — Administrador y trabajos privados.** Sirve también en la instalación local y en la de Docker, y se prueba sin gastar en la nube.
- **Parte 2 — Modal.** Necesita la parte 1, porque publicar sin ella dejaría los trabajos de todos a la vista de todos.

## 2. Objetivos, no objetivos y antiobjetivos

**Objetivos**
- Dos roles: usuario y administrador, cada uno con su API key.
- El administrador ve, pausa, reanuda, cancela, reintenta y borra los trabajos de cualquiera, y puede pausar toda la cola.
- El administrador crea y anula las claves desde la app.
- La web funciona en Modal y la GPU se enciende solo cuando hay trabajo.
- Un tope de GPU simultáneas que limite el gasto.

**No objetivos**
- Usuarios con correo y contraseña, o ingreso con Google o Microsoft: se sigue entrando con API key.
- Compartir un trabajo puntual entre dos usuarios.
- Cuotas de horas por persona.
- Mover a la nube los trabajos que ya están en esta PC.

**Antiobjetivos**
- Que un usuario pueda ver, adivinar o modificar un trabajo ajeno por cualquier ruta de la API.
- GPU encendida sin procesar nada.
- Un botón "Pausar" que parezca conservar el avance y no lo haga.
- Claves o contraseñas en el repositorio, que es público.

## 3. Cómo funciona hoy

- Toda clave activa ve todos los trabajos. `SCOPE_JOBS_BY_KEY=true` ya limita cada clave a los suyos, pero está apagado y no contempla un administrador.
- Existen cancelar, reintentar (solo fallidos o cancelados) y borrar. No existe pausar.
- Cada trabajo corre en un proceso propio que se termina al cancelar. No se guardan avances intermedios: retomar es empezar de nuevo.
- `WorkerSupervisor.process_one()` toma un trabajo, lo procesa y termina.
- La app ya es compatible con Postgres (Alembic) y SQLite.

## 4. Enfoques considerados

**Pausar un trabajo que ya está procesando**

| Enfoque | A favor | En contra |
|---|---|---|
| **A. Detenerlo y dejarlo en pausa; al reanudar empieza de nuevo** ✅ propuesto | Libera la GPU al instante; usa lo que ya existe | Se pierde lo procesado |
| B. Congelar el proceso | Conserva el avance | La GPU sigue encendida y se sigue pagando; se pierde si Modal apaga el contenedor |
| C. Guardar avances parciales | Conserva el avance y libera la GPU | Cambio grande en transcripción y diarización |

**Dónde corre la app en Modal**

| Enfoque | A favor | En contra |
|---|---|---|
| A. Todo en un contenedor con GPU | Pocos cambios | GPU encendida mientras se usa la web; un trabajo se corta si el contenedor se apaga |
| **B. Web en CPU y GPU por trabajo** ✅ elegido | Se paga GPU solo al procesar; se puede cerrar la página | Postgres externo y sincronización de archivos |

## 5. Parte 1 — Administrador y trabajos privados

### 5.1 Datos
- `api_keys.role`: `user` (por defecto) o `admin`.
- `jobs.is_paused`: verdadero o falso. No es un estado nuevo: un trabajo pausado es uno en cola que nadie puede tomar.
- `app_settings` (clave y valor): guarda `queue_paused`.
- Migración 0004 de Alembic **y** su equivalente para SQLite en `_add_missing_sqlite_columns`, con un test que compare las columnas del modelo contra una base anterior. Sin eso se repite el error de `edited_segments` de la 0.5.1.

### 5.2 Permisos

| Acción | Usuario | Administrador |
|---|---|---|
| Ver, escuchar, editar y exportar | Los suyos | Todos |
| Pausar, reanudar, cancelar, reintentar y borrar | Los suyos | Todos |
| Pausar y reanudar toda la cola | No | Sí |
| Ver, crear y anular claves | No | Sí |

- La regla se aplica en un solo lugar (`get_job_or_404` y `list_jobs`). Un trabajo ajeno responde 404, no 403, para no revelar que existe.
- La detección de archivos repetidos sigue limitada a los trabajos propios, también para el administrador.
- Con `SCOPE_JOBS_BY_KEY=false` los trabajos siguen a la vista de todos, como hoy, pero la cola y las claves son solo del administrador.
- No se puede anular la última clave de administrador activa.

### 5.3 Primera clave de administrador
- Por consola: `app.cli keys create --label nombre --admin`, y `keys set-role <id> admin` para una existente.
- En una base vacía, la clave inicial se crea como administrador.
- Las claves actuales quedan como usuario. Los trabajos creados con una clave ya anulada los ve solo el administrador.

### 5.4 Acciones
- **Pausar en cola:** el trabajo conserva su lugar y no se procesa hasta reanudarlo.
- **Pausar en proceso:** pide confirmación con el texto "Se detiene ahora. Al reanudar se conservan las etapas ya terminadas y se rehace la que estaba en curso." (hasta la 0.6.0 empezaba de nuevo desde el principio). El trabajo vuelve a la cola, pausado. La pausa no cuenta como intento fallido.
- **Reanudar:** vuelve a la cola según su fecha original.
- **Pausar toda la cola:** no se toman trabajos nuevos; los que están en proceso terminan. Todos ven el aviso "El procesamiento está en pausa".
- El archivo original se conserva mientras el trabajo esté pausado.

### 5.5 Pantallas
- **Trabajos (administrador):** filtro "Míos / Todos", columna con el nombre de la clave dueña y botón para pausar la cola.
- **Trabajos (todos):** Pausar y Reanudar junto a Cancelar.
- **Usuarios (solo administrador):** lista de claves con nombre, rol, último uso y estado; crear (la clave se muestra una sola vez) y anular, con confirmación.

## 6. Parte 2 — Modal

### 6.1 Componentes (`modal_app.py`)
- **Web:** contenedor de CPU con la app FastAPI y la interfaz. Como máximo uno, porque el límite de pedidos por minuto se lleva en memoria. `EMBEDDED_WORKER=false`. Se apaga sin uso.
- **GPU:** función con `max_containers=1` por defecto, que toma trabajos con `process_one()` hasta vaciar la cola y termina. GPU configurable; L4 por defecto.
- **Revisión periódica:** recupera trabajos interrumpidos y enciende la GPU si quedó algo en cola.
- **Modelos:** función que se corre una vez y los descarga a un Volume propio, que la GPU usa en solo lectura.
- **Base de datos:** Postgres externo. Las migraciones corren al publicar, no en cada arranque.

### 6.2 Encender la GPU
- Una interfaz `JobDispatcher.notify()` se llama después de guardar todo cambio que deje un trabajo listo: subida, reintento, reanudación del trabajo o de la cola y trabajo desbloqueado por otro.
- En local y en Docker no hace nada, porque el worker ya consulta la cola. En Modal lanza la función de GPU.
- Llamarla de más es inofensivo: si no hay trabajos, termina.

### 6.3 Archivos
- Entradas y resultados van a un Volume. Los cambios de un contenedor se ven en otro solo después de `commit()` y `reload()`, y no hay bloqueo de archivos.
- Regla: **un solo escritor por archivo a la vez.** La web escribe la entrada antes de encolar; la GPU escribe el resultado antes de marcarlo completo; después solo escribe la web (ediciones).
- Orden obligatorio: primero `commit()` de los archivos y después el cambio de estado en la base.
- **Riesgo principal, se prueba primero:** `reload()` falla si hay archivos abiertos, y durante la recarga el Volume se ve vacío. Con alguien reproduciendo audio, eso afectaría a todos. Se compara con leer los resultados por la API del Volume hacia una copia local de la web. Si ninguna de las dos es confiable, se usa almacenamiento de objetos compatible con S3.
- **Resultado (prueba del 18/12):** el riesgo se confirmó en Volumes v1 y v2. La web no monta el Volume: usa la API con una copia local. Detalle en `docs/superpowers/plans/2026-12-18-modal.md`.

### 6.4 Seguridad y gasto
- `SCOPE_JOBS_BY_KEY=true` y límite de pedidos activado, fijos en `modal_app.py`.
- Base de datos, token de Hugging Face y clave inicial van como Secrets de Modal.
- Tope de GPU simultáneas, tiempo máximo por trabajo y un límite de gasto en la cuenta de Modal, que configura el dueño.
- Borrar un trabajo también borra sus archivos del Volume.
- La pantalla de ingreso avisa que los audios se procesan en servidores de Modal y que el administrador puede ver los trabajos.

### 6.5 A confirmar en la prueba inicial
- Duración máxima de una función, para audios de varias horas.
- Subidas grandes en partes a través de la web de Modal.
- Que el reproductor pueda adelantar audios largos.
- Instalar y publicar desde esta PC, que tiene proxy corporativo. Alternativa: publicar desde GitHub Actions.

## 6b. Parte 3 — Monitoreo con Prometheus y Grafana

Opcional e independiente de Modal. Se hace después de la parte 1. Es para **ver y avisar**: pausar, cancelar y anular claves se hace desde la app (§5).

### Qué se mide
- **API:** pedidos por ruta, código de respuesta y duración; rechazos por clave inválida y por límite de pedidos.
- **Procesamiento:** trabajos por estado, espera en cola, duración por etapa, velocidad (RTF) por modelo, fallas por código de error.
- **Worker:** último latido, memoria, uso de GPU y VRAM; espacio libre en disco.
- **Nunca** van a las métricas nombres de archivo, texto transcripto, ids de trabajo ni claves. La ruta se registra como plantilla (`/jobs/{job_id}`), para no crear una serie por trabajo.

### Instalación con Docker
- La API expone `/metrics`, protegido con un token propio (`METRICS_TOKEN`); sin token configurado, la ruta no existe.
- El worker es otro proceso: los datos de trabajos salen de la base, y los de GPU y memoria, de un puerto interno del worker.
- Perfil `monitoring` de `docker-compose.yml` con Prometheus y Grafana, solo en `127.0.0.1`, con un tablero ya armado y versionado. La contraseña de Grafana se genera, no queda la de fábrica.

### En Modal
- Prometheus consulta la app cada pocos segundos. Eso mantendría la web siempre encendida, y la función de GPU vive poco para ser consultada.
- Por eso Grafana (por ejemplo, Grafana Cloud) lee los trabajos **directo de Postgres**, con un usuario de solo lectura limitado a una vista sin nombres de archivo ni texto. Las métricas de la API y de la GPU se **envían** desde la app al terminar cada trabajo y periódicamente mientras está encendida.
- El gasto se ve en el panel de Modal; en Grafana se muestra una estimación por segundos de GPU.

### Alertas iniciales
Trabajo en cola por más de 15 minutos, más de 3 fallas en una hora, worker sin latido con trabajos en cola, disco con menos de 5 GB y muchos intentos con clave inválida.

### Pruebas
`/metrics` sin token o con uno incorrecto responde 404; ningún nombre de archivo ni id aparece en la salida; las reglas y el tablero son válidos; apagado, no cambia el comportamiento de la app.

## 7. Pruebas

- **Permisos:** para cada ruta que recibe un trabajo, incluidas audio, imágenes y exportar: dueño sí, otro usuario 404, administrador sí. El test recorre las rutas registradas, así una ruta nueva sin control falla.
- **Pausa:** en cola, en proceso, con toda la cola en pausa, y pausar justo cuando el trabajo termina (gana "completado").
- **Bases anteriores:** SQLite de versiones previas y migraciones de Postgres, conservando trabajos y claves.
- **Claves:** un usuario no puede crear ni anular; no se anula la última de administrador.
- **Modal, con un gasto chico:** un trabajo completo, dos usuarios a la vez, cancelar, cerrar la página a mitad de proceso, y comprobar que la GPU se apaga.

## 8. Decisiones del constructor (mi criterio, se pueden cambiar)

- Los usuarios también pueden pausar y reanudar sus propios trabajos.
- El administrador puede editar las transcripciones ajenas, no solo leerlas.
- La gestión de claves desde la app no se pidió explícitamente; se incluye para no depender de la consola en Modal.
- Una GPU a la vez por defecto: si dos personas suben archivos juntas, la segunda espera.
- L4 por defecto: 24 GB de VRAM alcanzan para `large-v3` con identificación de hablantes.
