## Global Constraints

- **Shell:** Windows PowerShell 5.1 — never chain commands with `&&` or `||`; use `;` and check `$LASTEXITCODE`.
- **Frontend Node 24 PATH:** Prepend `(Resolve-Path backend\.venv\Scripts).Path` to `$env:PATH` before running `npm test` or `npm run build` inside `web/`.
- **Zero new external packages:** Do not add npm or Python dependencies (`wavesurfer.js`, external icon packs, etc.); use inline SVGs, HTML5 `<canvas>`, and Python stdlib `array` + `ffmpeg`.
- **Zero DB migrations:** `JobSummary` metrics must be read from existing `Job` columns (`duration_seconds`, `playback_relpath`, `metrics`).
- **Default Theme:** Light mode (`"light"`) when `localStorage.getItem("a2t_theme")` is absent; toggleable to `"dark"`.
- **Security & Git hygiene:** Preserve strict CSP (`default-src 'self'`, `media-src 'self' blob:`) and never commit `backend/.env`, `backend/data/`, `web/dist/`, `web/node_modules/`, `audios_prueba/`, `bash.exe.stackdump`, or `web/tsconfig.tsbuildinfo`.

---

### Task 3: Brand Logo, Left Sidebar, LoginView & Light/Dark Adaptation of UploadPanel & MetricsModal

**Files:**
- Create: `web/src/components/BrandLogo.tsx`
- Create: `web/src/components/Sidebar.tsx`
- Modify: `web/src/components/LoginView.tsx`
- Modify: `web/src/components/UploadPanel.tsx`
- Modify: `web/src/components/MetricsModal.tsx`

**Interfaces:**
- Consumes: `ThemeMode` from `web/src/lib/theme.ts`, `getSpeakerPalette` from `web/src/lib/speakerColors.ts`, `SystemStatus` from `web/src/api/client.ts`.
- Produces:
  - `BrandLogo` (`{ compact?: boolean; subtitle?: string | null }`)
  - `AppView = "jobs" | "editor" | "upload"`
  - `Sidebar` (`{ activeView: AppView; onNavigate: (v: AppView) => void; collapsed: boolean; onToggleCollapse: () => void; hasSelectedJob: boolean; activeJobsCount: number; totalJobsCount: number; theme: ThemeMode; onToggleTheme: () => void; systemStatus: SystemStatus | null; onOpenLicenses: () => void; onLogout: () => void }`)
  - Light/Dark-themed `LoginView` (`{ onLogin: (key: string, label: string) => void; theme: ThemeMode; onToggleTheme: () => void }`), `UploadPanel`, and `MetricsModal`.

- [ ] **Step 1: Create `BrandLogo.tsx` and `Sidebar.tsx`**

Create `web/src/components/BrandLogo.tsx` with the SVG Audio2text soundwave→text mark in an indigo-to-violet rounded square (`36×36 px`), rendering wordmark **Audio2text** and optional hardware subtitle when `!compact`.

Create `web/src/components/Sidebar.tsx`:
- Top header with `<BrandLogo compact={collapsed} subtitle={systemStatus ? `${systemStatus.device} · ${systemStatus.compute_type}` : null} />` and collapse/expand button.
- Prominent **`+ Nueva transcripción`** card button (`border border-slate-200 bg-white shadow-sm hover:border-indigo-400 dark:border-slate-800 dark:bg-slate-900`, matching Reference Image 2's `Datasets +` card).
- Navigation items:
  - **`Editor`** (disabled with tooltip if `!hasSelectedJob`; active state `bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200`).
  - **`Jobs`** (displays pill badge with `activeJobsCount > 0 ? activeJobsCount : totalJobsCount`, plus pulsing indigo dot when `activeJobsCount > 0`).
- Bottom utilities:
  - Theme toggle (**`Modo oscuro`** / **`Modo claro`** with Sun/Moon SVG).
  - **`Licencias y servidor`** button.
  - **`Cerrar sesión`** button.

- [ ] **Step 2: Adapt `LoginView.tsx`, `UploadPanel.tsx`, and `MetricsModal.tsx` to Light-first + Dark Mode**

Update `web/src/components/LoginView.tsx`:
- Add `theme` and `onToggleTheme` props, render `BrandLogo` at top-left of the login card and a top-right Sun/Moon theme toggle button, and apply clean Light/Dark classes (`bg-slate-50 dark:bg-slate-950`, card `bg-white border-slate-200 shadow-xl dark:bg-slate-900 dark:border-slate-800`, primary button `bg-slate-900 text-white hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500`).

Update `web/src/components/UploadPanel.tsx` and `web/src/components/MetricsModal.tsx`:
- Replace dark-only surface/border/text classes with paired Light-default + `dark:` classes (`bg-white border-slate-200 text-slate-900 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-100`, inputs `bg-white border-slate-300 text-slate-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-100`).
- In `MetricsModal.tsx`, display each speaker's colored dot using `getSpeakerPalette(spk.id).dotClass`.

- [ ] **Step 3: Verify TypeScript compilation check**

Run: `$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npx tsc --noEmit; $rc=$LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }`
Expected: Note if `App.tsx` needs the new `LoginView` props (`theme`, `onToggleTheme`), pass temporary defaults or verify in Task 5; better yet, make `theme?: ThemeMode` and `onToggleTheme?: () => void` optional on `LoginViewProps` so `npx tsc --noEmit` passes 100% cleanly right now in Task 3!

- [ ] **Step 4: Commit Task 3**

```powershell
git add web/src/components/BrandLogo.tsx web/src/components/Sidebar.tsx web/src/components/LoginView.tsx web/src/components/UploadPanel.tsx web/src/components/MetricsModal.tsx
git commit -m "feat(ui): add BrandLogo, collapsible Sidebar, and light/dark theming for Login, Upload, and Metrics"
```

---
