## Global Constraints

- **Shell:** Windows PowerShell 5.1 — never chain commands with `&&` or `||`; use `;` and check `$LASTEXITCODE`.
- **Frontend Node 24 PATH:** Prepend `(Resolve-Path backend\.venv\Scripts).Path` to `$env:PATH` before running `npm test` or `npm run build` inside `web/`.
- **Zero new external packages:** Do not add npm or Python dependencies (`wavesurfer.js`, external icon packs, etc.); use inline SVGs, HTML5 `<canvas>`, and Python stdlib `array` + `ffmpeg`.
- **Zero DB migrations:** `JobSummary` metrics must be read from existing `Job` columns (`duration_seconds`, `playback_relpath`, `metrics`).
- **Default Theme:** Light mode (`"light"`) when `localStorage.getItem("a2t_theme")` is absent; toggleable to `"dark"`.
- **Security & Git hygiene:** Preserve strict CSP (`default-src 'self'`, `media-src 'self' blob:`) and never commit `backend/.env`, `backend/data/`, `web/dist/`, `web/node_modules/`, `audios_prueba/`, `bash.exe.stackdump`, or `web/tsconfig.tsbuildinfo`.

---

### Task 4: Jobs Administrator Dashboard (`JobsDashboardView.tsx` — Reference Image 2)

**Files:**
- Create: `web/src/components/JobsDashboardView.tsx`

**Interfaces:**
- Consumes: `Audio2TextClient`, `JobSummary` from `web/src/api/client.ts`.
- Produces:
  - `JobsDashboardView` (`{ client: Audio2TextClient; selectedJobId: string | null; onOpenJobInEditor: (jobId: string) => void; onOpenMetrics: (jobId: string) => void; onNewTranscription: () => void; onCountsChange?: (counts: { total: number; active: number }) => void; refreshSignal: number }`)

- [ ] **Step 1: Implement `JobsDashboardView.tsx` matching Reference Image 2**

Build `web/src/components/JobsDashboardView.tsx`:
- Top header:
  - Title **`Jobs`** + muted subtitle `— viendo ${jobs.length} de ${total} trabajos`
  - Right actions: **`Actualizar`** button + **`+ Nueva transcripción`** primary button (`bg-slate-900 text-white dark:bg-indigo-600`).
- Filter bar (**`Opciones de filtro`**):
  - Search input (`Buscar por nombre de archivo...`)
  - Status pills: `Todos`, `En curso` (filters active), `Completados`, `Fallidos`, `Cancelados`.
- Column header row (`hidden lg:grid lg:grid-cols-12` uppercase tracking-wider `text-[11px] font-semibold text-indigo-600/80 dark:text-indigo-300/80`):
  - `ARCHIVO` (3 cols) · `CONFIGURACIÓN` (3 cols) · `MÉTRICAS` (2 cols) · `CREADO` (1 col) · `ESTADO / PROGRESO` (2 cols) · `ACCIONES` (1 col).
- Full-width floating row cards (`rounded-xl border border-slate-200/90 bg-white px-4 py-3.5 shadow-sm transition hover:border-indigo-400 hover:shadow-md dark:border-slate-800 dark:bg-slate-900/90 dark:hover:border-indigo-500/60`):
  - Clicking anywhere on the row calls `onOpenJobInEditor(job.id)`.
  - Column 1 (Archivo): `▶` play/open icon + bold filename + media type (`audio`/`video`) + formatted `duration_seconds` (`04:19`).
  - Column 2 (Configuración): compact chips for `modelo: ${job.model_size}`, `idioma: ${job.detected_language || job.requested_language || "auto"}`, `${job.device}·${job.compute_type}`, `hablantes` (if `enable_diarization`), `→ ${job.translate_to}` (if `translate_to`).
  - Column 3 (Métricas): `${job.word_count.toLocaleString()} pal.` (when present), `${job.speaker_count} habl.` (when `> 0`), and `${job.processing_seconds.toFixed(1)}s · RTF ${job.rtf}` (when present; shows current `stage` while running).
  - Column 4 (Creado): formatted date & time.
  - Column 5 (Estado + Progreso): status label (`Completado`, `Procesando`, `En cola`, `Fallido`, `Cancelado`) + horizontal rounded progress bar (`h-2 rounded-full bg-slate-100 dark:bg-slate-800` with `bg-indigo-500` fill, `bg-rose-500` on failed) + `${job.progress_pct}%` right-aligned (matching Reference Image 2).
  - Column 6 (Acciones, `e.stopPropagation()`): `Métricas` button (on completed), `Cancelar` (on active), `Reintentar` (on failed/cancelled), `Eliminar` (on terminal).
- Preserves automatic 2s background polling (`10s` when `document.hidden`) whenever active jobs exist and notifies parent via `onCountsChange`.

- [ ] **Step 2: Verify TypeScript compilation**

Run: `$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npx tsc --noEmit; $rc=$LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }`
Expected: PASS (0 errors).

- [ ] **Step 3: Commit Task 4**

```powershell
git add web/src/components/JobsDashboardView.tsx
git commit -m "feat(ui): add full-width row JobsDashboardView with config badges, metrics, and progress bars"
```

---
