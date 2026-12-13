# Plan: edición de fragmentos en el editor (F42)

Estado: borrador para confirmar. No hay código escrito.

## 1. Para quién y para qué

- **Quién:** la persona que revisa una transcripción terminada. Escucha y lee al mismo tiempo, encuentra un error (una palabra mal reconocida, un nombre propio, una frase inventada o un fragmento asignado a la voz equivocada) y lo quiere corregir sin salir del editor.
- **Modo:** Operate. La precisión y la velocidad importan más que la novedad. Se usan patrones conocidos: doble clic para editar, Enter para guardar, Esc para cancelar, Ctrl+Z para deshacer.
- **Resultado esperado:** al terminar la revisión, la exportación (TXT/SRT/VTT/JSON) sale corregida sin pasos extra.

## 2. Qué se puede corregir (decidido)

- El **texto original** y la **traducción** de cada fragmento.
- El **hablante** del fragmento, eligiendo entre las voces existentes.
- **Se conserva lo que generó el sistema:** cada fragmento editado guarda su versión original, muestra la marca "Editado" y ofrece "Volver al original". Ctrl+Z deshace la última edición guardada en la sesión.
- Se edita en **las dos vistas**, por párrafos y por fragmentos.

## 3. Interacción

- **Abrir la edición:**
  - El clic simple sigue reproduciendo desde esa palabra, como hoy.
  - El doble clic sobre un fragmento lo abre para editar.
  - Con el teclado, la tecla **E** edita el fragmento "en foco": el de la coincidencia de búsqueda actual, el del fragmento para revisar actual o, si no hay ninguno, el que está sonando. Así no hace falta volver tabulable cada fragmento.
  - En la vista por fragmentos, además, cada tarjeta tiene un botón "Editar" visible al pasar el mouse o al enfocar.
- **Formulario en línea:** reemplaza el texto del fragmento en el mismo lugar, sin modal, y ocupa lo mismo que el texto, para no perder el contexto.
  - Campo de texto que crece con el contenido. Con "Ambos", van dos campos lado a lado (original y traducción); en las otras vistas, solo el del idioma visible.
  - Selector de hablante con el punto de color y el nombre de cada voz. Solo aparece si hay voces separadas.
  - Botón "Escuchar el fragmento", que reproduce de `start` a `end` y se detiene.
  - Botones "Guardar" (Enter o Ctrl+Enter) y "Cancelar" (Esc). Mayús+Enter inserta un salto de línea si hace falta.
  - Aviso fijo cuando se cambia el original y hay traducción: "La traducción no se actualiza sola: corregila también si hace falta."
  - Mientras se edita se apaga "Seguir el audio", para que la vista no se mueva bajo el cursor.
- **Después de guardar:**
  - El texto se actualiza en el lugar y aparece la marca "Editado": un ícono de lápiz chico en párrafos y una etiqueta en fragmentos. Su `title` muestra el texto original.
  - Si el fragmento estaba marcado "para revisar", la marca se quita y sale de la cuenta de "N para revisar".
  - Si cambió el hablante, los párrafos se reagrupan solos (ya se agrupan por hablante consecutivo) y la línea de tiempo pasa el bloque a la pista de la otra voz.
  - Una región viva anuncia "Fragmento guardado".
- **Revisar sin editar:** junto a la navegación "N para revisar" hay un botón "Está bien", que quita la marca del fragmento actual sin cambiar el texto (mismo endpoint, solo `reviewed: true`).
- **Deshacer:** Ctrl+Z, fuera de un campo de texto, revierte la última edición guardada en la sesión, con un aviso "Edición deshecha · Rehacer". En la etiqueta "Editado", el menú ofrece "Ver original" y "Volver al original" (con confirmación).

## 4. Estados

- **Guardando:** campos deshabilitados y botón "Guardando…".
- **Error:** el borrador se conserva, el mensaje va bajo el formulario (con `describeError`) y "Reintentar" está disponible.
- **Conflicto (409):** la transcripción cambió en otra pestaña. Mensaje: "Este fragmento cambió en otra ventana. Recargá para ver la versión actual." Ofrece copiar el borrador al portapapeles.
- **Texto vacío:** no se puede guardar. Para descartar un fragmento inventado, la acción es "Quitar fragmento" (ver la decisión abierta B).
- **Transcripciones en curso, fallidas o canceladas:** no se pueden editar.
- **Sin voces separadas:** no hay selector de hablante.
- **Transcripciones viejas sin audio:** la edición funciona y "Escuchar el fragmento" no aparece.

## 5. Backend

- **Endpoint:** `PATCH /api/v1/jobs/{job_id}/segments/{segment_id}`
  - Cuerpo: `{ text?, translated_text?, speaker?, reviewed?, base_revision }`.
  - Validaciones:
    - El trabajo está completado.
    - El fragmento existe.
    - El texto, una vez recortado, no está vacío y tiene 2000 caracteres o menos.
    - `speaker` es una voz existente.
    - `base_revision` coincide; si no, 409 `RESULT_CONFLICT`.
  - Respuesta: el fragmento actualizado, `full_text`, `translated_full_text`, `speakers` (estadísticas recalculadas) y `revision`.
- **Endpoint:** `POST /api/v1/jobs/{job_id}/segments/{segment_id}/revert`
  - Restaura el original y borra la marca de editado.
- **Modelo:** en `Segment` se agregan campos opcionales:
  - `original: {text, translated_text, speaker} | null`, que se completa la primera vez que se edita y nunca se pisa.
  - `edited_at`.
  - En `JobResultPayload` se agrega `revision: int`, que empieza en 0.
  - `from_dict` tolera los campos ausentes, así que los resultados existentes no necesitan migración.
- **Tiempos por palabra:** si la cantidad de palabras no cambia, se conservan los tiempos y se reemplaza el texto de cada palabra. Si cambia, se reparten las palabras nuevas en `[start, end]` en proporción a su largo, con `probability = 1`. Así el karaoke sigue funcionando.
- **Hablante:** se actualizan `segment.speaker` y `word.speaker`, y se recalculan la duración y el porcentaje por voz en `speakers`.
- **Concurrencia:** la escritura ya es atómica. Se agrega un bloqueo por trabajo (archivo `.lock`) alrededor de leer, modificar y escribir, compartido con el `PATCH` de nombres de hablantes, y se compara `revision`.
- **Exportaciones:** usan los fragmentos y `full_text`, así que salen corregidas sin cambios.
- **Tests:** pytest para la edición de texto (con y sin el mismo número de palabras), el cambio de hablante y sus estadísticas, `revert`, el 409 por revisión, las validaciones y la exportación con el texto editado.

## 6. Frontend

- **Cliente:** `client.updateSegment()` y `client.revertSegment()`. El tipo `SegmentItem` suma `original?` y `edited_at?`.
- **Componente nuevo:** `SegmentEditor`, el formulario en línea, que se usa en las dos vistas.
- **`TranscriptEditorView`:**
  - Estado `editingSegId`.
  - Pila de deshacer y rehacer de la sesión.
  - Atajo E.
  - Botón "Está bien" en la barra de revisión.
  - Integración del resultado en `result`: reemplazo del fragmento, `full_text` y `speakers`.
- **Ayuda de atajos:** suma "E: editar el fragmento" y "Ctrl+Z: deshacer la última edición", y explica la marca "Editado" en la leyenda.
- **Tests:** vitest para el formulario (guardar con Enter, cancelar con Esc, error que conserva el borrador) y para la lógica de la pila de deshacer.

## 7. Fuera de alcance

- Volver a traducir automáticamente un fragmento editado.
- Partir o unir fragmentos.
- Crear una voz nueva.
- Edición colaborativa en tiempo real.
- Historial de versiones completo (solo se guarda "original contra actual" y la pila de deshacer de la sesión).

## 8. Decisiones abiertas (el programador no debe inventarlas)

- **A. Duplicados.** Cuando se reutiliza el resultado de una transcripción anterior ("Usar el resultado anterior"), ¿se copia la versión corregida o la generada? Recomendación: la corregida, conservando `original` en cada fragmento.
- **B. Fragmentos inventados.** ¿Hace falta "Quitar fragmento" (marcarlo como descartado y ocultarlo de la lectura y la exportación, con la opción de restaurarlo)? Recomendación: sí, porque es el caso más común de "posible alucinación". Va en una segunda entrega si se quiere acotar la primera.
