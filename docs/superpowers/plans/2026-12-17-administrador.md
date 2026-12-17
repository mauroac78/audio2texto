# Parte 1: administrador y trabajos privados

Diseño: `docs/superpowers/specs/2026-12-17-administrador-y-modal-design.md`, sección 5.
Cada paso empieza por un test que falla y termina en un commit, en la rama `feat/administrador`.

## 0. Antes de empezar
- Confirmar que puedo abrir programas: en esta sesión Windows los está bloqueando, y sin eso no hay tests.
- Probar y guardar el arreglo pendiente de `edited_segments`, y copiar `backend\data`.

## 1. Base de datos
- Agregar `api_keys.role`, `jobs.is_paused` y la tabla `app_settings`.
- Migración 0004 (Postgres) y su equivalente para SQLite en `app/db/session.py`.
- Test: una base anterior conserva trabajos y claves, y no le falta ninguna columna del modelo.

## 2. Roles y permisos
- Consola: `keys create --admin` y `keys set-role`. La primera clave de una base vacía es administradora.
- Aplicar la regla en `get_job_or_404` y `list_jobs`; un trabajo ajeno responde 404.
- Test: recorre todas las rutas de trabajos y subidas como dueño, otro usuario y administrador.

## 3. Pausar y reanudar
- En cola: la cola saltea los trabajos pausados (SQLite y Postgres) y conservan su lugar.
- En proceso: el worker lo detiene y lo devuelve a la cola pausado, sin contarlo como intento fallido.
- Toda la cola: no se toman trabajos nuevos; los que están en proceso terminan.
- Test: si el trabajo termina justo al pausarlo, queda completado.

## 4. API de administración
- Rutas para listar, crear y anular claves, y para pausar la cola; un usuario común recibe 403.
- No se puede anular ni degradar la última clave de administrador activa.

## 5. Pantallas
- Trabajos: Pausar y Reanudar, con aviso de que un trabajo en proceso empieza de nuevo.
- Trabajos, solo administrador: filtro "Míos / Todos", dueño de cada trabajo y pausa de la cola.
- Usuarios, solo administrador: crear (la clave se ve una sola vez) y anular, con confirmación.
- Aviso visible para todos cuando la cola está en pausa.

## 6. Cierre
- Suites completas de backend y web, y prueba en el navegador con dos usuarios y un administrador, sobre datos temporales.
- Documentar cómo hacer administradora tu clave y activar `SCOPE_JOBS_BY_KEY=true` en esta PC.
- Revisión final del código. Subir a GitHub solo con tu autorización.

## Para decidir
- Al activar la privacidad, los trabajos de tu clave vieja anulada los ve solo el administrador. Propongo hacer administradora a `web-local-2`.
