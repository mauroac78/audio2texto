# Audio2text

Convierte grabaciones de audio y video en texto que se puede leer, corregir, buscar y compartir. Funciona en tu propia computadora, sin mandar las grabaciones a ningún servicio.

**[Última versión](https://github.com/mauroac78/audio2texto/releases/latest)** · [Qué cambió en cada una](CHANGELOG.md)

## Qué hace

- **Transcribe** audio y video, desde notas cortas hasta grabaciones de varias horas (hasta 5 GB), y detecta el idioma.
- **Distingue las voces:** muestra quién habla en cada momento. Podés ponerles nombre, unirlas o separarlas.
- **Traduce** el texto y lo muestra junto al original, también después de transcribir, sin volver a subir el audio.
- **Ayuda a revisar:** el texto sigue al audio palabra por palabra, señala lo dudoso y guarda el original de todo lo que corregís.
- **Resume** cada grabación, con el minuto de cada punto, y responde lo que le pidas sobre el texto. Es opcional y usa tu cuenta de DeepSeek.
- **Busca** en lo que se dijo en todas las grabaciones y abre la que elijas en ese minuto.
- **Exporta** a Word, texto, subtítulos (`.srt` y `.vtt`) y `.json`.

## Instalar

| Quiero… | Cómo |
|---|---|
| Usarlo en mi PC con Windows | [Instalador de Windows](#en-windows-recomendado) |
| Ponerlo en un servidor o en Linux | [Docker](docs/deployment.md#3-arranque-rápido-cpu-o-gpu-nvidia) |
| Compartirlo por internet sin dejar una PC prendida | [Modal](docs/modal.md) |
| Trabajar en el código | [Guía de desarrollo](docs/desarrollo.md) |

### En Windows (recomendado)

1. Descargá [Instalar-Audio2text.bat](install/Instalar-Audio2text.bat) (con el botón de descarga de esa página) y abrilo con doble clic.
2. Seguí los pasos en pantalla. Instala todo lo que hace falta y, si la PC se reinicia, continúa solo.
3. Al terminar, abrí la app desde el acceso directo. La clave para entrar queda en `C:\Audio2text\api-key.txt`.

Funciona en Windows 10 (22H2) y 11. Es mucho más rápido con una placa NVIDIA RTX 20, GTX 16 o más nueva, pero también anda sin ella. Para distinguir las voces, el instalador te pide una clave gratuita de Hugging Face. [Más detalles](docs/deployment.md#6-instalador-de-windows-una-pc-nueva-gpu-o-cpu).

### Actualizar

Abrí **Actualizar Audio2text** desde el menú Inicio. Respalda la base de datos y la versión actual antes de empezar y, si algo falla, vuelve solo a la versión anterior. [Más detalles](docs/deployment.md#8-actualizar-una-instalación-y-volver-a-la-versión-anterior).

> **Si tenés la 0.7.0 o una anterior**, ese acceso falla. Corré esto en PowerShell:
>
> ```powershell
> Set-Location C:\; & "C:\Audio2text\app\install\Actualizar-Audio2text.bat" -Update
> ```

## Configurar

- **Dar acceso a otras personas.** Un administrador crea una clave para cada una en **Usuarios**. Para que cada persona vea solo sus transcripciones, poné `SCOPE_JOBS_BY_KEY=true` en `docker/.env` y volvé a levantar la app. [Más detalles](docs/deployment.md#9-usuarios-administrador-y-trabajos-privados).
- **Activar los resúmenes.** Agregá tu clave de DeepSeek: [en la PC](docs/deployment.md#7-resúmenes-con-deepseek-opcional) o [en Modal](docs/modal.md#6-resúmenes-con-deepseek-opcional).
- **Usarla desde otra aplicación.** Un script o un celular pueden mandar un audio y recibir el texto: [guía de la API](docs/api.md).
- **Entrar desde otro lugar.** Con una red privada o un dominio propio: [acceso remoto](docs/deployment.md#4-acceso-remoto-seguro).

## Privacidad

- **En tu PC o servidor**, las grabaciones, los textos y las traducciones quedan ahí. Internet se usa para instalar y actualizar.
- **Con los resúmenes activados**, al tocar «Resumir» se manda a DeepSeek el texto de esa transcripción y lo que pediste, nunca el audio.
- **Si la publicás en Modal**, las grabaciones se procesan y se guardan en los servidores de Modal, y la lista de trabajos y el texto de las transcripciones, en una base de datos de Neon.

## Documentación

- [Instalación con Docker, instalador, actualizador y acceso remoto](docs/deployment.md)
- [Publicar en Modal](docs/modal.md)
- [Usar Audio2text desde otra aplicación (API)](docs/api.md)
- [Guía de desarrollo](docs/desarrollo.md): instalar desde el código, estructura, pruebas y mediciones
- [Registro de cambios](CHANGELOG.md)
- [Licencias de terceros](THIRD_PARTY_NOTICES.md)
