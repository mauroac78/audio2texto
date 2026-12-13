# Comparación de traductores — 13/12/2026

Prueba hecha para elegir un traductor de mejor calidad que Argos (llevó a Hy-MT3 en la versión 0.4.0).
Equipo: notebook con NVIDIA GeForce RTX 5080 Laptop GPU (16 GB).

## Datos

- **Noticias:** NTREX-128 (CC-BY-SA 4.0), una oración de cada 10: 200 oraciones por dirección (inglés→español y español→inglés), con traducción de referencia.
- **Transcripciones reales:** los primeros 15 bloques de dos transcripciones de la app (una en español, otra en inglés). No tienen referencia: se compararon leyendo. Su texto es privado y no se guarda acá.

## Puntajes (noticias, 200 oraciones por dirección)

COMET (wmt22-comet-da, 0–100) mide cuánto se parece el sentido a la referencia; chrF mide coincidencia de caracteres. Más alto es mejor.

| Traductor | en→es COMET | en→es chrF | es→en COMET | es→en chrF | Memoria GPU | Velocidad |
|---|---|---|---|---|---|---|
| Argos (OPUS-MT, CTranslate2) | 81,3 | 61,0 | 84,2 | 62,3 | CPU | ~300 palabras/s |
| MADLAD-400 3B (CTranslate2 int8_float16) | 86,8 | 66,8 | **88,1** | **67,2** | 13 GB | 47–69 palabras/s; en la app recarga el modelo en cada llamada (~60 s) |
| **Hy-MT3 1.8B (bf16)** | 86,4 | 65,4 | 87,2 | 64,2 | **4,3 GB** | 43–81 palabras/s |
| Hy-MT3 7B (8 bits) | **87,2** | **67,3** | 87,6 | 66,2 | 8,9 GB | 20–40 palabras/s |

TranslateGemma 4B quedó afuera: el modelo pide aprobación manual en Hugging Face.

**Elección:** Hy-MT3 1.8B. Casi la calidad de MADLAD y Hy-MT3 7B, con un tercio de la memoria, licencia Apache-2.0 y sin conversión previa.

## Hy-MT3 dentro de la app (imagen real del worker, transformers 4.57.6)

60 oraciones de noticias por dirección con el motor de la app (`prueba-app/`):

- Traducciones idénticas al benchmark: 58/60 (en→es) y 59/60 (es→en).
- Memoria GPU pico: 3,5 GB.
- Carga del modelo desde `C:\Audio2text\models`: ~32 s (una vez por transcripción).
- Traducción sin la carga: ~33 palabras/s en→es y ~100 palabras/s es→en. Una hora de audio (~9.000 palabras): 2 a 5 minutos.

## Archivos

- `Dockerfile`: imagen de prueba `audio2text-prueba-traductores`, basada en la del worker GPU, con transformers 5, bitsandbytes, sacrebleu y COMET.
- `compare.py`: `run <motor>` traduce los conjuntos y guarda `out/<motor>.json`; `score` calcula chrF y COMET. Tiene los id de las dos transcripciones usadas.
- `report.py`: arma `out/comparacion-traductores.html` con puntajes y traducciones lado a lado.
- `prueba-app/`: la prueba del motor de la app en la GPU.

Las traducciones completas y el informe HTML original se borraron con la carpeta de la prueba; se regeneran corriendo de nuevo `compare.py` (baja ~31 GB de modelos) y `report.py`.
