# Cómo seguir en otra computadora

Estado al 17/12/2026 y próximos pasos, para retomar el trabajo desde otra PC (por ejemplo, la que tiene Docker y GPU).
Este archivo está en un repositorio público: acá no van claves, contraseñas ni datos de nadie.

## Dónde quedó

- **Rama:** `feat/administrador`, subida a GitHub. Todavía **no está unida a `master`** ni publicada como versión.
- **Hecho y con tests:**
  - Rol de administrador: ve y maneja los trabajos de todos, con el nombre de quien los subió, y los filtra por usuario.
  - Pantalla **Usuarios**: crear, renombrar y anular claves, hacer o quitar administrador, y generar una clave nueva si alguien pierde la suya (conserva sus trabajos).
  - Trabajos privados con `SCOPE_JOBS_BY_KEY=true`, también en Docker.
  - Pausar y reanudar una transcripción, o todo el procesamiento.
  - Arreglo: un trabajo que esperaba a un duplicado cancelado o fallido quedaba en cola para siempre.
- **Tests:** backend 219 pasan; web 140 pasan. El único que falla, `test_init_db_leaves_the_postgresql_schema_to_alembic`, necesita `psycopg` instalado (en una PC con Docker o con `pip install psycopg[binary]` debería pasar).
- **Falta probar:** la actualización con PostgreSQL real (Docker). Solo se probó el SQL generado.
- Diseño: [spec](superpowers/specs/2026-12-17-administrador-y-modal-design.md) y [plan](superpowers/plans/2026-12-17-administrador.md). Los cambios para el usuario, en [CHANGELOG.md](../CHANGELOG.md), sección «Sin publicar».

## Paso 1: traer la rama

```powershell
git clone https://github.com/mauroac78/audio2texto.git   # o, si ya está clonado: git fetch
cd audio2texto
git checkout feat/administrador
git pull
```

## Paso 2: probar la rama con Docker

**Si Audio2text ya está instalado con el instalador** (tiene `Actualizar-Audio2text.bat`), usá el actualizador apuntando a la rama. Respalda la base y `docker\.env` antes de cambiar nada y, si algo falla, vuelve solo a la versión anterior:

```powershell
# Desde la carpeta de instalación, en app\install\
.\Actualizar-Audio2text.bat -Update -Ref feat/administrador -DryRun   # ver qué haría
.\Actualizar-Audio2text.bat -Update -Ref feat/administrador
```

**Si está instalado a mano con `docker compose`**, respaldá primero la base:

```powershell
docker compose -f docker/docker-compose.yml exec -T db pg_dump -U audio2text audio2text > respaldo-antes-de-admin.sql
docker compose -f docker/docker-compose.yml --profile gpu up -d --build   # o --profile cpu
```

Después de actualizar, nombrá un administrador (las claves existentes quedan como usuario):

```powershell
docker compose -f docker/docker-compose.yml exec api python -m app.cli keys list
docker compose -f docker/docker-compose.yml exec api python -m app.cli keys set-role <ID_DE_LA_CLAVE> admin
```

Para que cada uno vea solo lo suyo: `SCOPE_JOBS_BY_KEY=true` en `docker/.env` y `docker compose ... up -d`.

**Qué comprobar:**

1. `docker compose -f docker/docker-compose.yml exec api alembic current` dice `0004_admin_and_pause (head)`.
2. Siguen todas las transcripciones de antes.
3. Con la clave de administrador: aparece **Usuarios**, el filtro **Usuario** en la lista y el nombre de la clave abajo en el menú.
4. Crear una clave de usuario en **Usuarios**, entrar con ella en otra ventana privada: no ve los trabajos del administrador (con `SCOPE_JOBS_BY_KEY=true`).
5. Subir dos audios, pausar el que se está procesando: pasa a «En pausa» y empieza el otro. Reanudarlo: vuelve a empezar de cero.
6. **Pausar procesamiento**: lo que está en cola no arranca hasta **Reanudar**.
7. Subir el mismo archivo dos veces con opciones distintas y cancelar el primero: el segundo se procesa igual.
8. Correr los tests de la cola contra Postgres si hay uno a mano, o al menos `pytest backend/tests` con `psycopg` instalado.

Si algo falla: el actualizador vuelve solo; a mano, `-Rollback` con el actualizador o restaurar `respaldo-antes-de-admin.sql`.

## Paso 3: unir a `master` y publicar

Si la prueba sale bien:

1. Subir la versión a **0.6.0** en `backend/pyproject.toml` y `web/package.json`, y pasar «Sin publicar» del CHANGELOG a `## [0.6.0] - <fecha>`.
2. Unir `feat/administrador` a `master`, etiquetar `v0.6.0` y publicar el release en GitHub con las notas del CHANGELOG (ver [deployment.md, sección 7](deployment.md#7-actualizar-una-instalación-y-volver-a-la-versión-anterior)).

## Después

- **Parte 2, publicar en Modal** (para compartir la app sin depender de una PC prendida): diseñada en la sección 6 del spec, sin plan todavía. Antes de armarlo hay que decidir cuánto gastar por mes y aceptar que los audios se procesan en servidores de Modal (hoy la app dice «Sin nube»). Lo primero a probar está en la sección 6.5 del spec.
- **Parte 3, Prometheus y Grafana:** sección 6b del spec. Conviene después de Modal.

## Cuidados

- No subir nunca: `backend/.env`, `docker/.env`, `backend/data/`, `web/dist/`, `web/node_modules/`, `audios_prueba/`, archivos de claves (`claves*.txt` ya está en `.gitignore`).
- Las claves `a2t_...` se muestran una sola vez y la app no las guarda. Si se pierde la única de administrador: `python -m app.cli keys create --label <nombre> --admin` desde `backend/` (o con `docker compose ... exec api`).
- Para seguir con Claude Code en la otra PC, pedile que lea este archivo primero.
