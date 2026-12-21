# Cómo seguir en otra computadora

Estado al 18/12/2026 y próximos pasos, para retomar el trabajo desde otra PC (por ejemplo, la que tiene Docker y GPU).
Este archivo está en un repositorio público: acá no van claves, contraseñas ni datos de nadie.

## Dónde quedó

- **Parte 1, administrador: publicada como 0.6.0** (unida a `master`). Rol de administrador, pantalla **Usuarios**, trabajos privados con `SCOPE_JOBS_BY_KEY=true` y pausar o reanudar trabajos y el procesamiento. Detalle en [CHANGELOG.md](../CHANGELOG.md).
- Probada en una instalación real con Docker, GPU y PostgreSQL: la migración `0004_admin_and_pause` se aplicó y siguieron todas las transcripciones.
- **Parte 2, publicar en Modal: publicada como 0.7.0** (unida a `master`, [PR 11](https://github.com/mauroac78/audio2texto/pull/11)). Cómo se publica en Modal: [modal.md](modal.md). Mediciones y decisiones: [plan](superpowers/plans/2026-12-18-modal.md).
- **0.7.1:** arregla el actualizador, que fallaba desde el menú Inicio. Para pasar a ella desde una versión anterior se usa el comando del [registro de cambios](../CHANGELOG.md).
- **0.7.2:** pantalla nueva del instalador y el actualizador. El cuadro se arma en `Progress.psm1` y se dibuja en `Runner.psm1`; se ve recién en la actualización siguiente a la que la instala.
- **0.8.0:** resúmenes con DeepSeek (`backend/app/services/summary.py`, `SummaryPanel.tsx`). Probados con el DeepSeek real en Modal.
- **0.9.0:** minutos en el resumen, y en la lista la marca «Con resumen» y la descripción al pasar el mouse. Trae la migración `0005_job_summary_brief`.
- **0.9.1:** «Acerca de» con novedades (`web/src/lib/releaseNotes.ts`), README corto y guía de desarrollo.
- **0.10.0:** cuadro para pedir lo que se quiera en el resumen (`request` y `answer` en `summary.json`). Sin migraciones.
- **0.10.1 a 0.10.3:** pantalla de ingreso sin comandos para crear claves y con el logo y el pie centrados.
- **0.11.0:** guía de la API ([api.md](api.md)) y página `/docs` con Swagger UI servido desde la app (`web/api-docs.html`). Falta probar el atajo en un celular.
- **0.12.0:** búsqueda en los textos (migración `0006_job_texts`), Word, varios archivos, aviso del navegador y dos GPU en Modal (`MAX_GPUS`). Falta probar las dos GPU en Modal real.
- **Sin publicar (rama `feat/traducir-despues`):** traducir una transcripción terminada desde su texto (`POST /jobs/{id}/translate`, `run_translation_in_child`); el trabajo lleva `_translate_existing` en sus opciones mientras tanto.
- De la 0.7.0 quedó sin probar: el porcentaje con los traductores que no son Hy-MT3 (modelos reales). La actualización de una instalación con Docker se probó el 2026-12-19, de la 0.6.0 a la 0.7.1.
- Quedó sin probar a mano: los trabajos privados con dos claves. Los cubren tests de integración.
- Diseño: [spec](superpowers/specs/2026-12-17-administrador-y-modal-design.md) y [plan](superpowers/plans/2026-12-17-administrador.md).

## Para retomar en otra PC

```powershell
git clone https://github.com/mauroac78/audio2texto.git   # o, si ya está clonado: git pull
```

Para actualizar una instalación hecha con el instalador: «Actualizar Audio2text» en el menú Inicio. Después de pasar a la 0.6.0, elegí un administrador (las claves existentes quedan como usuario):

```powershell
docker compose -f docker/docker-compose.yml exec api python -m app.cli keys list
docker compose -f docker/docker-compose.yml exec api python -m app.cli keys set-role <ID_DE_LA_CLAVE> admin
```

## Después

- **Parte 3, Prometheus y Grafana:** sección 6b del spec. Conviene después de Modal.

## Cuidados

- No subir nunca: `backend/.env`, `docker/.env`, `backend/data/`, `web/dist/`, `web/node_modules/`, `audios_prueba/`, archivos de claves (`claves*.txt` ya está en `.gitignore`).
- Las claves `a2t_...` se muestran una sola vez y la app no las guarda. Si se pierde la única de administrador: `python -m app.cli keys create --label <nombre> --admin` desde `backend/` (o con `docker compose ... exec api`).
- Para seguir con Claude Code en la otra PC, pedile que lea este archivo primero.
