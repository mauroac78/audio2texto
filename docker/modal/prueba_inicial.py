"""Prueba inicial de Modal para Audio2text (parte 2, secciones 6.3 y 6.5 del spec).

Usa solo archivos de relleno al azar: ningún audio ni dato real sale de la PC.

    python -m modal run docker/modal/prueba_inicial.py

Qué responde:
1. Si un Volume se puede recargar (`reload()`) mientras la web tiene un archivo abierto
   (alguien escuchando un audio), y si durante la recarga los archivos desaparecen.
   Se prueba con Volumes v1 y v2.
2. Cuánto tarda leer y escribir por la API del Volume, sin montarlo (la alternativa),
   y si un contenedor nuevo (como la GPU) ve lo escrito.
3. Si la web de Modal acepta los trozos de subida de la app (5 a 10 MB) y responde
   pedidos de rango (adelantar el audio) con 206.
4. Cuánto tarda en arrancar una GPU L4 (solo con A2T_PRUEBA_GPU=1 y tarjeta cargada).
5. Si acepta 24 horas como tiempo máximo de una función.

Al terminar se pueden borrar los Volumes de prueba:
    python -m modal volume delete a2t-prueba-v1 --yes
    python -m modal volume delete a2t-prueba-v2 --yes
"""

import json
import os
import re
import secrets
import threading
import time

import modal

app = modal.App("a2t-prueba-inicial")
image = modal.Image.debian_slim(python_version="3.11").pip_install("fastapi[standard]==0.115.*")

vol1 = modal.Volume.from_name("a2t-prueba-v1", create_if_missing=True)
vol2 = modal.Volume.from_name("a2t-prueba-v2", create_if_missing=True, version=2)
VOLS = {"v1": vol1, "v2": vol2}
MOUNTS = {"/v1": vol1, "/v2": vol2}

# La web de prueba es pública mientras corre: solo acepta pedidos con este token,
# generado en la PC y enviado al contenedor como Secret.
TOKEN = secrets.token_urlsafe(24) if modal.is_local() else ""
token_secret = modal.Secret.from_dict({"PRUEBA_TOKEN": TOKEN})

SAFE_NAME = re.compile(r"^[a-z0-9][a-z0-9.\-]{0,60}$")
BIG_MB = 20  # parecido a un playback.opus de unas 2 horas


@app.function(image=image, volumes=MOUNTS, timeout=300)
def write_file(ver: str, name: str, size_mb: int) -> dict:
    t0 = time.time()
    with open(f"/{ver}/{name}", "wb") as f:
        block = os.urandom(1024 * 1024)
        for _ in range(size_mb):
            f.write(block)
    t1 = time.time()
    VOLS[ver].commit()
    return {"write_s": round(t1 - t0, 2), "commit_s": round(time.time() - t1, 2)}


@app.function(image=image, volumes=MOUNTS, timeout=600)
def reload_test(ver: str) -> dict:
    root = f"/{ver}"
    vol = VOLS[ver]
    out: dict = {}
    vol.reload()
    start_entries = len(os.listdir(root))
    out["entries_at_start"] = start_entries

    seen = {"min_entries": start_entries, "big_missing": 0, "checks": 0, "errors": []}
    stop = threading.Event()

    def watch() -> None:
        while not stop.is_set():
            try:
                seen["min_entries"] = min(seen["min_entries"], len(os.listdir(root)))
                if not os.path.exists(f"{root}/big.bin"):
                    seen["big_missing"] += 1
            except Exception as exc:  # noqa: BLE001
                if len(seen["errors"]) < 5:
                    seen["errors"].append(repr(exc)[:200])
            seen["checks"] += 1
            time.sleep(0.001)

    watcher = threading.Thread(target=watch, daemon=True)
    watcher.start()

    # 1) Recarga con un archivo abierto (alguien escuchando el audio).
    handle = open(f"{root}/big.bin", "rb")
    handle.read(1024 * 1024)
    marker1 = f"nuevo1-{int(time.time() * 1000)}.bin"
    write_file.remote(ver, marker1, 1)
    t0 = time.time()
    try:
        vol.reload()
        out["reload_with_open_file"] = "ok"
    except Exception as exc:  # noqa: BLE001
        out["reload_with_open_file"] = f"ERROR {type(exc).__name__}: {str(exc)[:300]}"
    out["reload_with_open_file_s"] = round(time.time() - t0, 3)
    out["new_file1_visible"] = os.path.exists(f"{root}/{marker1}")
    try:
        handle.read(1024 * 1024)
        out["open_handle_still_reads"] = True
    except Exception as exc:  # noqa: BLE001
        out["open_handle_still_reads"] = f"ERROR {exc!r}"[:300]
    handle.close()

    # 2) Recarga sin archivos abiertos.
    marker2 = f"nuevo2-{int(time.time() * 1000)}.bin"
    write_file.remote(ver, marker2, 1)
    t0 = time.time()
    try:
        vol.reload()
        out["reload_closed"] = "ok"
    except Exception as exc:  # noqa: BLE001
        out["reload_closed"] = f"ERROR {type(exc).__name__}: {str(exc)[:300]}"
    out["reload_closed_s"] = round(time.time() - t0, 3)
    out["new_file2_visible"] = os.path.exists(f"{root}/{marker2}")

    # 3) Sin recargar: ¿se ve un archivo nuevo de otro contenedor?
    marker3 = f"nuevo3-{int(time.time() * 1000)}.bin"
    write_file.remote(ver, marker3, 1)
    time.sleep(2)
    out["new_file3_visible_without_reload"] = os.path.exists(f"{root}/{marker3}")

    stop.set()
    watcher.join()
    out["observer"] = seen
    return out


@app.function(image=image, timeout=300)
def api_read_test(ver: str) -> dict:
    """Leer un archivo por la API del Volume, sin montarlo."""
    t0 = time.time()
    total = 0
    for chunk in VOLS[ver].read_file("big.bin"):
        total += len(chunk)
    return {"bytes": total, "secs": round(time.time() - t0, 2)}


@app.function(image=image, volumes=MOUNTS, timeout=120)
def mounted_check(ver: str, path: str) -> dict:
    """Un contenedor (como la GPU al arrancar) que monta el Volume, lo recarga y lee un archivo.

    Modal puede reutilizar un contenedor ya prendido, con el Volume como estaba: sin
    reload() no ve lo escrito después de que arrancó.
    """
    import hashlib

    VOLS[ver].reload()  # como la GPU al tomar trabajos: sin archivos abiertos, es seguro
    full = f"/{ver}/{path}"
    if not os.path.exists(full):
        return {"exists": False}
    with open(full, "rb") as f:
        return {"exists": True, "sha256": hashlib.sha256(f.read()).hexdigest()}


@app.function(image=image, timeout=300)
def api_write_test(ver: str) -> dict:
    """La web escribe por la API del Volume, sin montarlo, y un contenedor nuevo lo lee."""
    import hashlib
    import tempfile

    vol = VOLS[ver]
    data = os.urandom(5 * 1024 * 1024)
    with tempfile.NamedTemporaryFile(delete=False) as tmp:
        tmp.write(data)
    name = f"jobs/prueba-{int(time.time() * 1000)}/input/original.bin"
    t0 = time.time()
    with vol.batch_upload() as batch:
        batch.put_file(tmp.name, name)
    upload_s = round(time.time() - t0, 2)
    seen = mounted_check.remote(ver, name)
    t0 = time.time()
    listed = [e.path for e in vol.listdir("jobs", recursive=True)]
    list_s = round(time.time() - t0, 2)
    t0 = time.time()
    vol.remove_file(name.rsplit("/input", 1)[0], recursive=True)
    remove_s = round(time.time() - t0, 2)
    gone = mounted_check.remote(ver, name)
    return {
        "upload_5mb_s": upload_s,
        "fresh_container_sees_it": seen.get("exists"),
        "hash_matches": seen.get("sha256") == hashlib.sha256(data).hexdigest(),
        "listdir_s": list_s,
        "listed_entries": len(listed),
        "remove_dir_s": remove_s,
        "gone_after_remove": gone.get("exists") is False,
    }


@app.function(image=image, volumes=MOUNTS, timeout=600, secrets=[token_secret])
@modal.concurrent(max_inputs=20)
@modal.asgi_app()
def web():
    from fastapi import FastAPI, Header, HTTPException, Request
    from fastapi.responses import Response

    api = FastAPI()

    def check(ver: str, name: str | None, token: str | None) -> None:
        if not token or not secrets.compare_digest(token, os.environ["PRUEBA_TOKEN"]):
            raise HTTPException(403)
        if ver not in VOLS or (name is not None and not SAFE_NAME.match(name)):
            raise HTTPException(400)

    @api.post("/chunk/{ver}/{name}")
    async def chunk(ver: str, name: str, request: Request, x_token: str | None = Header(default=None)):
        check(ver, name, x_token)
        body = await request.body()
        with open(f"/{ver}/{name}", "ab") as f:
            f.write(body)
        return {"received": len(body)}

    @api.get("/audio/{ver}/{name}")
    def audio(ver: str, name: str, range: str | None = Header(default=None), x_token: str | None = Header(default=None)):
        check(ver, name, x_token)
        path = f"/{ver}/{name}"
        size = os.path.getsize(path)
        m = re.fullmatch(r"bytes=(\d+)-(\d*)", range or "")
        if not m:
            raise HTTPException(400)
        start = int(m.group(1))
        end = min(int(m.group(2)) if m.group(2) else size - 1, size - 1)
        with open(path, "rb") as f:
            f.seek(start)
            data = f.read(end - start + 1)
        return Response(
            data,
            status_code=206,
            media_type="audio/ogg",
            headers={"Content-Range": f"bytes {start}-{end}/{size}", "Accept-Ranges": "bytes"},
        )

    return api


# Modal exige una tarjeta cargada para definir funciones con GPU, aunque no se usen.
# Con A2T_PRUEBA_GPU=1 se incluye la prueba de la L4.
WITH_GPU = os.environ.get("A2T_PRUEBA_GPU") == "1"


def gpu_check() -> str:
    import subprocess

    res = subprocess.run(
        ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"],
        capture_output=True,
        text=True,
    )
    return res.stdout.strip() or res.stderr.strip()


if WITH_GPU:
    gpu_check = app.function(gpu="L4", timeout=180)(gpu_check)


@app.function(timeout=24 * 3600)
def long_timeout_ok() -> str:
    return "ok"


def _http(method: str, url: str, data: bytes | None = None, headers: dict | None = None) -> tuple[int, dict, bytes]:
    import urllib.error
    import urllib.request

    req = urllib.request.Request(url, data=data, method=method, headers={"x-token": TOKEN, **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read()[:300]


@app.local_entrypoint()
def main(solo_web: bool = False, solo_api: bool = False) -> None:
    results: dict = {}

    for ver in () if (solo_web or solo_api) else ("v1", "v2"):
        results[f"{ver}_write_big"] = write_file.remote(ver, "big.bin", BIG_MB)
        results[f"{ver}_reload"] = reload_test.remote(ver)
        results[f"{ver}_api_read"] = api_read_test.remote(ver)
        results[f"{ver}_api_write"] = api_write_test.remote(ver)
        print(json.dumps({ver: {k: v for k, v in results.items() if k.startswith(ver)}}, indent=2))

    if solo_api:
        results["v2_api_write"] = api_write_test.remote("v2")
        print(json.dumps(results, indent=2))
        return

    # Web: trozos de subida y pedidos de rango.
    url = web.get_web_url()
    web_res: dict = {}
    t0 = time.time()
    status, _, body = _http("POST", f"{url}/chunk/v2/arranque.bin", b"x")
    web_res["cold_start_s"] = round(time.time() - t0, 2)
    web_res["first_status"] = status
    for mb in (5, 10, 32):
        payload = os.urandom(mb * 1024 * 1024)
        t0 = time.time()
        status, _, body = _http("POST", f"{url}/chunk/v2/subida-{mb}mb.bin", payload,
                                {"content-type": "application/octet-stream"})
        web_res[f"chunk_{mb}mb"] = {"status": status, "secs": round(time.time() - t0, 2), "body": body[:120].decode(errors="replace")}
        if mb == 10 and status == 200:
            want = payload[5_000_000:5_100_000]
            status_r, headers_r, body_r = _http("GET", f"{url}/audio/v2/subida-10mb.bin",
                                                headers={"range": "bytes=5000000-5099999"})
            web_res["range_request"] = {
                "status": status_r,
                "content_range": headers_r.get("content-range") or headers_r.get("Content-Range"),
                "bytes_match": body_r == want,
            }
    results["web"] = web_res
    print(json.dumps({"web": web_res}, indent=2))

    if WITH_GPU:
        t0 = time.time()
        results["gpu"] = {"nvidia_smi": gpu_check.remote(), "secs_including_cold_start": round(time.time() - t0, 1)}
    else:
        results["gpu"] = "omitida (sin A2T_PRUEBA_GPU=1)"
    results["timeout_24h"] = long_timeout_ok.remote()
    print(json.dumps({"gpu": results["gpu"], "timeout_24h": results["timeout_24h"]}, indent=2))

    os.makedirs("docker/modal/resultados", exist_ok=True)
    with open("docker/modal/resultados/prueba_inicial.json", "w", encoding="utf-8") as f:
        json.dump(results, f, indent=2, ensure_ascii=False)
    print("Resultados en docker/modal/resultados/prueba_inicial.json")
