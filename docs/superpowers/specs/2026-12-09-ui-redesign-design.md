# Especificación de Rediseño UI — Audio2text (Editor Multipista, Dashboard de Jobs y Tema Claro/Oscuro)

- **Fecha:** 2026-12-09
- **Estado:** Aprobado en brainstorming — pendiente de revisión final de especificación
- **Alcance:** Rediseño integral de la aplicación web (`web/`) + extensiones aditivas livianas en backend (`backend/`) sin migración de base de datos ni dependencias externas nuevas.

---

## 1. Objetivos y No-Objetivos

### Objetivos
1. **Identidad visual y tema Claro/Oscuro:** Incorporar un isotipo/logo propio de **Audio2text** en el margen superior izquierdo, iniciar **por defecto en Modo Claro** (estética limpia de alto contraste) y ofrecer un botón de cambio inmediato a **Modo Oscuro** persistido en `localStorage`.
2. **Menú lateral adaptable:** Barra lateral izquierda con logo, botón primario **`+ Nueva transcripción`**, navegación entre **`Editor`** y **`Jobs`** (con contador de trabajos activos), estado/licencias, selector de tema y cierre de sesión; colapsable a tira de íconos dentro del Editor.
3. **Administrador de Jobs en filas (`Jobs`):** Vista tipo panel de cola y procesamiento donde cada trabajo se muestra en una tarjeta horizontal de ancho completo con archivo, duración, badges de configuración, métricas clave (`palabras`, `hablantes`, `tiempo/RTF`), fecha, estado, barra de progreso índigo y acciones rápidas (`Métricas`, `Cancelar`/`Reintentar`, `Eliminar`). Hacer clic en una fila abre el trabajo completo en el **Editor**.
4. **Editor de transcripción con karaoke y multipista por color de hablante (`Editor`):**
   - Texto central tipo documento agrupado por hablante, pintando las palabras reproducidas y la palabra activa con el **color asignado a cada hablante** y autodesplazamiento suave por zona segura.
   - Configuración personalizada de nombres de hablantes (en panel lateral dedicado o haciendo clic sobre el nombre del hablante en el texto/pista), reemplazando `SPEAKER_00` / `SPEAKER_01` en toda la interfaz y en las exportaciones.
   - Botonera inferior centrada (`Seguir texto`, velocidad `0.75x–2x`, `-5s`, botón circular `Play/Pausa`, `+5s`, reloj y `Zoom -/+`) y, debajo, una **línea de tiempo multipista en `<canvas>` con una fila separada por cada hablante**, bloques redondeados con vista previa de texto e **histograma real de amplitud del audio (`peaks.json`)** en el color de ese hablante.

### No-Objetivos
- No se agregan librerías pesadas de audio en npm (como `wavesurfer.js`) ni dependencias nuevas en Python.
- No se modifica el esquema SQL de `jobs` ni se requieren migraciones Alembic (toda la información de `JobSummary` ya existe en las columnas actuales de `Job`).
- No se alteran las políticas de seguridad (`X-API-Key`, CSP estricta `default-src 'self'`, `media-src 'self' blob:`) ni el funcionamiento offline de los motores ML.

---

## 2. Identidad de Marca, Sistema de Temas y Paleta por Hablante

### 2.1 Logo de Audio2text
Componente `BrandLogo.tsx` renderizado en SVG inline accesible:
- Cuadrado redondeado (`32×32 px`) con gradiente índigo-violeta (`#4F46E5` → `#7C3AED`) que contiene tres barras verticales de onda sonora a la izquierda transformándose en dos líneas horizontales de texto a la derecha.
- Acompañado del nombre **Audio2text** y subtítulo opcional de hardware (`cpu · int8`). Visible en el encabezado del menú lateral y en la pantalla de ingreso (`LoginView.tsx`).

### 2.2 Modo Claro (por defecto) y Modo Oscuro
- Configuración en `web/tailwind.config.js`: `darkMode: "class"`.
- Helper `web/src/lib/theme.ts`:
  - Clave de almacenamiento: `a2t_theme` (`"light"` | `"dark"`).
  - Valor inicial cuando no existe preferencia guardada: **`"light"`** (cumpliendo el requisito de colores claros por defecto).
  - Sincroniza la clase `dark` en `document.documentElement` (`<html>`).
- Tokens visuales principales:
  - **Claro:** fondo base `bg-slate-50` (`#F8FAFC`), superficies/tarjetas `bg-white` (`#FFFFFF`), bordes `border-slate-200` (`#E2E8F0`), texto primario `text-slate-900` (`#0F172A`), texto secundario `text-slate-500`, botón primario `bg-slate-900 text-white` (estilo botón `Export` negro de referencia), barras de progreso `bg-indigo-500`.
  - **Oscuro (`dark:`):** fondo base `dark:bg-slate-950`, superficies `dark:bg-slate-900`, bordes `dark:border-slate-800`, texto primario `dark:text-slate-100`, texto secundario `dark:text-slate-400`, botón primario `dark:bg-indigo-500 dark:text-white`.

### 2.3 Paleta determinística de colores por hablante (`web/src/lib/speakerColors.ts`)
Cada hablante (`SPEAKER_00`, `SPEAKER_01`, ...) recibe una paleta fija por índice (`0..5`, cíclica) con tokens coordinados para Modo Claro, Modo Oscuro y Canvas:

| Índice | Nombre | Dot / Borde Hex | Fondo Histograma Hex | Resaltado frase hablada (Claro / Oscuro) | Resaltado palabra activa (Claro / Oscuro) |
|---:|---|---|---|---|---|
| 0 | Coral / Rosa | `#F43F5E` | `#FDA4AF` | `bg-rose-100 text-slate-900` / `dark:bg-rose-500/20 dark:text-rose-100` | `bg-rose-300/90 text-slate-950` / `dark:bg-rose-400 dark:text-slate-950` |
| 1 | Índigo / Azul | `#6366F1` | `#A5B4FC` | `bg-indigo-100 text-slate-900` / `dark:bg-indigo-500/20 dark:text-indigo-100` | `bg-indigo-300/90 text-slate-950` / `dark:bg-indigo-400 dark:text-slate-950` |
| 2 | Esmeralda | `#10B981` | `#6EE7B7` | `bg-emerald-100 text-slate-900` / `dark:bg-emerald-500/20 dark:text-emerald-100` | `bg-emerald-300/90 text-slate-950` / `dark:bg-emerald-400 dark:text-slate-950` |
| 3 | Ámbar | `#F59E0B` | `#FCD34D` | `bg-amber-100 text-slate-900` / `dark:bg-amber-500/20 dark:text-amber-100` | `bg-amber-300/90 text-slate-950` / `dark:bg-amber-400 dark:text-slate-950` |
| 4 | Violeta | `#8B5CF6` | `#C4B5FD` | `bg-violet-100 text-slate-900` / `dark:bg-violet-500/20 dark:text-violet-100` | `bg-violet-300/90 text-slate-950` / `dark:bg-violet-400 dark:text-slate-950` |
| 5 | Cian | `#06B6D4` | `#67E8F9` | `bg-cyan-100 text-slate-900` / `dark:bg-cyan-500/20 dark:text-cyan-100` | `bg-cyan-300/90 text-slate-950` / `dark:bg-cyan-400 dark:text-slate-950` |

Cuando un trabajo **no tiene diarización** (`speaker === null`), utiliza una paleta neutra Índigo/Cielo consistente tanto en el karaoke del texto como en la pista única `"Audio"` del histograma.

---

## 3. Arquitectura de Navegación y Pantallas (`web/src/`)

### 3.1 Layout Principal (`App.tsx` + `Sidebar.tsx`)
Tres vistas principales controladas por estado en `App.tsx` (`activeView: "jobs" | "editor" | "upload"`):
- Vista inicial al ingresar: **`"jobs"`** si ya existen trabajos registrados (para ver de inmediato el panel histórico), o **`"upload"`** si todavía no hay ningún trabajo.
- **`Sidebar.tsx`** (`240 px` expandida; colapsable a `68 px` de solo íconos en `Editor`):
  - **Cabecera:** `BrandLogo` + botón de colapsar/expandir.
  - **Acción destacada:** tarjeta/botón **`+ Nueva transcripción`** (lleva a `"upload"`).
  - **Ítems de navegación:**
    - **`Editor`** (habilitado cuando hay un `selectedJobId`; muestra indicador si el audio está reproduciéndose).
    - **`Jobs`** (muestra badge numérico con jobs activos si los hay, o total).
  - **Pie de barra lateral:**
    - Botón **`Modo Claro / Modo Oscuro`** con ícono Sol/Luna.
    - Botón **`Licencias y Servidor`** (abre modal informativo con capacidades offline y tabla de licencias).
    - Botón **`Cerrar sesión`**.

### 3.2 Vista `+ Nueva transcripción` (`UploadPanel.tsx`)
- Mantiene toda la lógica probada de arrastrar/soltar, selección de modelo/idioma/diarización/traducción, opciones avanzadas, deduplicación por capas y subida por bloques reanudable (`uploadFileSmart`), rediseñada en contenedor centrado limpio compatible con Modo Claro y Modo Oscuro.
- Al crear un trabajo:
  - Si queda `completed` al instante (por reutilización exacta de caché), lo selecciona y abre directamente la vista **`Editor`**.
  - Si queda `queued` / `running`, selecciona el job y lleva a la vista **`Editor`** (donde se ve su progreso en vivo y pasa automáticamente al texto + audio apenas termina) o permite monitorear múltiples corridas en **`Jobs`**.

### 3.3 Vista Administrador de Jobs (`JobsDashboardView.tsx`)
Inspirada directamente en la referencia de tabla de trabajos en tarjetas horizontales:
- **Cabecera:** título **`Jobs`** + subtítulo `viendo X trabajos`, botón **`Actualizar`** y barra de **`Filtros`** (input de búsqueda por nombre de archivo + píldoras de estado: *Todos*, *En curso*, *Completados*, *Fallidos*, *Cancelados*).
- **Encabezado de columnas (desktop):** `ARCHIVO` · `CONFIGURACIÓN` · `MÉTRICAS` · `CREADO` · `ESTADO` · `PROGRESO` · `ACCIONES`.
- **Filas (tarjetas horizontales blancas / `dark:bg-slate-900` con borde suave y `hover:border-indigo-400`):**
  1. **Archivo:** ícono `▶`, `original_filename` truncado con tooltip, tipo (`audio`/`video`) y duración (`04:19`).
  2. **Configuración:** chips compactos (`modelo: small`, `idioma: es`, `hablantes` si tiene diarización, `→ en` si tiene traducción, `cpu·int8`).
  3. **Métricas:** palabras (`1.240 pal.`), hablantes (`2 habl.`, si aplica) y rendimiento (`18.4s · RTF 0.22`).
  4. **Creado:** fecha y hora local legible.
  5. **Estado:** texto semántico (`Completado`, `Procesando`, `En cola`, `Fallido`, `Cancelado`).
  6. **Progreso:** barra horizontal redondeada color índigo (`bg-indigo-500`, o ámbar/rojo en cancelado/fallido) + porcentaje (`100%` o `%` en tiempo real con *polling* automático cada 2 s mientras haya jobs activos).
  7. **Acciones (con `e.stopPropagation()`):** botones compactos `Métricas` (abre `MetricsModal`), `Cancelar` (si activo), `Reintentar` (si fallido/cancelado) y `Eliminar` (si terminal).
- **Interacción principal:** hacer clic en cualquier fila selecciona `job.id` y cambia a `activeView = "editor"`, recuperando su audio, histograma multipista, hablantes configurados y texto listo para karaoke.

### 3.4 Vista Editor (`TranscriptEditorView.tsx`)
Organizada en 3 zonas verticales fijas (ocupando `h-screen` sin perder de vista los controles de audio):

1. **Barra superior (`56 px`):**
   - Izquierda: botón volver a `Jobs` / colapsar sidebar, nombre del archivo, badge de idioma (`es · 98%`) y duración.
   - Centro: selector segmentado de modo de lectura: **`Documento`** (por defecto, bloques fluidos por hablante), **`Segmentos`** (lista virtualizada con tiempos inicio→fin) y **`Traducción`** (cuando exista traducción disponible).
   - Derecha:
     - Botón **`Hablantes`** (abre/cierra el panel lateral contextual izquierdo con contador de hablantes) + botón **`Buscar`**.
     - Botón **`Métricas`** (abre `MetricsModal`).
     - Botón primario oscuro **`Exportar ▾`** (`ExportMenu.tsx`): popover limpio con opciones de *Idioma a exportar (Original / Traducido)*, checkbox *Incluir nombres de hablantes*, descarga `.TXT`, `.SRT`, `.VTT`, `.JSON` y acción `Copiar texto`.

2. **Cuerpo central flexible (`flex-1 min-h-0` con panel lateral colapsable + documento central):**
   - **Panel contextual izquierdo (`SpeakerDrawer.tsx`, `280 px`, colapsable):**
     - Sección **Hablantes:** muestra cada hablante con su círculo de color, tiempo hablado (`%`), input editable para asignar su nombre real (`placeholder="Ej: Ana, Entrevistador..."`, `maxLength=80`) y botón **`Guardar nombres`** que invoca `PATCH /api/v1/jobs/{id}/speakers`.
     - Sección **Buscar en transcripción:** input de búsqueda instantánea con contador de resultados.
   - **Área central del texto (scroll independiente con autodesplazamiento por zona segura `15%–72%`):**
     - En modo **`Documento`**: agrupa intervenciones consecutivas del mismo hablante. En el margen de cada bloque muestra el círculo de color del hablante, su **nombre personalizado** (hacer clic en el nombre abre directamente el panel `Hablantes` enfocando su input para renombrarlo rápido) y el timestamp inicial clicable (`00:37`).
     - **Pintado karaoke por color de hablante:**
       - Dentro del bloque/segmento que se está reproduciendo actualmente, las palabras ya pronunciadas reciben el resaltado pastel suave del color de ese hablante (igual al efecto marcador de la referencia) y la **palabra activa actual** recibe el resaltado intenso del color de ese hablante.
       - Los bloques ya pasados o futuros mantienen tipografía limpia de alta legibilidad para no saturar visualmente páginas largas.
       - Hacer clic en cualquier palabra posiciona el audio en `word.start` e inicia la reproducción.
     - Si el trabajo aún está en `queued` / `running`, el área central muestra una tarjeta limpia de progreso en vivo con etapa actual y porcentaje, cargando automáticamente el texto, audio y `peaks.json` al pasar a `completed`.

3. **Panel inferior de transporte + Multipista por hablante (`AudioTransportAndTimeline.tsx`):**
   - **Botonera superior centrada (`48 px`):**
     - Izquierda: toggle **`Seguir texto`** (`ON/OFF`).
     - Centro: selector de velocidad (`0.75x`, `1.0x`, `1.25x`, `1.5x`, `2.0x`), botón **`⏮ -5s`**, botón circular principal **`▶ / ⏸`**, botón **`+5s ⏭`**, indicador `0:37 / 4:19`.
     - Derecha: control de **Zoom temporal** (`-` slider `1x..8x` `+`) para ampliar conversaciones largas.
   - **Línea de tiempo multipista (`MultiTrackTimeline.tsx`, altura adaptable hasta `190 px` con scroll vertical suave si hay > 3 hablantes):**
     - Columna izquierda fija (`140 px`): cabecera vacía sobre la regla, y debajo una celda por cada hablante con su punto de color, nombre personalizado (clicable para renombrar) y duración hablada. (Si no hay diarización: una sola fila `"Audio"`).
     - Carril horizontal sincronizado con el zoom y el `currentTime`:
       - **Regla superior (`24 px`):** marcas de tiempo dinámicas según nivel de zoom (`1s`, `5s`, `10s`, `30s`, `60s`) y marcador oscuro del cabezal actual (`0:37`) con línea vertical continua que cruza todas las pistas.
       - **Filas por hablante (`42 px` cada una):** dibuja en `<canvas>` (con soporte HiDPI `devicePixelRatio`) cada bloque/intervención perteneciente a ese hablante como una cápsula redondeada con borde de su color, fragmento inicial del texto en la parte superior de la cápsula y **barras verticales de histograma de amplitud reales** tomadas de `peaks.json` en el intervalo `[seg.start, seg.end]`, coloreadas con mayor intensidad en la parte ya reproducida y tono suave en la parte pendiente.
       - Hacer clic o arrastrar el mouse sobre la regla o cualquier pista ejecuta *seek* inmediato en el `<audio>`. Mientras se reproduce con `Seguir texto: ON`, el scroll horizontal de la línea de tiempo acompaña suavemente al cabezal cuando llega al `80%` del ancho visible.

---

## 4. Extensiones Aditivas en Backend (`Enfoque C`)

### 4.1 Cálculo y caché de picos de onda (`backend/app/pipeline/peaks.py`)
- Función `compute_audio_peaks(media_path: Path, peaks_per_second: int = 25, max_peaks: int = 18000) -> dict[str, Any]`:
  - Adapta `effective_pps` si el audio es muy largo para no superar `max_peaks` puntos (~18.000 floats para 2+ horas ≈ ~110 KB de JSON).
  - Ejecuta `ffmpeg -nostdin -v error -i <media_path> -ac 1 -ar 8000 -f s16le -` leyendo `stdout` por bloques de `65536` bytes con `array('h')` de la librería estándar (consumo de RAM < 2 MB sin importar si el audio dura 3 minutos o 4 horas).
  - Calcula el pico máximo absoluto por ventana (`samples_per_peak = 8000 / effective_pps`), normaliza contra el percentil/máximo global a `[0.0, 1.0]` redondeado a 3 decimales y devuelve:
    ```json
    {
      "version": 1,
      "peaks_per_second": 25.0,
      "duration_seconds": 73.32,
      "peaks": [0.04, 0.31, 0.78, 0.52]
    }
    ```
- `write_peaks_json` / `read_peaks_json`: escritura atómica vía `.tmp` + `os.replace`.
- `StorageService.job_peaks_path(job_id)` → `DATA_DIR/jobs/{job_id}/peaks.json`.

### 4.2 Integración en Worker, Deduplicación y API REST
1. **`backend/app/worker/child.py`**: cuando `keep_playback_audio` genera `playback.opus` desde `work_wav`, genera también `peaks.json` en el directorio del job (si falla la generación de picos por cualquier motivo no fatal, nunca hace fallar la transcripción).
2. **`backend/app/services/dedup.py` y `backend/app/worker/supervisor.py`**: `copy_playback_if_available` copia también `peaks.json` del job origen al job nuevo si existe.
3. **`GET /api/v1/jobs/{job_id}/peaks` (`backend/app/api/routes/jobs.py`)**:
   - Requiere `X-API-Key` y verifica pertenencia con `get_job_or_404`.
   - Si `peaks.json` ya existe en disco, lo devuelve directamente (`200 OK`).
   - Si no existe `peaks.json`, verifica si existe `job.playback_relpath` en disco:
     - Si existe `playback.opus`, calcula `compute_audio_peaks(pb_path)`, guarda `peaks.json` atómicamente para futuras visitas y lo devuelve (`200 OK`).
     - Si el job no tiene audio de reproducción conservado, responde `404 NOT_FOUND` (el frontend oculta el reproductor/multipista y muestra el aviso informativo).
4. **Enriquecimiento de `JobSummary` (`backend/app/api/schemas.py` y `backend/app/services/jobs.py`)**:
   - Campos opcionales adicionales en `JobSummary` (retrocompatibles):
     - `duration_seconds: float | None = None`
     - `has_playback: bool = False`
     - `word_count: int | None = None`
     - `speaker_count: int | None = None`
     - `rtf: float | None = None`
     - `processing_seconds: float | None = None`
   - Calculados en `job_to_summary(job)` leyendo directamente `job.duration_seconds`, `bool(job.playback_relpath)` y `job.metrics` (`word_count`, `speaker_count`, `rtf` y suma de `stage_seconds`), sin abrir `result.json` ni hacer consultas SQL adicionales.

---

## 5. Manejo de Errores y Casos Borde

- **Jobs antiguos sin `playback.opus` (`has_playback === false`):** el Editor muestra el documento completo, buscador, métricas, renombrado de hablantes y exportaciones con normalidad, ocultando la barra multipista inferior y mostrando un aviso discreto.
- **Jobs sin diarización (`speakers.length === 0`):** el botón `Hablantes` indica *"Sin diarización en esta corrida"*, el texto usa resaltado karaoke en color índigo suave y la línea de tiempo multipista renderiza una única fila `"Audio"` con el histograma completo.
- **Audios con muchos hablantes (4 a 10 hablantes):** la paleta cicla entre los 6 esquemas cromáticos y el área de filas del multipista limita su altura máxima (`max-h-[190px]`) con scroll vertical interno mientras la regla superior permanece fija.
- **Fallo transitorio al cargar `peaks.json`:** si el audio está disponible pero `/peaks` falla, el reproductor funciona igual y las cápsulas de cada hablante muestran una barra/onda uniforme de respaldo sin bloquear la reproducción.

---

## 6. Estrategia de Pruebas y Verificación

1. **Backend (`pytest`):**
   - Test unitario `backend/tests/unit/test_peaks.py`: valida `compute_audio_peaks` sobre un WAV sintético con tramos de silencio y tono (verifica normalización `[0..1]`, cantidad de muestras acorde a duración y escritura atómica).
   - Test de integración en `backend/tests/integration/test_speaker_names_and_playback.py`:
     - Verifica que un job nuevo genera `peaks.json` y `GET /api/v1/jobs/{id}/peaks` responde `200` con picos válidos.
     - Verifica generación bajo demanda: al borrar `peaks.json` dejando `playback.opus`, `GET /api/v1/jobs/{id}/peaks` lo regenera y persiste en disco.
     - Verifica que `GET /api/v1/jobs` devuelve `duration_seconds`, `word_count`, `speaker_count`, `rtf`, `processing_seconds` y `has_playback` en `JobSummary`.
2. **Frontend (`Vitest` + `tsc -b && vite build`):**
   - `web/src/lib/__tests__/theme.test.ts`: verifica que el tema por defecto es `"light"`, alternancia a `"dark"` y sincronización con `localStorage` / clase `dark`.
   - `web/src/lib/__tests__/speakerColors.test.ts`: verifica asignación determinística de colores por `SPEAKER_XX`, fallback sin hablante y contraste de tokens Claro/Oscuro.
   - `web/src/lib/__tests__/timeline.test.ts`: verifica conversión tiempo↔píxeles con zoom, recorte de índices de `peaks` para un segmento `[start, end]` y cálculo de marcas de la regla temporal.
   - Compilación completa de TypeScript + Vite hacia `web/dist` sin errores.
