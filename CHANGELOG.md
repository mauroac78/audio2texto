# Registro de cambios

Los cambios de cada versión de Audio2text, de la más nueva a la más vieja.
Los números siguen [versionado semántico](https://semver.org/lang/es/): el del medio sube con funciones nuevas y el último solo con arreglos.

## [0.13.0] - 2026-12-21

Traducir después.

### Novedades

- **Traducir una transcripción ya hecha,** sin volver a subir el audio. Está en el editor (botón «Traducir») y en el menú «⋯» de la lista. Usa el texto como está, con tus correcciones y los nombres de los hablantes. Si ya tenía una traducción, la reemplaza. Si la cancelás o falla, la transcripción queda como estaba.

### Para quien actualiza

- No hay migraciones de base de datos ni modelos nuevos para bajar.

## [0.12.0] - 2026-12-19

Encontrar, compartir y subir más rápido.

### Novedades

- **Buscar en lo que se dijo.** El buscador de la lista mira también el texto de todas las transcripciones, sin importar tildes ni mayúsculas. Muestra en qué minuto se dice y, al tocarlo, abre la grabación ahí.
- **Exportar a Word.** Un documento con el resumen primero (si hay uno), quién habla y el minuto de cada parte.
- **Subir varios archivos juntos,** con las mismas opciones para todos. La subida sigue aunque pases a otra pantalla de la app. Si un archivo no sirve, los demás siguen.
- **Aviso cuando termina.** Una notificación del navegador, si la activás en «Nueva transcripción» y la página sigue abierta. No está disponible en Android.
- **En Modal, dos audios a la vez,** cada uno en su GPU. En una PC se sigue procesando de a uno.

### Para quien actualiza

- Trae la migración `0006_job_texts`, que se aplica sola en Docker. En Modal, corré `migrate` antes de publicar.
- Las transcripciones que ya tenías se agregan solas a la búsqueda. En la PC tarda unos minutos; en Modal, hasta media hora cada 50.
- **En Modal, el texto de las transcripciones ahora también se guarda en la base de datos de Neon,** porque la búsqueda lo necesita. Antes ahí iban solo la lista de trabajos y la descripción corta de los resúmenes.
- En Modal, el gasto máximo por hora de GPU se duplica cuando hay dos audios a la vez; el costo de cada audio casi no cambia. Se puede volver a uno: [cómo](docs/modal.md).

## [0.11.0] - 2026-12-19

Usar Audio2text desde otra aplicación.

### Novedades

- [Guía de la API](docs/api.md): cómo mandar un audio y recibir el texto desde otra aplicación, con ejemplos para copiar.

### Arreglos

- La página `/docs`, con la lista de pedidos de la API y un formulario para probarlos, no cargaba. Ahora carga, describe cada pedido en español y sus archivos salen de la propia instalación.

### Para quien actualiza

- No hay migraciones de base de datos ni modelos nuevos para bajar.
- **Desde la 0.7.0 o una anterior, no uses el acceso del menú Inicio:** falla. Corré este comando en PowerShell (si instalaste en otra carpeta, cambiá la ruta):

  ```powershell
  Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update
  ```

## [0.10.3] - 2026-12-19

Detalle visual en la pantalla de ingreso.

### Cambios

- El logo de la pantalla de ingreso queda centrado.

### Para quien actualiza

- No hay migraciones de base de datos ni modelos nuevos para bajar.
- **Desde la 0.7.0 o una anterior, no uses el acceso del menú Inicio:** falla. Corré este comando en PowerShell (si instalaste en otra carpeta, cambiá la ruta):

  ```powershell
  Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update
  ```

## [0.10.2] - 2026-12-19

Detalle visual en la pantalla de ingreso.

### Cambios

- El pie de la pantalla de ingreso (servidor y «Acerca de») queda centrado.

### Para quien actualiza

- No hay migraciones de base de datos ni modelos nuevos para bajar.
- **Desde la 0.7.0 o una anterior, no uses el acceso del menú Inicio:** falla. Corré este comando en PowerShell (si instalaste en otra carpeta, cambiá la ruta):

  ```powershell
  Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update
  ```

## [0.10.1] - 2026-12-19

Pantalla de ingreso más simple.

### Cambios

- La pantalla de ingreso ya no muestra comandos para crear claves: se crean en **Usuarios**. Cómo recuperar la de administrador está en la [guía de instalación](docs/deployment.md#9-usuarios-administrador-y-trabajos-privados).

### Para quien actualiza

- No hay migraciones de base de datos ni modelos nuevos para bajar.
- **Desde la 0.7.0 o una anterior, no uses el acceso del menú Inicio:** falla. Corré este comando en PowerShell (si instalaste en otra carpeta, cambiá la ruta):

  ```powershell
  Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update
  ```

## [0.10.0] - 2026-12-19

El resumen responde lo que le pidas.

### Nuevo

- **Pedile lo que quieras al resumen.** Un cuadro de texto permite pedir cualquier cosa sobre la transcripción: un correo, las preguntas sin responder, todo lo que se dijo de un tema. Viene con las tareas y los acuerdos ya escrito, y se puede cambiar o borrar.
  - Lo básico viene siempre, en español: el párrafo, los puntos principales con su minuto y la descripción para la lista.
  - Los minutos de la respuesta también se pueden tocar para escuchar.
  - Con un resumen ya hecho, «Pedir otra cosa» lo reemplaza. Los resúmenes anteriores se siguen viendo igual.

### Cambios

- Los botones del resumen quedan centrados, y el texto, en una columna al medio.
- Se espera hasta 2 minutos la respuesta de DeepSeek (antes, 1), porque un pedido largo tarda más.
- Si lo pedido no entra en una respuesta, avisa en lugar de volver a intentarlo y cobrarlo dos veces.

### Arreglos

- En Modal, la pestaña «Servidor» de «Acerca de» decía «CPU · int8», que es donde corre la web. Ahora muestra la placa que transcribe (NVIDIA L4) y cómo trabaja.

### Para quien actualiza

- No hay migraciones de base de datos ni modelos nuevos para bajar.
- **Desde la 0.7.0 o una anterior, no uses el acceso del menú Inicio:** falla. Corré este comando en PowerShell (si instalaste en otra carpeta, cambiá la ruta):

  ```powershell
  Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update
  ```

## [0.9.1] - 2026-12-19

«Acerca de» al día y documentación más simple.

### Mejoras

- «Acerca de» cuenta todo lo que hace la app hoy y las novedades de las últimas versiones, y la pestaña «Servidor» dice si los resúmenes están configurados.
- README más corto, pensado para quien llega por primera vez. Lo técnico pasó a la [guía de desarrollo](docs/desarrollo.md).

### Para quien actualiza

- No hay migraciones de base de datos ni modelos nuevos para bajar.
- **Desde la 0.7.0 o una anterior, no uses el acceso del menú Inicio:** falla. Corré este comando en PowerShell (si instalaste en otra carpeta, cambiá la ruta):

  ```powershell
  Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update
  ```

## [0.9.0] - 2026-12-19

El resumen lleva al audio, y la lista dice de qué va cada grabación.

### Mejoras

- **El resumen lleva al audio.** Cada punto y cada tarea muestran el minuto en que se dicen; al tocarlo se escucha desde ahí. Un minuto que no existe en la grabación no se muestra.
- **La lista muestra qué transcripciones tienen resumen** («Con resumen») y, al pasar el mouse, de qué va cada grabación. En el celular la descripción se ve debajo del nombre.
- Con los resúmenes configurados ya no aparece «Destacados», que elegía frases por palabras repetidas. Sin una clave sigue estando, como alternativa gratis.

### Para quien actualiza

- Hay una migración de base de datos (`0005_job_summary_brief`). En Docker se aplica sola; en Modal, corré `migrate` antes de publicar.
- Los resúmenes ya hechos siguen sirviendo. Aparecen en la lista después de abrirlos una vez, y no tienen minutos hasta que los rehagas, que se cobra de nuevo.
- Los minutos se probaron con un servicio simulado, todavía no con el DeepSeek real.
- **Desde la 0.7.0 o una anterior, no uses el acceso del menú Inicio:** falla. Corré este comando en PowerShell (si instalaste en otra carpeta, cambiá la ruta):

  ```powershell
  Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update
  ```

- No hay modelos nuevos para bajar.

## [0.8.0] - 2026-12-19

Resúmenes opcionales con tu cuenta de DeepSeek.

### Nuevo

- **Resúmenes con tu cuenta de DeepSeek (opcional).** Cada transcripción terminada tiene un botón **Resumen**: un párrafo, los puntos principales y las tareas o acuerdos, con los nombres de los hablantes y siempre en español. Queda guardado, así que volver a abrirlo no cuesta nada; si después corregís el texto, avisa que quedó viejo y lo podés actualizar.
- Solo aparece si quien administra cargó una clave (`DEEPSEEK_API_KEY`). Al tocar «Resumir» se manda el texto de esa transcripción, nunca el audio; si no se usa, no sale nada del servidor. Cómo se configura: [en la PC](docs/deployment.md#7-resúmenes-con-deepseek-opcional) y [en Modal](docs/modal.md#6-resúmenes-con-deepseek-opcional).

### Para quien actualiza

- Sin una clave de DeepSeek no cambia nada: el botón no aparece y no se manda nada.
- Se puede cargar la clave antes o después de actualizar; el actualizador la conserva.
- Los resúmenes se probaron con un servicio simulado, todavía no con el DeepSeek real.
- **Desde la 0.7.0 o una anterior, no uses el acceso del menú Inicio:** falla. Corré este comando en PowerShell (si instalaste en otra carpeta, cambiá la ruta):

  ```powershell
  Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update
  ```

- No hay migraciones de base de datos ni modelos nuevos para bajar. En Docker se vuelven a instalar las librerías, porque se agrega una.

## [0.7.2] - 2026-12-19

Pantalla nueva para el instalador y el actualizador de Windows.

### Mejoras

- El instalador y el actualizador de Windows tienen una pantalla nueva: la lista de pasos, qué se está haciendo, una sola barra con el porcentaje y el tiempo que falta. El detalle técnico de Docker ya no llena la ventana: queda en el log, y la pantalla dice dónde está.
- El tiempo restante de la construcción sale de lo que de verdad tardan los pasos largos, y el porcentaje avanza también durante ellos.

### Para quien actualiza

- La pantalla nueva se ve recién en la actualización siguiente a esta: la que la instala todavía usa la anterior.
- **Desde la 0.7.0 o una anterior, no uses el acceso del menú Inicio:** falla. Corré este comando en PowerShell (si instalaste en otra carpeta, cambiá la ruta):

  ```powershell
  Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update
  ```

- No hay migraciones de base de datos ni modelos nuevos para bajar. En Docker se vuelven a instalar las librerías, como en la 0.7.1.

## [0.7.1] - 2026-12-19

Arreglo del actualizador de Windows.

### Arreglos

- «Actualizar Audio2text» fallaba al abrirlo desde el menú Inicio: «No se puede mover el elemento porque está en uso». El actualizador bloqueaba la misma carpeta que tenía que reemplazar. La app no se veía afectada: volvía sola a la versión anterior.
- Si otro programa tiene abierta la carpeta de la app, el actualizador dice qué cerrar.

### Para quien actualiza

- **Desde la 0.7.0 o una anterior, no uses el acceso del menú Inicio:** todavía tiene la falla. Corré este comando en PowerShell (si instalaste en otra carpeta, cambiá la ruta). Desde la 0.7.1, el menú Inicio vuelve a servir.

  ```powershell
  Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update
  ```

- No hay migraciones de base de datos ni modelos nuevos para bajar. En Docker se vuelven a instalar las librerías, como en la 0.7.0.

## [0.7.0] - 2026-12-18

Publicación en Modal, subidas más resistentes y transcripciones que siguen donde quedaron.

### Nuevo

- **Publicar en Modal.** Para compartir la app por internet sin dejar una PC prendida: la web y la GPU se prenden con el uso y se apagan solas, con la base de datos en Neon. En ese caso la app avisa, al entrar y al subir, que las grabaciones se procesan en servidores de Modal. Es opcional: la instalación local sigue sin nube. Guía en [docs/modal.md](docs/modal.md).
- **Reanudar conserva lo hecho.** Una transcripción pausada (o cortada por una falla o un reinicio) sigue desde la última etapa terminada: si se estaba traduciendo, no vuelve a transcribir ni a identificar hablantes. Antes empezaba de cero.
- **El porcentaje avanza siempre.** También mientras se identifican los hablantes y se traduce. Antes quedaba quieto y parecía trabado.

### Cambios

- **Termina antes.** El audio para escuchar se prepara mientras se transcribe y no al final. Además, una grabación muy larga ya no puede fallar por la demora de ese paso: si no se puede preparar, el texto se conserva y se avisa.
- Si se corta la conexión en una subida, cada trozo se reintenta solo y se sigue desde lo que de verdad llegó al servidor.
- En Modal, los archivos suben por varias conexiones a la vez: 43 MB en 20 segundos, contra unos 0,3 MB por segundo de antes.

### Arreglos

- La espera en la cola ya no se cuenta a sí misma: con la cola vacía decía «Hay 1 antes».
- La lista deja de consultar al servidor cuando se cierra.
- Guardar una subida ya no frena los demás pedidos.

### Para quien actualiza

- No hay migraciones de base de datos ni modelos nuevos para bajar.
- Como en la 0.6.0, en Docker se vuelven a instalar las librerías del procesamiento: la actualización tarda unos 10 minutos más en GPU.

## [0.6.0] - 2026-12-18

Usuarios con administrador, trabajos privados y pausa del procesamiento.

### Nuevo

- **Administrador.** Ve los trabajos de todos con el nombre de quien los subió, los filtra por usuario, y en la pantalla **Usuarios** crea, renombra o anula claves y genera una nueva si alguien pierde la suya (conserva sus trabajos). El menú muestra con qué usuario entraste. Al actualizar, las claves existentes quedan como usuario: hay que elegir un administrador con `keys set-role` (ver el README).
- **Trabajos privados.** Con `SCOPE_JOBS_BY_KEY=true` cada persona ve solo los suyos; ahora también se puede configurar en Docker.
- **Pausar y reanudar** una transcripción, o todo el procesamiento (solo el administrador). Una que ya se estaba procesando empieza de nuevo al reanudarla.

### Arreglos

- Al actualizar una instalación sin Docker a la 0.5, la app no abría la lista: «no such column: jobs.edited_segments».
- Si subías un archivo igual a otro que se estaba procesando, y ese otro se cancelaba o fallaba, el tuyo quedaba en cola para siempre. Ahora se procesa por su cuenta, también los que ya estaban trabados.

### Para quien actualiza

- La base de datos recibe una migración nueva (`0004_admin_and_pause`), que se aplica sola al arrancar. Probada sobre una instalación real con PostgreSQL: siguen todas las transcripciones.
- **Las claves que ya existen quedan como usuario y no hay ningún administrador.** Elegí uno con `docker compose -f docker/docker-compose.yml exec api python -m app.cli keys set-role <ID_DE_LA_CLAVE> admin` (el ID sale de `keys list`). En una instalación hecha con el instalador, la clave de `api-key.txt` es la que conviene hacer administrador.
- La actualización tarda más que la anterior: se vuelven a instalar las librerías del procesamiento (unos 10 minutos más en GPU).

## [0.5.1] - 2026-12-14

### Arreglos

- En la vista por fragmentos, al abrir el formulario para corregir, a veces los fragmentos siguientes quedaban encima y lo tapaban. Ahora el formulario siempre tiene su lugar, al abrirlo y al cerrarlo.
- En la vista por fragmentos, la tecla E abría el fragmento que estaba sonando en vez del que tenía el foco.

## [0.5.0] - 2026-12-14

Pulido del editor: más espacio para el texto, más fácil de corregir y de usar con el teclado, y la identidad del logo en toda la app.

### Nuevo

- **Deshacer «Está bien» y los nombres de voz.** Marcar un fragmento como revisado y cambiarle el nombre a una voz entran en Ctrl+Z, y el aviso ofrece «Deshacer».
- **Ver qué se corrigió.** «Fragmento corregido a mano» marca las palabras agregadas (subrayadas) y quitadas (tachadas), y si cambió quién habla.
- **Corregir se descubre solo.** En la vista por párrafos, al pasar el mouse por un fragmento aparece un lápiz «Corregir» al lado; antes solo se podía con doble clic, E o seleccionando palabras.
- **Resumen antes de exportar:** cuántas correcciones a mano van incluidas, cuántos fragmentos quedan para revisar (con «Ir a revisar») y qué partes no tienen traducción.
- **«Pistas»** oculta las pistas de la línea de tiempo y deja solo los controles de reproducción; se recuerda la elección y en el teléfono empiezan ocultas.
- Identidad visual: el violeta del logo en toda la app, la onda del logo donde el sonido espera o se procesa, y una nota a la vista de que todo se procesa en este servidor, sin nube.

### Cambios

- La barra de vista (idioma, «Ver por fragmentos», revisión, «Seguir desde») pasa al panel del texto y queda alineada con la columna que controla.
- El panel de voces se abre solo desde 1280 px de ancho, y «Ambos» pone los idiomas lado a lado solo cuando entran dos columnas legibles.
- Panel de voces: el menú «…» de un solo ítem pasa a ser el botón directo «Unir con…» o, si la voz está vacía, «Quitar voz». Al unir voces no viene ninguna elegida: «Unir» espera a que elijas.
- La ayuda de atajos agrupa las teclas por tarea y suma las de la línea de tiempo que faltaban.
- Las métricas usan verbos llanos («Pasar a texto», «Separar voces») y muestran el traductor; el encabezado del editor ya no lo nombra.
- Los colores de las voces dejan libres el violeta de la marca y los amarillos de revisión y búsqueda.

### Arreglos

- El doble clic abre el formulario sin mover el audio.
- «Copiar texto» ya no incluye los fragmentos quitados de la transcripción.
- Al partir un fragmento con «Lo dice…», la parte que se quedó con toda la traducción queda marcada para revisar.
- Corregir palabras desde una selección avisa que la traducción no se actualiza sola.
- En el teléfono ya no aparece una segunda barra de desplazamiento, y el texto tiene casi el doble de alto.
- La reproducción va fluida en grabaciones largas: en una reunión de 2 horas pasó de 13 a 58 cuadros por segundo.
- La palabra que suena se sigue leyendo al pasarle el mouse.
- Si el editor no carga, ofrece «Reintentar».

### Accesibilidad

- En la vista por párrafos hay una parada de Tab por párrafo (la mitad que antes) y un «Saltar al reproductor».
- E corrige el fragmento que tiene el foco, y al cerrar el formulario el foco vuelve a donde estaba.
- En la línea de tiempo, las marcas de revisión son triángulos y las de búsqueda, barras: ya no se distinguen solo por el tono de amarillo.
- Anillo de foco sólido en los campos de texto, interruptor apagado más visible en el tema claro y controles chicos de al menos 24 px de alto.

### Para quien actualiza

- No hay migraciones de base de datos ni modelos nuevos para bajar.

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

[0.7.2]: https://github.com/mauroac78/audio2texto/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/mauroac78/audio2texto/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/mauroac78/audio2texto/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/mauroac78/audio2texto/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/mauroac78/audio2texto/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/mauroac78/audio2texto/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/mauroac78/audio2texto/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/mauroac78/audio2texto/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/mauroac78/audio2texto/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/mauroac78/audio2texto/compare/2f8c89b...v0.2.0
[0.1.0]: https://github.com/mauroac78/audio2texto/tree/2f8c89b
