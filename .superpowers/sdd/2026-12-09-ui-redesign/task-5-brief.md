## Global Constraints

- **Shell:** Windows PowerShell 5.1 — never chain commands with `&&` or `||`; use `;` and check `$LASTEXITCODE`.
- **Frontend Node 24 PATH:** Prepend `(Resolve-Path backend\.venv\Scripts).Path` to `$env:PATH` before running `npm test` or `npm run build` inside `web/`.
- **Zero new external packages:** Do not add npm or Python dependencies (`wavesurfer.js`, external icon packs, etc.); use inline SVGs, HTML5 `<canvas>`, and Python stdlib `array` + `ffmpeg`.
- **Zero DB migrations:** `JobSummary` metrics must be read from existing `Job` columns (`duration_seconds`, `playback_relpath`, `metrics`).
- **Default Theme:** Light mode (`"light"`) when `localStorage.getItem("a2t_theme")` is absent; toggleable to `"dark"`.
- **Security & Git hygiene:** Preserve strict CSP (`default-src 'self'`, `media-src 'self' blob:`) and never commit `backend/.env`, `backend/data/`, `web/dist/`, `web/node_modules/`, `audios_prueba/`, `bash.exe.stackdump`, or `web/tsconfig.tsbuildinfo`.

---

### Task 5: Transcript Editor (Speaker Drawer, Colored Karaoke, Export Menu, Multi-Track Canvas Timeline) & App Shell Wiring

**Files:**
- Create: `web/src/components/SpeakerDrawer.tsx`
- Create: `web/src/components/ExportMenu.tsx`
- Create: `web/src/components/MultiTrackTimeline.tsx`
- Create: `web/src/components/TranscriptEditorView.tsx`
- Modify: `web/src/App.tsx`
- Remove obsolete components superseded by the redesign: `web/src/components/JobList.tsx`, `web/src/components/JobDetailView.tsx`, `web/src/components/AudioPlayer.tsx`

**Interfaces:**
- Consumes: `getSpeakerPalette` (`speakerColors.ts`), `buildTimelineTracks`, `chooseRulerStepSeconds`, `pxToTime`, `slicePeaksForInterval`, `timeToPx` (`timeline.ts`), `computeContainerScrollTarget`, `findActiveKaraokePosition`, `getWordKaraokeState` (`karaoke.ts`), `resolveSpeakerDisplayName` (`metrics.ts`), `AudioPeaksPayload` & `Audio2TextClient` (`client.ts`).
- Produces: Complete redesigned SPA built into `web/dist`.

- [ ] **Step 1: Create `SpeakerDrawer.tsx` and `ExportMenu.tsx`**

Create `web/src/components/SpeakerDrawer.tsx`:
- Collapsible left drawer (`w-72 shrink-0 border-r border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/60`) inside the Editor.
- **Search section:** instant search input filtering/highlighting transcript matches with clear button.
- **Speakers section:** lists each speaker in `result.speakers` with their colored circle (`getSpeakerPalette(spk.id).dotClass`), speech time (`formatTs(spk.total_speech_seconds)`), and text input (`maxLength={80}`, `placeholder="Ej: Entrevistador, Ana..."`, supporting `focusedSpeakerId` auto-focus when the user clicks a speaker's name directly in the transcript or timeline!). **`Guardar nombres`** button persists via `client.updateSpeakerNames(jobId, draft)` and updates `result` immediately. If the job has no diarized speakers, displays a helpful note.

Create `web/src/components/ExportMenu.tsx`:
- High-contrast **`Exportar ▾`** primary button (`bg-slate-900 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200`, matching Reference Image 1's top-right `Export` button).
- Opens a clean popover menu with:
  - Variant toggle (`Original` / `Traducido`, when translation exists)
  - Checkbox `Incluir nombres de hablantes` (when speakers exist)
  - Format download buttons (`.TXT`, `.SRT`, `.VTT`, `.JSON` highlighting `preferredExportFormat`)
  - **`Copiar texto al portapapeles`** button with `"¡Copiado!"` feedback.

- [ ] **Step 2: Create `MultiTrackTimeline.tsx` (Transport Bar + Multi-Speaker `<canvas>` Histogram)**

Create `web/src/components/MultiTrackTimeline.tsx`:
- Hidden `<audio ref={audioRef} src={playbackUrl} preload="auto" />` with 60fps `requestAnimationFrame` clock sync while playing and imperative `seekRequest` handling.
- **Centered Transport Bar** (matching Reference Image 1):
  - Left: **`Seguir texto`** toggle pill.
  - Center: playback speed (`0.75x..2.0x`), skip back (`⏮ 5s`), circular Play/Pause button (`h-9 w-9 rounded-full bg-slate-900 text-white dark:bg-white dark:text-slate-950`), skip forward (`5s ⏭`), and monospace timecode (`0:37 / 4:19`).
  - Right: timeline zoom control (`-`, `<input type="range" min={1} max={8} step={0.5} />`, `+`).
- **Multi-Track Histogram Timeline**:
  - Computes `tracks = buildTimelineTracks(segments, speakers, speakerNames)`.
  - Sticky left track headers (`w-36 shrink-0`): top ruler spacer (`24px`), followed by one `44px` row per track showing speaker color dot, custom speaker name (clicking triggers `onRequestRenameSpeaker(track.speakerId)`), and total speech duration.
  - Scrollable right `<canvas>` container (`overflow-x-auto`, synced to playhead when `autoFollow && isPlaying` and playhead crosses `80%` of viewport width):
    - Top `24px` time ruler with tick marks (`chooseRulerStepSeconds(pxPerSec)`).
    - One `44px` horizontal lane per speaker track: draws rounded speech capsules `[seg.start, seg.end]` filled with `palette.capsuleBgLightHex` / `palette.capsuleBgDarkHex`, `1px` border `palette.borderHex`, clipped snippet of `seg.text` at top of wide capsules, and vertical amplitude histogram bars from `slicePeaksForInterval(...)` painted in `palette.barPlayedHex` for bars `<= currentTime` and `palette.barUpcomingHex` for bars `> currentTime`.
    - Continuous vertical playhead line across ruler + all tracks with dark rounded time pill (`0:37`) at the top (matching Reference Image 1).
    - Pointer `onMouseDown` + drag scrubbing seeks immediately to `pxToTime(...)`.

- [ ] **Step 3: Create `TranscriptEditorView.tsx` and wire `App.tsx` (removing obsolete files)**

Create `web/src/components/TranscriptEditorView.tsx`:
- Loads `JobDetail`, `JobResult` (`include_words=true`), `playbackUrl` (`fetchPlaybackBlob`), and `peaks` (`getJobPeaks`, ignoring 404 gracefully). Polls active jobs every 2s until completed.
- **Top Bar:** button to return to `Jobs`, filename, language/confidence badge, view tabs (`Documento` / `Segmentos` / `Traducción`), `Hablantes` drawer toggle button, `Métricas` button, and `<ExportMenu />`.
- **Center Editorial View (`Documento`, default):**
  - Groups consecutive segments by speaker.
  - Left speaker header on each paragraph block: colored circle (`palette.dotClass`), clickable **Speaker Name** (opens `SpeakerDrawer` focused on that speaker so renaming takes one click!), and clickable timestamp (`00:37`).
  - **Per-speaker colored karaoke:** inside the active segment, spoken words get `palette.spokenWordClass` (soft pastel marker fill matching Reference Image 1) and the exact active word gets `palette.activeWordClass` (stronger accent fill of that same speaker's color); clicking any word seeks and plays from `word.start`.
  - Uses `computeContainerScrollTarget` safe-zone auto-scroll (`15%–72%`) in both `Documento` and virtualized `Segmentos` views.
- Wire `web/src/App.tsx`:
  - Manage `theme` (`getInitialTheme` + `applyTheme`), `activeView: AppView` (`"jobs"` default), `sidebarCollapsed`, `selectedJobId`, `metricsJobId` (allowing `MetricsModal` to open from either `JobsDashboardView` or `TranscriptEditorView`!), and licenses modal.
- Delete superseded files `web/src/components/JobList.tsx`, `web/src/components/JobDetailView.tsx`, and `web/src/components/AudioPlayer.tsx` so zero dead code remains.

- [ ] **Step 4: Run Vitest, full TypeScript + Vite production build, and full backend pytest suite**

Run:
1. `$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npm test; $rc=$LASTEXITCODE; if ($rc -ne 0) { Pop-Location; exit $rc }; npm run build; $rc=$LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }`
2. `backend\.venv\Scripts\pytest.exe backend/tests -v`
3. `backend\.venv\Scripts\pytest.exe backend/tests/integration/test_real_whisper_smoke.py -m slow -v`

Expected: All Vitest tests PASS, `tsc -b && vite build` succeeds cleanly into `web/dist`, and all pytest suites PASS.

- [ ] **Step 5: Commit Task 5**

```powershell
git add -A web/src
git commit -m "feat(ui): implement TranscriptEditorView with speaker-colored karaoke, multitrack canvas waveform, and new app shell"
```
