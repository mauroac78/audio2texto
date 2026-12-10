# Favoritos, Ideas clave e indicador de reproducción en verde — Diseño

Fecha: 2026-12-10 · Rama: `feature/favoritos-ideas-clave` · Tamaño: cambio chico/mediano

## Intención

Sumar tres funciones tomadas de capturas de referencia **sin rediseñar la interfaz actual**
(se mantienen textos, layout y estilos existentes: "Jobs", "Editor", etc.):

1. **Favoritos**: marcar grabaciones con una estrella y filtrarlas.
2. **Ideas clave**: ver los fragmentos más representativos de una transcripción y saltar al audio.
3. **Reproducción en verde**: el indicador de reproducción del menú izquierdo pasa de violeta a verde.

## Objetivos / No-objetivos

- Objetivos: las tres funciones, funcionando sin conexión, con trabajos ya existentes incluidos.
- No-objetivos: renombrar secciones o adoptar el estilo de las capturas.
- Agregado luego a pedido del usuario: tarjetas informativas "Resumen con IA" y "Audio-resumen"
  (solo texto "Próximamente", no interactivas) debajo de las ideas clave.
- Anti-objetivos: perder trabajos existentes al cambiar la base de datos; descargar modelos nuevos.

## Enfoques considerados (Ideas clave)

- **A) Extractivo local (elegido por el usuario)**: puntuar cada segmento por la frecuencia de sus
  palabras significativas en toda la grabación y mostrar los mejores en orden temporal. Sin
  dependencias, instantáneo, funciona en trabajos viejos.
- B) Mostrar todos los segmentos: trivial, pero ilegible en grabaciones largas.
- C) LLM local de resumen: varios GB, lento en CPU, descarga bloqueada por el proxy.

## Diseño

### 1. Favoritos (backend + frontend)

- **DB**: columna `jobs.is_favorite BOOLEAN NOT NULL DEFAULT false`.
  - SQLite existente: `init_db` agrega la columna con `ALTER TABLE ... ADD COLUMN` si falta
    (hoy `create_all` no altera tablas existentes). Sin pérdida de datos.
  - PostgreSQL: migración Alembic `0002_job_favorite`.
- **API**:
  - `JobSummary` (y por herencia `JobDetail`) incluye `is_favorite`.
  - `PATCH /api/v1/jobs/{id}/favorite` con `{"is_favorite": bool}` → devuelve `JobSummary`.
    Permitido en cualquier estado del trabajo; respeta el alcance por API key.
  - `GET /api/v1/jobs?favorite=true` filtra favoritos (combinable con `q`).
- **Frontend**:
  - Lista de Jobs: botón estrella al inicio de cada fila (contorno = no favorito, rellena ámbar =
    favorito); el clic no abre el editor. Actualización optimista con reversión si falla.
  - Filtro nuevo **"Favoritas ★"** entre "Todas" y "En curso".
  - Editor: estrella junto al título del archivo, mismo comportamiento.

### 2. Ideas clave (solo frontend)

- Función pura `web/src/lib/keyIdeas.ts`: `extractKeyIdeas(segments, opts) → KeyIdea[]`.
  - Tokeniza en minúsculas, sin acentos para comparar, descarta stopwords (lista español +
    inglés básica) y palabras de < 3 letras.
  - Puntaje de segmento = suma de frecuencias de sus términos / √(n.º de términos), para no
    favorecer solo a los segmentos largos. Segmentos con < 4 palabras se descartan.
  - Cantidad: `clamp(round(n_segmentos × 0.2), 3, 8)`; si hay ≤ 8 segmentos válidos, se muestran todos.
  - Resultado en orden temporal: `{ start, end, speaker, text }`.
  - Usa el texto original (no la traducción).
- **UI**: botón **"Ideas clave"** (ícono de foco) en la barra del editor, junto a "Voces". Al activarlo,
  el panel central muestra título, la línea "Fragmentos más representativos de la grabación. Hacé clic
  para escucharlos." y tarjetas con `mm:ss`, nombre del hablante (con su color) y texto. Clic en una
  tarjeta → salta el reproductor a `start` y reproduce. Volver a tocar el botón regresa a la transcripción.
  Estado vacío: "No hay suficiente texto para extraer ideas clave."

### 3. Indicador de reproducción en verde

- En `Sidebar.tsx`, las barras animadas del ítem "Editor" pasan de `indigo` a `emerald`
  (claro y oscuro). Sin otros cambios.

## Pruebas

- Backend: migración SQLite sobre una base sin la columna; `PATCH favorite`; filtro `favorite=true`;
  alcance por API key.
- Frontend (vitest): `extractKeyIdeas` (orden temporal, límites 3–8, stopwords, segmentos cortos, vacío).
- Verificación manual en la app corriendo.

## Decisiones tomadas por Claude (revisar)

- Favoritos en servidor (persisten entre navegadores) en vez de `localStorage`.
- Endpoint dedicado `/favorite` en vez de un `PATCH` genérico del trabajo.
- Ideas clave calculadas en el navegador (sin cambios de backend, sirve para trabajos existentes).
- Sin texto "Reproduciendo" en el menú: solo el cambio de color pedido.
