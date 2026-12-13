# Registro de cambios

Los cambios de cada versión de Audio2text, de la más nueva a la más vieja.
Los números siguen [versionado semántico](https://semver.org/lang/es/): el del medio sube con funciones nuevas y el último solo con arreglos.

## [0.4.0] - 2026-12-13

### Nuevo

- **Traductor de mejor calidad: Hy-MT3 1.8B** (Tencent, licencia Apache-2.0). Medido en una RTX 5080 con 200 oraciones de noticias por dirección: COMET 86,4 de inglés a español y 87,2 de español a inglés, contra 81,3 y 84,2 de Argos. Usa unos 4 GB de memoria de la placa de video y traduce una hora de audio en 2 a 5 minutos (más medio minuto para cargar el modelo).
- **Elegir el traductor en cada transcripción.** Al subir un archivo y elegir a qué idioma traducir, aparece «Traductor» con los que están descargados: «Mejor calidad · Hy-MT3» o «Rápida · Argos».
- El editor muestra con qué traductor se tradujo, por ejemplo «Español → Inglés (Hy-MT3)».

### Cambios

- En el modo GPU, el instalador baja Hy-MT3 y lo deja elegido por defecto. En CPU se sigue traduciendo con Argos, porque Hy-MT3 tarda demasiado sin placa de video.
- Si la descarga de Hy-MT3 falla, la instalación sigue y se traduce con Argos; el actualizador lo vuelve a intentar la próxima vez.
- El actualizador construye las imágenes antes de bajar modelos, así la descarga usa la versión nueva, y no vuelve a pedir el token de Hugging Face si pyannote ya está descargado.

### Para quien actualiza

- Al actualizar una instalación GPU se bajan unos 3,6 GB más (Hy-MT3).
- El actualizador de la 0.3 todavía no conoce Hy-MT3. Al pasar a la 0.4.0 puede pedir el token de Hugging Face: presioná Enter y la identificación de hablantes sigue funcionando. Se sigue traduciendo con Argos hasta que se baje Hy-MT3: abrí otra vez «Actualizar Audio2text» y aceptá reinstalar la 0.4.0, o esperá a la próxima actualización.
- Volver a la 0.3 con «Volver a la versión anterior» funciona; las transcripciones traducidas con Hy-MT3 conservan su traducción.

## [0.3.1] - 2026-12-13

### Arreglos

- El instalador y el actualizador fallaban al descomprimir el código si se abrían desde una terminal de PowerShell 7: Windows PowerShell cargaba módulos de PowerShell 7 que no funcionan en él. Con la falla, el actualizador volvía solo a la versión anterior, así que no se perdía nada. Desde el menú Inicio o con doble clic no pasaba.

## [0.3.0] - 2026-12-13

### Nuevo

- **Actualizador.** «Actualizar Audio2text» en el menú Inicio (o `install/Actualizar-Audio2text.bat`) pasa la instalación a la última versión publicada en GitHub.
  - Antes de confirmar muestra la versión instalada, la nueva y qué cambia entre las dos.
  - Respalda la base de datos y la configuración, y guarda el código y las imágenes de la versión actual.
  - La app sigue funcionando mientras se construye la versión nueva; el corte es de menos de un minuto.
  - Al terminar verifica la versión, la base de datos y que estén todas las transcripciones. **Si algo falla, vuelve sola a la versión anterior.**
  - No actualiza mientras una transcripción se está procesando.
- **Volver a la versión anterior**, desde el mismo acceso, con la base de datos de antes de actualizar. Antes avisa qué cambios posteriores se pierden.

### Cambios

- La versión de la app se define en un solo lugar por lado (`backend/pyproject.toml` y `web/package.json`), y `GET /api/v1/health` la informa.
- Volver a ejecutar el instalador sobre una instalación terminada ahora ofrece el actualizador, en lugar de bajar otra vez una rama.

### Arreglos

- La opción «Actualizar» del instalador fallaba si la rama con la que se instaló ya no existía en GitHub.

### Para quien actualiza

- Una instalación 0.2.0 no tiene el actualizador: bajá `install/Actualizar-Audio2text.bat` de GitHub y ejecutalo una vez. Desde ahí queda el acceso en el menú Inicio.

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

[0.4.0]: https://github.com/mauroac78/audio2texto/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/mauroac78/audio2texto/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/mauroac78/audio2texto/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/mauroac78/audio2texto/compare/2f8c89b...v0.2.0
[0.1.0]: https://github.com/mauroac78/audio2texto/tree/2f8c89b
