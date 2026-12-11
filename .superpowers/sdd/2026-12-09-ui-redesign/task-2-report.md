# Task 2 Report: Frontend Theme System, Speaker Color Palette, Multi-Track Timeline Math & API Client

## Summary

Implemented Task 2 of the Audio2text UI Redesign on branch `feat/ui-redesign` (commit `80fa284`, building on Task 1 `f29de33`):
- Enabled class-based dark mode (`darkMode: "class"`) in `web/tailwind.config.js` and updated `web/index.html` body styling to Light Mode default (`bg-slate-50 text-slate-900`) with Dark Mode classes (`dark:bg-slate-950 dark:text-slate-100`).
- Implemented `web/src/lib/theme.ts` (`ThemeMode`, `THEME_STORAGE_KEY = "a2t_theme"`, `getInitialTheme`, `applyTheme`, `toggleThemeMode`) defaulting to `"light"` when `localStorage` has no preference.
- Implemented `web/src/lib/speakerColors.ts` (`SpeakerPalette`, `getSpeakerPalette`) with a deterministic 6-color palette (`rose`, `indigo`, `emerald`, `amber`, `violet`, `cyan`) and neutral `"indigo"` fallback for non-diarized (`null`) segments.
- Implemented `web/src/lib/timeline.ts` (`TimelineTrack`, `timeToPx`, `pxToTime`, `chooseRulerStepSeconds`, `slicePeaksForInterval`, `buildTimelineTracks`) providing pure timeline geometry, adaptive ruler tick spacing, interval peak slicing/downsampling, and diarized/mono track grouping.
- Extended `web/src/api/client.ts` with `AudioPeaksPayload`, `Audio2TextClient.getJobPeaks(jobId)`, and optional summary metrics fields on `JobSummary` (`duration_seconds`, `has_playback`, `word_count`, `speaker_count`, `rtf`, `processing_seconds`).

## TDD Evidence

### 1. RED Phase
Created the 3 unit test files (`theme.test.ts`, `speakerColors.test.ts`, `timeline.test.ts`) before implementing `theme.ts`, `speakerColors.ts`, and `timeline.ts`, then ran Vitest with Node 24 on `PATH`:

Command:
```powershell
$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npm test; $rc=$LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }
```

Result (exit code `1`):
```text
 FAIL  src/lib/__tests__/speakerColors.test.ts
Error: Failed to resolve import "../speakerColors" from "src/lib/__tests__/speakerColors.test.ts". Does the file exist?

 FAIL  src/lib/__tests__/theme.test.ts
Error: Failed to resolve import "../theme" from "src/lib/__tests__/theme.test.ts". Does the file exist?

 FAIL  src/lib/__tests__/timeline.test.ts
Error: Failed to resolve import "../timeline" from "src/lib/__tests__/timeline.test.ts". Does the file exist?

 Test Files  3 failed | 4 passed (7)
      Tests  15 passed (15)
```

### 2. GREEN Phase
After implementing `web/tailwind.config.js`, `web/index.html`, `web/src/api/client.ts`, `web/src/lib/theme.ts`, `web/src/lib/speakerColors.ts`, and `web/src/lib/timeline.ts`, ran Vitest and TypeScript typechecking:

Command:
```powershell
$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npm test; $rc=$LASTEXITCODE; if ($rc -eq 0) { npx tsc --noEmit; $rc=$LASTEXITCODE }; Pop-Location; if ($rc -ne 0) { exit $rc }
```

Result (exit code `0`):
```text
 ✓ src/lib/__tests__/metrics.test.ts (2 tests) 7ms
 ✓ src/lib/__tests__/karaoke.test.ts (9 tests) 7ms
 ✓ src/lib/__tests__/timeline.test.ts (4 tests) 5ms
 ✓ src/lib/__tests__/speakerColors.test.ts (2 tests) 5ms
 ✓ src/lib/__tests__/uploader.test.ts (3 tests) 20ms
 ✓ src/lib/__tests__/theme.test.ts (2 tests) 7ms
 ✓ src/lib/__tests__/quickHash.test.ts (1 test) 1066ms

 Test Files  7 passed (7)
      Tests  23 passed (23)
```
`npx tsc --noEmit` completed with 0 errors and exit code `0`.

## Files Changed

- Modified: `web/tailwind.config.js`
- Modified: `web/index.html`
- Modified: `web/src/api/client.ts`
- Created: `web/src/lib/theme.ts`
- Created: `web/src/lib/speakerColors.ts`
- Created: `web/src/lib/timeline.ts`
- Created: `web/src/lib/__tests__/theme.test.ts`
- Created: `web/src/lib/__tests__/speakerColors.test.ts`
- Created: `web/src/lib/__tests__/timeline.test.ts`

## Commit

- `80fa284` — `feat(web): add light/dark theme helpers, speaker palettes, timeline math, and peaks API client`

## Self-Review Checklist

- **Exact interface & constant match:** Verified all exported types, storage key (`"a2t_theme"`), hex codes, Tailwind utility classes, and method signatures match `task-2-brief.md` verbatim.
- **Backend schema alignment:** Confirmed `JobSummary` optional fields in `web/src/api/client.ts` match `backend/app/api/schemas.py` from Task 1 (`f29de33`) and extend cleanly into `JobDetail`.
- **Zero new external packages:** `web/package.json` and lockfile untouched.
- **Git hygiene:** Verified `git show --stat` contains strictly the 9 Task 2 files (`web/tsconfig.tsbuildinfo`, `web/dist/`, `audios_prueba/`, and `bash.exe.stackdump` remain uncommitted).
