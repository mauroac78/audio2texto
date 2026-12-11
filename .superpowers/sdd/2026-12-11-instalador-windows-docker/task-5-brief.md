### Task 5: Prueba de rendimiento — `Bench.psm1` y su texto

**Files:**
- Create: `install/lib/Bench.psm1`, `install/assets/benchmark-es.txt` (copia de `backend/data/test_samples/sample_long_es.ref.txt`, 179 palabras, UTF-8 sin BOM)
- Test: `install/tests/Bench.Tests.ps1`

**Interfaces:**
- Consumes: `Get-ModeProfile` (Task 2): `BenchmarkArgs`, `BenchmarkModels`, `LongSample`.
- Produces:
  - `New-SpeechSample -TextPath <string> -OutWav <string>` → nombre de la voz usada. Usa `System.Speech`, prefiere una voz `es-*` y escribe un WAV de 16 kHz mono.
  - `New-BenchmarkManifest -Mode <..> -ContainerDir '/bench'` → JSON (`[string]`): lista de `{name, audio, ref_txt}`.
    - Siempre `sample_es_73s` → `/bench/samples/sample_es.wav` y `/bench/samples/sample_es.ref.txt`.
    - En GPU, además, `sample_es_10min` → `/bench/samples/sample_es_10min.wav`, sin `ref_txt`.
  - `Get-BenchmarkCommand -Mode <..> -HasDiarization <bool>` → `[string[]]` de argumentos para `docker compose run --rm -v "<carpeta>\benchmarks:/bench" <worker> ...`:
    - Si `LongSample`, primero `sh -c "ffmpeg -y -stream_loop 7 -i /bench/samples/sample_es.wav -c copy /bench/samples/sample_es_10min.wav && python scripts/benchmark.py ..."`.
    - Después `--manifest /bench/manifest.json --out-dir /bench --report-name <modo>-<fecha>` más `BenchmarkArgs` y `--models` y, si hay diarización, `--diarize`.
  - `ConvertFrom-BenchmarkCsv -Path <string>` → filas `@{ Sample; Model; Seconds; Rtf; VramMiB }`, a partir de las columnas `sample, model, total_inference_seconds, rtf, peak_vram_mb`.
  - `Format-BenchmarkSummary -Rows <..> -Mode <..>` → `[string[]]`: la tabla de consola y las líneas de referencia de la CPU local, "`small` 0,30× · `large-v3-turbo` 0,80× (audio de 73 s, CPU de la PC original)".

- [ ] **Step 1: Escribir los tests que fallan.**
  - El manifiesto de CPU tiene 1 muestra; el de GPU tiene 2, y la segunda no tiene `ref_txt`.
  - El comando de GPU contiene `--device`, `cuda`, `float16`, `large-v3` y `stream_loop`. El de CPU contiene `int8` y `tiny` y **no** contiene `stream_loop`.
  - `--diarize` aparece solo si `HasDiarization`.
  - `ConvertFrom-BenchmarkCsv` sobre el encabezado y la fila de ejemplo de `docs/benchmarks/2026-12-03-cpu-benchmark.csv` devuelve `Model=tiny`, `Rtf=0.1016` y `VramMiB=$null`.
  - `New-SpeechSample` genera un WAV de más de 30 s. Se marca con `-Skip` si `System.Speech` no tiene voces.
- [ ] **Step 2: Ver que fallan.** Run: `Invoke-Pester install\tests\Bench.Tests.ps1`. Expected: FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Ver que pasan.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(installer): benchmark samples, manifest, command and summary`

---

