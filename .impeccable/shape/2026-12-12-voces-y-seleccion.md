# Plan: voces y edición sobre la selección

Estado: borrador para confirmar. No hay código escrito.
Continúa el plan `2026-12-12-edicion-de-fragmentos.md`, ya implementado en la PR #3.

## 1. Para quién y para qué

- **Quién:** la misma persona que revisa una transcripción terminada. Ahora encuentra errores que no se resuelven corrigiendo un fragmento entero:
  - La separación de voces partió a una persona en dos ("Voz 2" y "Voz 4" son la misma).
  - Juntó a dos personas en una sola voz.
  - Dentro de un mismo fragmento hablan dos personas seguidas.
  - Hay una palabra mal en medio de un fragmento largo, y no quiere reescribir el fragmento ni perder los tiempos de las demás palabras.
- **Modo:** Operate. Se usan patrones conocidos: seleccionar texto y ver una barra de acciones al lado (como en Google Docs o Notion), un menú por voz en el panel de hablantes, y siempre Ctrl+Z.
- **Resultado esperado:** la cantidad de voces y quién dice qué quedan bien sin volver a procesar el audio, y las exportaciones salen así.

## 2. Qué entra

1. **Unir voces:** opción "Unir con…" en cada voz del panel de hablantes.
2. **Agregar voz:** botón "Agregar voz" en el panel, y opción "Nueva voz…" en todo selector de hablante.
3. **Acciones sobre el texto seleccionado** dentro de un fragmento:
   - **"Corregir":** reemplaza solo las palabras elegidas.
   - **"Lo dice…":** asigna esas palabras a otra voz y parte el fragmento.

Volver a separar las voces del audio (re-diarización) queda fuera.

## 3. Voces

### Unir con…

- **Dónde:** en el panel de hablantes, cada voz tiene un botón de menú (⋯) con "Unir con…". Al elegirlo aparece la lista de las otras voces, con su punto de color, su nombre y su tiempo de habla.
- **Confirmación:** un diálogo que dice qué pasa en concreto: "Los 23 fragmentos de Voz 4 (3:12 de habla) pasan a Ana. Voz 4 deja de aparecer." Botones "Unir" y "Cancelar".
- **Resultado:**
  - Los fragmentos y las palabras de la voz absorbida pasan a la otra, y se conserva el nombre de la voz que queda.
  - Se recalculan los tiempos y porcentajes. Los párrafos se reagrupan solos y la pista de la línea de tiempo desaparece.
  - Aviso "Voces unidas · Deshacer". Ctrl+Z también lo deshace.
- **Deshacer más tarde:** la unión queda registrada en el resultado. Mientras esté registrada, el panel muestra al pie "Voz 4 se unió a Ana · Separar de nuevo", que devuelve esos fragmentos a la voz original con su nombre. No hace falta que sea en la misma sesión.
- **No cuenta como corrección de fragmentos:** los fragmentos movidos no llevan el lápiz ni suman en "N correcciones". Es un arreglo de la voz, no del texto (ver decisión abierta D).

### Agregar voz

- **En el panel:** botón "Agregar voz" al pie de la lista. Crea una fila nueva con el campo de nombre enfocado ("Voz 5" como sugerencia). Esc la descarta si todavía no tiene fragmentos.
- **Desde un selector de hablante:** el campo "Habla" del formulario de edición y el menú "Lo dice…" terminan con "Nueva voz…". Pide el nombre en el mismo lugar y la asigna de una vez.
- **Color:** sale de la paleta, igual que las voces detectadas (el identificador sigue la numeración: `SPEAKER_05`).
- **Voz sin fragmentos:** se ve en el panel con "Todavía sin fragmentos" y un botón "Quitar voz". No aparece en la línea de tiempo ni en las exportaciones.
- **Sin voces separadas:** si la transcripción se hizo sin separar voces, "Agregar voz" crea las dos primeras (todo lo existente pasa a "Voz 1" y la nueva queda vacía). Ver decisión abierta E.

## 4. Acciones sobre la selección

### Cómo aparece

- Al seleccionar con el mouse texto dentro de **un solo fragmento**, aparece una barra chica debajo de la selección con "Corregir" y "Lo dice…". Va debajo para no tapar el menú nativo del sistema en pantallas táctiles.
- La selección se ajusta a palabras completas. Una palabra cortada a la mitad cuenta entera, y la barra muestra lo que se va a tomar ("3 palabras").
- **Si la selección abarca más de un fragmento,** la barra no ofrece acciones y dice: "Seleccioná dentro de un solo fragmento".
- **Si se selecciona el fragmento completo:** "Corregir" abre el formulario de siempre, y "Lo dice…" cambia el hablante sin partir nada.
- **Mientras se selecciona,** el clic simple no salta el audio: solo salta si no hubo arrastre.
- **Teclado:** E abre el formulario del fragmento. Dentro del campo de texto, al seleccionar con Mayús+flechas aparecen las mismas dos acciones bajo el campo. Así todo se puede hacer sin mouse.

### Corregir

- **La barra se convierte en un campo chico** con las palabras elegidas, más "Guardar" (Enter) y "Cancelar" (Esc). El resto del fragmento sigue a la vista.
- **Al guardar:**
  - Solo esas palabras se reparten dentro de su propio tramo de tiempo (desde el comienzo de la primera hasta el fin de la última). Las demás conservan sus tiempos exactos, así el karaoke no se corre en el resto del fragmento.
  - El fragmento queda corregido (lápiz, "Volver al original", Ctrl+Z), igual que con el formulario completo.
- **En la vista Traducción:** reemplaza ese tramo del texto traducido. No hay tiempos por palabra en la traducción, así que no hay nada que repartir.

### Lo dice…

- **Menú con las voces** (punto de color y nombre), más "Nueva voz…".
- **Al elegir una voz,** el fragmento se parte en dos o tres: lo de antes (voz original), la selección (voz elegida) y lo de después (voz original). Los cortes caen en los tiempos de las palabras, así que el audio de cada parte es exacto.
- **Cada parte** queda marcada como corregida. Toda la partición cuenta como **una** corrección en la lista de transcripciones.
- **"Volver al original"** en cualquiera de las partes vuelve a juntar el fragmento entero, con su texto, hablante y tiempos de antes. Ctrl+Z deshace la partición.
- **Solo en la vista Original o Ambos,** porque necesita los tiempos de las palabras. En la vista Traducción la opción aparece deshabilitada, con la indicación "Cambiá a Original para partir el fragmento".
- **La traducción** no se puede partir con precisión (ver decisión abierta C).

## 5. Estados y casos borde

- **Guardando:** la barra o el formulario se deshabilitan y muestran "Guardando…".
- **Error o conflicto (409):** los mismos mensajes y opciones que en la edición de fragmentos. En la barra de selección, el texto escrito se conserva.
- **Fragmentos sin tiempos por palabra** (resultados viejos):
  - "Corregir" reemplaza el texto.
  - "Lo dice…" parte el tiempo del fragmento en proporción a la cantidad de caracteres. La barra lo avisa: "Los cortes son aproximados".
- **Fragmento ya partido:** se puede volver a partir. "Volver al original" siempre vuelve al fragmento generado por el sistema, no a un paso intermedio.
- **Unir una voz que tiene fragmentos corregidos:** las correcciones se mantienen. Si uno de esos fragmentos vuelve al original, su voz original ya no existe, así que queda en la voz unida.
- **Transcripciones en curso, fallidas o canceladas:** no se puede editar nada, igual que hoy.

## 6. Backend

### Endpoints nuevos (todos con `base_revision` y el mismo bloqueo por trabajo)

- **`POST /jobs/{id}/speakers/merge`** `{from, into}`
  - Mueve `segment.speaker` y `word.speaker`, y quita `from` de `speakers`.
  - Guarda `speaker_merges: [{from, into, name, segment_ids, at}]` en el resultado.
- **`POST /jobs/{id}/speakers/merge/undo`** `{from}`
  - Devuelve a `from` los fragmentos registrados que todavía tengan la voz `into`.
  - Restaura la voz y su nombre.
- **`POST /jobs/{id}/speakers`** `{name}`
  - Crea `SPEAKER_NN` con `total_speech_seconds: 0`.
- **`DELETE /jobs/{id}/speakers/{speaker_id}`**
  - Solo si la voz no tiene fragmentos. Si tiene, responde 409 `SPEAKER_IN_USE`.
- **`PATCH /jobs/{id}/segments/{seg}`**: suma `replace_words: {from, to, text}`, con índices de palabra.
  - Reparte el tiempo solo dentro de ese tramo y valida los índices.
  - En la traducción usa `replace_translation: {from_char, to_char, text}`.
- **`POST /jobs/{id}/segments/{seg}/split`** `{from_word, to_word, speaker}`
  - Crea las partes con ids nuevos (máximo id + 1…), ordenadas por `start`, que conservan `source_segment_id`.
  - Marca cada parte con `split_of: <id original>`. El `original` completo se guarda en la primera parte.
  - `revert` de cualquier parte junta todo el grupo.

### Recuento y exportaciones

- **`count_edited_segments`** cuenta los grupos partidos una sola vez y no cuenta las uniones de voces.
- **Exportaciones:** siguen saliendo de los fragmentos y de `full_text`, así que toman todo sin cambios. Las voces sin fragmentos se omiten.

### Tests

- Unir y separar de nuevo, incluso después de corregir un fragmento movido.
- Crear y quitar una voz, y el 409 si está en uso.
- `replace_words` con 1 y con varias palabras, y que los tiempos fuera del tramo no cambien.
- Partir en 2 y en 3, revertir el grupo, y partir un fragmento sin tiempos por palabra.
- El recuento y las exportaciones.

## 7. Frontend

### Cliente

- `mergeSpeakers`, `undoMerge`, `createSpeaker`, `deleteSpeaker` y `splitSegment`.
- `updateSegment` acepta `replace_words` y `replace_translation`.

### `SpeakerDrawer`

- Menú por voz con "Unir con…" y "Quitar voz" (solo si la voz está vacía).
- Diálogo de confirmación de la unión.
- "Agregar voz".
- Pie con las uniones registradas y "Separar de nuevo".

### Componente nuevo: `SelectionActions`

- Escucha `selectionchange` dentro del documento de la transcripción.
- Pasa el rango del DOM a índices de palabra del fragmento, usando atributos `data-seg-id` y `data-w` en cada palabra.
- Se ubica debajo de la selección y se cierra con Esc o con un clic afuera.
- Es la misma barra que usa `SegmentEditor` para la selección dentro del campo de texto.

### `TranscriptEditorView`

- La pila de deshacer gana dos tipos de entrada:
  - **Partición:** se deshace con `revert`.
  - **Unión:** se deshace con `undoMerge`.
- Integra las respuestas que devuelven varios fragmentos.

### Tests (vitest)

- Paso de selección a palabras, incluso con palabras cortadas y selecciones de más de un fragmento.
- La barra de selección.
- El diálogo de unión.

## 8. Fuera de alcance

- Volver a separar las voces del audio con una cantidad fija de personas.
- Unir dos fragmentos contiguos en uno.
- Volver a traducir automáticamente las partes de un fragmento partido.
- Seleccionar y partir a través de varios fragmentos a la vez.

## 9. Decisiones abiertas (el programador no debe inventarlas)

- **C. Traducción al partir.** No hay forma confiable de saber qué parte de la traducción corresponde a cada pedazo. Recomendación:
  - La traducción completa queda en la parte más larga.
  - Las otras quedan con la traducción vacía y marcadas "para revisar", con el aviso "Traducí esta parte a mano".
  - La alternativa (repartir la traducción en proporción a las palabras) deja frases cortadas que parecen correctas y no lo son.
- **D. ¿La unión de voces cuenta como corrección?** Recomendación: no. No lleva lápiz ni suma en la lista, y queda visible en el panel de hablantes con "Separar de nuevo".
- **E. Transcripciones sin voces separadas.** ¿Mostrar "Agregar voz" para empezar a separar a mano? Recomendación: sí, porque es la única forma de separar voces sin volver a procesar el audio.
- **F. Entregas.** Recomendación: dos commits en la misma rama.
  - Primero las voces (unir y agregar), que es más chico y se puede probar solo.
  - Después la selección.
