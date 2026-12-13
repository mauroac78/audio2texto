# Actualizador de Audio2text — diseño

Fecha: 2026-12-13 · Estado: propuesta, pendiente de confirmar las decisiones de la sección 4.

## 1. Objetivo

Actualizar una instalación de Audio2text a una versión publicada con un doble clic, sin perder datos y con una vuelta atrás que funcione sola si algo falla.

Hoy cada actualización es manual: respaldar la base, copiar el código, reconstruir las imágenes, levantar y verificar. Solo se hace con ayuda, y si falla a mitad de camino no hay una forma simple de volver.

Es el criterio que falta para la 1.0: que instalar y actualizar sean un procedimiento probado.

## 2. Lo que hay hoy

El instalador ya tiene una forma rudimentaria de actualizar. Si se vuelve a ejecutar sobre una instalación terminada, pregunta «¿Actualizarlo (bajar el código de nuevo, reconstruir y volver a medir)?» y repite las etapas 5 a 9. Tiene estos problemas:

| Problema | Consecuencia |
|---|---|
| Baja una **rama** (`refs/heads/<Ref>`), no una versión. | No hay forma de saber ni de elegir qué versión se instala. |
| La rama queda guardada en `install-state.json`, y en esta instalación es `feat/instalador-windows`, que ya fue borrada. | **Hoy la opción «Actualizar» falla con un 404** al bajar el código. |
| No respalda la base de datos. | Si una migración sale mal, no hay copia de la base. |
| Borra `app\` antes de poner el código nuevo. | No queda el código anterior para volver atrás. |
| Las imágenes nuevas reemplazan a las anteriores con el mismo nombre. | Tampoco quedan las imágenes anteriores. |
| No mira si hay transcripciones procesándose. | Reiniciar el worker corta un trabajo en curso. |
| Vuelve a correr la prueba de rendimiento. | Suma varios minutos sin necesidad. |
| No sabe qué versión está instalada. | No puede decir «ya tenés la última» ni mostrar qué cambia. |

Lo que sí sirve y se reutiliza:

- La descarga con progreso (`Invoke-Download`).
- La conservación del `.env` (`Merge-DockerEnv`).
- La construcción con reintento (`Invoke-StageBuild`).
- El arranque y la espera de salud (`Invoke-StageStartApp`).
- Los logs por ejecución.
- Los tests Pester.

Durante la construcción, la app vieja sigue funcionando: solo se corta en el `up -d` final, unos segundos.

## 3. Cómo se ve para el usuario

En el escritorio, o desde el menú Inicio, un acceso **«Actualizar Audio2text»** abre una consola:

```text
Audio2text instalado: 0.2.0 (GPU, C:\Audio2text)
Última versión publicada: 0.3.0

Qué cambia:
  Nuevo
  - ...
  Arreglos
  - ...

Antes de actualizar se respalda la base de datos y se guarda la versión actual
para poder volver atrás. La app va a estar sin servicio menos de un minuto.

¿Actualizar a 0.3.0? [S/N]
```

Después muestra las etapas con avance, igual que el instalador, y termina con:

```text
[OK] Audio2text actualizado de 0.2.0 a 0.3.0
     Las 7 transcripciones siguen disponibles.
     Respaldo en C:\Audio2text\respaldos\2026-12-20_0.2.0
     Para volver a 0.2.0: «Actualizar Audio2text» > Volver a la versión anterior.
```

Otros casos:

- **Ya está en la última versión:** «Ya tenés la última versión (0.3.0)». Ofrece reinstalarla, por si algo quedó roto.
- **Hay transcripciones procesándose:** «Hay 1 transcripción en proceso. Esperá a que termine para actualizar» y termina sin tocar nada. Las que están en cola no impiden actualizar: siguen en cola.
- **Falla algo después de respaldar:** vuelve solo a la versión anterior y lo informa: «La actualización falló en <etapa>; se volvió a 0.2.0. Detalle en <log>».

## 4. Decisiones a confirmar

| # | Decisión | Recomendación |
|---|---|---|
| A | ¿Programa aparte o modo del instalador? | **Modo del instalador** (`install.ps1 -Update` / `-Rollback`), con su propio `.bat`. Reutiliza los módulos, la descarga, los logs y los tests. |
| B | ¿Desde dónde se actualiza? | **Desde los releases de GitHub** (etiquetas `vX.Y.Z`): la última publicada, o una elegida con `-Version`. Las ramas, solo con `-Ref`, para probar. |
| C | ¿Qué pasa con una transcripción en proceso? | **No actualizar** hasta que termine (avisar y salir). Esperar sola puede llevar horas con un audio largo. |
| D | ¿Cuántos respaldos se guardan? | **Los últimos 3** respaldos de la base y del `.env`, pero solo **una** versión anterior de código e imágenes, porque cada juego de imágenes ocupa varios GB. |
| E | ¿Se vuelve a correr la prueba de rendimiento? | **No**. Queda la opción `-Benchmark` que ya existe. |
| F | ¿Qué número de versión lleva esto? | **0.3.0**. Es una función nueva, y sirve para probar de verdad la actualización de 0.2.0 a 0.3.0 en `C:\Audio2text`. |

Queda fuera:

- Que la app avise sola que hay una versión nueva. Implicaría que consulte internet periódicamente; se puede evaluar después, como opción que se active a pedido.
- Actualizar Docker Desktop, WSL o el driver de NVIDIA.
- Bajar a una versión anterior a la que tiene la base de datos (las migraciones no se deshacen).

## 5. Flujo de `-Update`

1. **Preparar.**
   - Leer `install-state.json`. Si no está, buscar `C:\Audio2text\app\docker\docker-compose.yml`.
   - Arrancar Docker si no corre (la etapa 4 ya lo hace).
2. **Versión instalada.**
   - La informa la API en `/openapi.json` (`info.version`).
   - Si la app no responde, se lee `app\backend\pyproject.toml`.
3. **Versión nueva.**
   - `GET https://api.github.com/repos/mauroac78/audio2texto/releases/latest`, o la etiqueta pedida con `-Version`.
   - Se comparan con `[version]`. Si es igual o menor, se avisa (ver sección 3).
4. **Qué cambia.** Se muestran las notas de los releases entre las dos versiones. Vienen en la misma respuesta de la API, así que no hace falta bajar nada antes de confirmar.
5. **Verificaciones previas.**
   - Ninguna transcripción en `processing` (se consulta con la clave de `api-key.txt`).
   - Espacio libre para una copia más de las imágenes.
   - Internet disponible.
6. **Confirmar.** Se pide confirmación, salvo con `-Yes`.
7. **Respaldar.** En `<carpeta>\respaldos\<fecha>_<versión>\` se guarda:
   - `db.sql`, con `pg_dump` dentro del contenedor `db`.
   - `env.txt`.
   - `version.txt`.

   Además:
   - Las imágenes actuales se etiquetan como `audio2text-api:anterior` y `audio2text-<worker>:anterior`.
   - Se borran los respaldos que pasen de 3.
   - **A partir de acá, cualquier falla dispara la vuelta atrás automática.**
8. **Bajar el código.**
   - `https://codeload.github.com/mauroac78/audio2texto/zip/refs/tags/vX.Y.Z` se descomprime en `.app-nueva`, verificando la estructura.
   - Se combina el `.env`.
   - `app\` pasa a `app-anterior\` (se borra el `app-anterior` previo) y `.app-nueva` pasa a `app\`.
9. **Modelos.**
   - Solo si cambió `backend/app/models/registry.yaml` respecto de `app-anterior`, se corre la etapa de modelos.
   - Los modelos ya bajados no se vuelven a bajar.
10. **Construir.**
    - `compose build` de la API y del worker del modo instalado.
    - La caché de Docker hace que lo que no cambió no se reconstruya.
    - La app vieja sigue atendiendo mientras tanto.
11. **Levantar y verificar.**
    - `up -d` y espera de salud (hasta 3 minutos).
    - La API tiene que informar la versión nueva.
    - Tiene que tener aplicadas todas las migraciones (`alembic current` igual a `alembic heads`).
    - La cantidad de transcripciones tiene que ser la misma que antes.
    - Una transcripción terminada tiene que abrir.
12. **Guardar el estado.** En `install-state.json` se guarda la `Version` instalada, y `Ref` se reemplaza por la etiqueta, lo que corrige el problema de la rama borrada.
13. **Resumen.** El que se muestra en la sección 3.

## 6. Vuelta atrás (`-Rollback` y automática)

1. Bajar los contenedores de la app (`api` y el worker). La base sigue corriendo.
2. Volver las imágenes: `:anterior` pasa a `:latest`.
3. Volver el código: `app\` pasa a `app-descartada\` (se guarda para el diagnóstico) y `app-anterior\` pasa a `app\`.
4. Restaurar la base desde el último `db.sql`:
   - Primero se borra y se vuelve a crear el esquema `public`.
   - Después se carga el respaldo.
   - Hace falta porque la versión nueva pudo haber aplicado migraciones que la anterior no entiende.
5. `up -d`, espera de salud y verificación de que la API informa la versión anterior.

Para la vuelta atrás manual (`-Rollback`, la opción «Volver a la versión anterior» del menú):

- Antes de confirmar se avisa cuántas transcripciones se crearon o corrigieron después del respaldo, porque esos cambios en la base se pierden.
- Los archivos en `data\` no se borran, pero las transcripciones nuevas dejarían de aparecer en la lista.
- Si no hay versión anterior guardada, se informa y termina sin tocar nada.

## 7. Cambios en el código

| Archivo | Cambio |
|---|---|
| `install/lib/Update.psm1` (nuevo) | Funciones sin efectos, probables con Pester: comparar versiones, elegir el release y armar las notas entre versiones, nombre y rotación de respaldos, decidir si hay que correr los modelos, decidir si se puede actualizar (trabajos en proceso, espacio). |
| `install/install.ps1` | Parámetros `-Update`, `-Rollback`, `-Version` y `-Yes`, con sus flujos. `-Update -DryRun` muestra el plan sin tocar nada. |
| `install/Actualizar-Audio2text.bat` (nuevo) | Antes de lanzar, copia `install\` a `%LOCALAPPDATA%\Audio2text\actualizador\`, porque el flujo reemplaza la carpeta `app\` desde la que se ejecuta. |
| Etapa 8 del instalador | Crea también el acceso «Actualizar Audio2text» en el menú Inicio. |
| `install/tests/Update.Tests.ps1` (nuevo) y `Install.DryRun.Tests.ps1` | Tests de las funciones nuevas y de la simulación. |
| `backend/app/main.py`, `web/src/lib/legal.ts` | La versión se lee de una sola fuente (`importlib.metadata` y `package.json` en la compilación de Vite), para que publicar una versión sea cambiar un solo número por lado. |
| `docs/deployment.md`, `README.md`, `CHANGELOG.md` | Cómo actualizar y cómo volver atrás. Entrada de la 0.3.0. |

## 8. Pruebas

1. **Tests Pester** de `Update.psm1`:
   - Comparar versiones, incluidas `0.10.0 > 0.9.0` y etiquetas inválidas.
   - Elegir el release y armar las notas entre versiones.
   - Rotar los respaldos.
   - Decidir sobre los modelos.
   - Decidir si se puede actualizar: con un trabajo en proceso, sin espacio, sin internet.
2. **Simulación:** `-Update -DryRun` sobre `C:\Audio2text`, que informa la versión instalada, la nueva y el plan sin escribir nada.
3. **Prueba real**, en este orden:
   - Publicar la 0.3.0.
   - Actualizar `C:\Audio2text` de 0.2.0 a 0.3.0 con el `.bat`.
   - Verificar que las transcripciones y sus correcciones siguen ahí.
4. **Vuelta atrás real:**
   - Con `-SimulateFailure` (solo para pruebas), provocar una falla después del `up -d` y comprobar que vuelve sola a 0.2.0 con la base intacta.
   - Después, actualizar de nuevo y probar `-Rollback` a mano.

Antes de las pruebas reales se respalda la base aparte, fuera de la carpeta de respaldos que maneja el actualizador.

## 9. Entregas

1. `Update.psm1` con sus tests y una sola fuente de versión.
2. Flujos `-Update` y `-Rollback`, el `.bat`, el acceso en el menú Inicio y la simulación.
3. Documentación y release 0.3.0, y la actualización real de `C:\Audio2text` con la prueba de vuelta atrás.
