# Registro de cambios

Los cambios de cada versión de Audio2text, de la más nueva a la más vieja.
Los números siguen [versionado semántico](https://semver.org/lang/es/): el del medio sube con funciones nuevas y el último solo con arreglos.

## [0.2.0] - 2026-12-12

### Nuevo

- **Corregir a mano en el editor.** Doble clic (o E) sobre un fragmento abre un formulario para cambiar el texto, la traducción y quién habla.
  - El original se guarda, así que cualquier fragmento se puede volver a como lo transcribió la app.
  - Ctrl+Z y Ctrl+Mayús+Z deshacen y rehacen.
  - También se puede quitar un fragmento entero, por ejemplo un texto inventado sobre silencio.
- **Corregir lo seleccionado.** Al seleccionar palabras aparece una barra con «Corregir».
  - Solo cambian esas palabras, y las demás conservan sus tiempos exactos.
  - Si la selección abarca varios fragmentos (hasta 20), se abre un campo por fragmento y un solo Ctrl+Z deshace todo.
- **«Lo dice…».** Las palabras seleccionadas dentro de un fragmento pasan a otra voz.
  - El fragmento se parte en sus tiempos. La parte más larga conserva la traducción y las otras quedan en «para revisar» con «Falta traducir esta parte».
  - Volver al original las junta otra vez.
- **Cambiar la cantidad de voces.**
  - «Unir con…» junta una voz con otra; se deshace con Ctrl+Z o con «Separar de nuevo».
  - «Agregar voz» y «Nueva voz…» crean voces, también en transcripciones hechas sin separar voces.
  - Una voz que se quedó sin fragmentos se puede quitar.
- **Lápiz en la lista de transcripciones** con la cantidad de fragmentos corregidos a mano.
- **Pantalla de ingreso** con ayuda para quien todavía no tiene clave y la opción «Recordar en este equipo».

### Cambios

- Las voces sin nombre se muestran como «Voz 1», «Voz 2»… en lugar de «SPEAKER_00».
- Mejor manejo con teclado y lector de pantalla en toda la app, y un recorrido de «para revisar» con flechas.
- Las exportaciones dejan afuera las voces que quedaron sin fragmentos.

### Arreglos

- El ícono «+» ya no se ve estirado con el menú lateral colapsado.
- Ya no aparece una barra de desplazamiento de más junto a las pestañas de «Acerca de».

### Para quien actualiza

- La base de datos recibe una migración nueva (`edited_segments`), que se aplica sola al arrancar la API. Conviene respaldar la base antes de actualizar.

## [0.1.0] - 2026-12-11

Primera versión: transcripción local con Whisper, separación de voces con pyannote, traducción, editor con línea de tiempo, exportaciones e instalador para Windows con GPU.

[0.2.0]: https://github.com/mauroac78/audio2texto/compare/2f8c89b...v0.2.0
[0.1.0]: https://github.com/mauroac78/audio2texto/tree/2f8c89b
