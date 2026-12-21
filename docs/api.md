# Usar Audio2text desde otra aplicación

Audio2text tiene una API: otra aplicación, un script o un celular pueden mandar un audio y recibir el texto. Es la misma que usa la página, y funciona igual en tu PC y en Modal.

La lista completa de pedidos, con un formulario para probarlos, está en tu instalación: abrí **`/docs`** (por ejemplo, `http://127.0.0.1:8000/docs`).

## 1. Antes de empezar

**La dirección.** La misma que usás para entrar a la página. En una PC es `http://127.0.0.1:8000`, que solo responde en esa máquina; para usarla desde otro equipo, mirá [acceso remoto](deployment.md#4-acceso-remoto-seguro) o [Modal](modal.md).

**Una clave para cada aplicación.** Un administrador la crea en **Usuarios**, con rol de usuario. Así la podés anular sin cambiar las demás. Va en el encabezado `X-API-Key` de cada pedido; nunca en la dirección, porque las direcciones quedan en los registros.

> Para que esa clave vea solo sus propios trabajos, tienen que estar activados los [trabajos privados](deployment.md#9-usuarios-administrador-y-trabajos-privados). En Modal siempre lo están.

En los ejemplos, la dirección y la clave están en dos variables. En PowerShell:

```powershell
$env:A2T_URL = "http://127.0.0.1:8000"
$env:A2T_KEY = Read-Host "Clave"
```

## 2. De un audio a su texto

Son tres pasos: mandar el archivo, esperar y bajar el texto. Este ejemplo transcribe `reunion.mp3` y guarda `reunion.txt`:

```powershell
# Qué se pide. Va en un archivo para que las comillas lleguen bien en cualquier PowerShell
'{"enable_diarization": true}' | Set-Content opciones.json -Encoding ascii

# 1. Mandar el audio
$job = curl.exe -sS "$env:A2T_URL/api/v1/jobs" -H "X-API-Key: $env:A2T_KEY" -F "file=@reunion.mp3" -F "options=<opciones.json" | ConvertFrom-Json
if (-not $job.id) { throw $job.error.message }

# 2. Esperar a que termine
while ($job.status -in "queued", "running", "cancelling") {
    Start-Sleep -Seconds 10
    $job = curl.exe -sS "$env:A2T_URL/api/v1/jobs/$($job.id)" -H "X-API-Key: $env:A2T_KEY" | ConvertFrom-Json
    "$($job.status) $($job.progress_pct) %"
}
if ($job.status -ne "completed") { throw "No se pudo transcribir: $($job.error.message)" }

# 3. Bajar el texto
curl.exe -sS "$env:A2T_URL/api/v1/jobs/$($job.id)/export?format=txt&include_speakers=true" -H "X-API-Key: $env:A2T_KEY" -o reunion.txt
```

### Opciones al mandar un audio

Van en `options`, en formato JSON. Todas son opcionales:

| Opción | Para qué |
|---|---|
| `language` | Idioma del audio, por ejemplo `"es"`. Sin esto, lo detecta |
| `enable_diarization` | `true` separa las voces |
| `num_speakers` | Cuántas personas hablan, si lo sabés. Necesita `enable_diarization` |
| `translate_to` | Traducir a otro idioma, por ejemplo `"en"` |
| `model_size` | Modelo de transcripción |
| `hotwords` | Nombres o palabras que conviene reconocer, por ejemplo `["Audio2text", "Rosario"]` |

`GET /api/v1/system/status` dice qué modelos y traductores tiene instalados el servidor.

Formatos admitidos: mp3, wav, m4a, ogg, opus, flac, aac, wma, webm, mp4, mkv, mov, avi y m4v.

### Estados de un trabajo

| `status` | Qué significa |
|---|---|
| `queued` | Espera su turno. `queue_position` dice en qué lugar está. Con `is_paused: true`, espera a que alguien lo reanude |
| `running` | Se está procesando. `progress_pct` y `eta_seconds` dicen cuánto va y cuánto falta |
| `cancelling` | Se está cancelando |
| `completed` | Terminó: ya se puede bajar |
| `failed` | Falló: `error.message` dice por qué |
| `cancelled` | Alguien lo canceló |

El servidor **no avisa cuando termina**: hay que preguntar. Cada 10 o 15 segundos alcanza. Si el mismo archivo ya se transcribió con las mismas opciones, el primer pedido puede contestar `completed` directamente.

### Formatos para bajar

`GET /api/v1/jobs/{id}/export` con estos parámetros:

| Parámetro | Valores |
|---|---|
| `format` | `txt`, `docx` (Word), `srt` o `vtt` (subtítulos) y `json` (todo, con el minuto de cada palabra) |
| `variant` | `original` o `translated` |
| `include_speakers` | `true` agrega quién habla |
| `include_summary` | Solo en `docx`: empieza con el resumen, si hay uno. `false` lo deja afuera |

### Traducir una transcripción ya hecha

`POST /api/v1/jobs/{id}/translate` con `{"translate_to": "en"}` (y, si querés elegir, `"translator"`). Traduce el texto guardado, con las correcciones y los nombres de los hablantes; no hace falta el audio. Contesta `202` y el trabajo pasa a `queued` y `running` con `translating_to`. Al terminar vuelve a `completed` con la traducción nueva, que reemplaza a la anterior si había. Si se cancela o falla, vuelve a `completed` como estaba, y en el segundo caso con el aviso `TRANSLATION_FAILED` en `warnings`.

### Buscar en todas las transcripciones

`GET /api/v1/jobs?q=presupuesto junio` devuelve las que tienen esas palabras en el nombre o en lo que se dijo. Cada una trae en `matches` hasta tres momentos (`start` en segundos y `text`) y en `match_count`, cuántos hay.

## 3. Archivos grandes

El envío directo llega hasta **200 MB**. Los archivos más grandes, hasta 5 GB, se suben por partes.

**En Modal conviene subir por partes aunque el archivo sea chico, si tu conexión es lenta:** un pedido que tarda más de 150 segundos se corta con una redirección.

1. `POST /api/v1/uploads` con `filename`, `total_size` y `options`. Contesta `upload_id` y `chunk_size`.
2. `PATCH /api/v1/uploads/{upload_id}` con cada parte, en orden. El encabezado `X-Chunk-Offset` dice desde qué byte empieza.
3. `POST /api/v1/uploads/{upload_id}/complete`. Contesta el trabajo, y desde ahí todo sigue como en el paso 2 de la sección anterior.

Si se corta la conexión, `GET /api/v1/uploads/{upload_id}` dice en `received_bytes` desde dónde seguir. Una subida sin terminar se guarda 24 horas.

En Python, sin instalar nada:

```python
import json, os, sys, urllib.request

URL, KEY = os.environ["A2T_URL"], os.environ["A2T_KEY"]


def pedir(metodo, ruta, cuerpo=None, **encabezados):
    encabezados = {"X-API-Key": KEY, **{k.replace("_", "-"): v for k, v in encabezados.items()}}
    pedido = urllib.request.Request(URL + "/api/v1" + ruta, cuerpo, encabezados, method=metodo)
    with urllib.request.urlopen(pedido, timeout=300) as respuesta:
        return json.load(respuesta)


archivo = sys.argv[1]
datos = {"filename": os.path.basename(archivo), "total_size": os.path.getsize(archivo), "options": {"enable_diarization": True}}
subida = pedir("POST", "/uploads", json.dumps(datos).encode(), Content_Type="application/json")

with open(archivo, "rb") as f:
    desde = 0
    while parte := f.read(subida["chunk_size"]):
        desde = pedir("PATCH", f"/uploads/{subida['upload_id']}", parte, X_Chunk_Offset=str(desde))["next_offset"]

trabajo = pedir("POST", f"/uploads/{subida['upload_id']}/complete")
print(trabajo["id"], trabajo["status"])
```

## 4. Resumen

Si el servidor tiene [los resúmenes activados](modal.md#6-resúmenes-con-deepseek-opcional), se pide así cuando el trabajo terminó. `request` es lo que querés además de lo básico; si no lo necesitás, mandá `{}`:

```powershell
'{"request": "Escribime un correo corto para quien no estuvo"}' | Set-Content pedido.json -Encoding utf8
curl.exe -sS "$env:A2T_URL/api/v1/jobs/$($job.id)/summary" -H "X-API-Key: $env:A2T_KEY" -H "Content-Type: application/json" --data-binary "@pedido.json" -o resumen.json
```

Puede tardar hasta dos minutos y lo paga la cuenta de DeepSeek del servidor. Queda guardado: volver a leerlo con `GET` no cuesta nada.

## 5. Desde el celular

Una app propia usa los mismos pedidos. Sin programar, se puede armar un atajo que reciba un audio compartido, por ejemplo desde WhatsApp, con **Atajos** en iPhone o **HTTP Shortcuts** en Android. Estos son los datos que hay que cargar (todavía no los probamos en un celular):

| Campo | Valor |
|---|---|
| Dirección | `https://TU-DIRECCION/api/v1/jobs` |
| Método | `POST` |
| Encabezado | `X-API-Key`, con la clave de ese celular |
| Cuerpo | Formulario (*form-data*) |
| Campo `file`, de tipo archivo | El audio compartido |
| Campo `options`, de tipo texto | `{"enable_diarization": true}` |

El texto aparece en la lista de transcripciones al entrar a la página con esa misma clave. La clave queda guardada en el atajo: no lo compartas con ella adentro.

## 6. Desde otra página web

El navegador bloquea los pedidos de una página a otra dirección. Para permitirlos, poné la dirección de esa página en `CORS_ORIGINS` (en `docker/.env`; si son varias, separadas por comas) y volvé a levantar la app. Las apps de celular y los scripts no lo necesitan.

No escribas la clave dentro del código de una página pública: cualquiera que la abra puede leerla.

## 7. Errores

Todos tienen la misma forma:

```json
{"error": {"code": "UNAUTHORIZED", "message": "Missing, invalid, or revoked X-API-Key.", "details": {}}}
```

| Respuesta | Código | Qué hacer |
|---|---|---|
| 401 | `UNAUTHORIZED` | La clave falta, está mal o se anuló |
| 404 | `NOT_FOUND` | El trabajo no existe o es de otra clave |
| 400 | `UNSUPPORTED_EXTENSION` | El tipo de archivo no está en la lista, o el nombre no tiene extensión |
| 400 | `MODEL_NOT_ALLOWED` o `MODEL_NOT_INSTALLED` | Elegí un modelo de `/system/status` o no mandes `model_size` |
| 409 | `JOB_NOT_READY` | El trabajo todavía no terminó |
| 409 | `OFFSET_MISMATCH` | Preguntá `received_bytes` y seguí desde ahí |
| 413 | `USE_CHUNKED_UPLOAD` | Pasó los 200 MB: subilo por partes |
| 429 | `RATE_LIMITED` | Demasiados pedidos: esperá los segundos que dice el encabezado `Retry-After` |

Si se corta la conexión al mandar un audio y no sabés si llegó, repetí el pedido con el mismo encabezado `Idempotency-Key` (un texto cualquiera, distinto para cada audio): no se crea un trabajo doble.
