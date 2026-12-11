# SDD ledger â€” plan: docs/superpowers/plans/2026-12-09-ui-redesign.md

- Branch: `feat/ui-redesign`
- Merge Base: `2a2e0b00b1f206ea024edac413df7f2ac748abe5`
- Spec: `docs/superpowers/specs/2026-12-09-ui-redesign-design.md`

## Pre-Flight Conflict & Interface Scan

| Pair / Task | Producer -> Consumer / Internal Check | Finding |
|---|---|---|
| Workspace setup | `using-git-worktrees` vs existing offline `.venv`, `node_modules`, `data/models` | Ruling below (in-place feature branch `feat/ui-redesign`) |
| Task 1 -> Task 2 | `AudioPeaksResponse` (`GET /api/v1/jobs/{id}/peaks`) + `JobSummary` fields -> `web/src/api/client.ts` | Exact match (`version`, `peaks_per_second`, `duration_seconds`, `peaks`; `duration_seconds`, `has_playback`, `word_count`, `speaker_count`, `rtf`, `processing_seconds`) |
| Task 2 -> Task 3 | `theme.ts` (`ThemeMode`, `getInitialTheme`, `applyTheme`, `toggleThemeMode`) + `speakerColors.ts` (`getSpeakerPalette`) -> `Sidebar`, `LoginView`, `MetricsModal` | Exact match; `LoginView` optional theme props keep intermediate `tsc` clean before Task 5 |
| Task 2 -> Task 4 | Enriched `JobSummary` in `client.ts` -> `JobsDashboardView.tsx` | Exact match |
| Task 3 + Task 4 -> Task 5 | `MetricsModal` opened from `JobsDashboardView` row button vs `TranscriptEditorView` | Ruling below (host global `MetricsModal` instance in `App.tsx` for row clicks on Jobs Dashboard so user stays on Jobs table) |
| Task 1 internal | `test_peaks.py` + `test_speaker_names_and_playback.py` vs `peaks.py`, `storage.py`, `child.py`, `dedup.py`, `supervisor.py`, `schemas.py`, `jobs.py` | Clean |
| Task 2 internal | `theme.test.ts`, `speakerColors.test.ts`, `timeline.test.ts` vs implementations | Clean |
| Task 3 internal | `BrandLogo`, `Sidebar`, `LoginView`, `UploadPanel`, `MetricsModal` | Clean |
| Task 4 internal | `JobsDashboardView.tsx` | Clean |
| Task 5 internal | `SpeakerDrawer`, `ExportMenu`, `MultiTrackTimeline`, `TranscriptEditorView`, `App.tsx` | Clean (stage `web/src` only, never `web/dist` or `web/tsconfig.tsbuildinfo`) |

## Rulings

- Ruling: Execute on in-place git branch `feat/ui-redesign` branched from `master` (`2a2e0b0`) rather than a separate filesystem directory worktree â€” Why: `backend/.venv`, `backend/data/models`, and `web/node_modules` are multi-GB gitignored directories behind a corporate proxy that a fresh worktree checkout would lack; branching in place isolates git history cleanly while keeping offline tests and builds working â€” Cost if wrong: `master` pointer remains untouched at `2a2e0b0` and any commits on `feat/ui-redesign` can be merged or discarded cleanly.
- Ruling: Host a global `MetricsModal` loader in `App.tsx` when `onOpenMetrics(jobId)` is clicked from `JobsDashboardView` (in addition to `TranscriptEditorView`'s header button) â€” Why: clicking `MÃ©tricas` on a row in the Jobs table should open the metrics modal immediately over the table without forcing view navigation into the Editor, whereas clicking the row itself opens the Editor â€” Cost if wrong: one lightweight `getJob` + `getJobResult` fetch in `App.tsx`, trivial to adjust if preferred.

## Progress

- Task 1: dispatched (BASE `2a2e0b00b1f206ea024edac413df7f2ac748abe5`)
- Task 1: minor (deferred): `peaks.py` `finally` could `proc.kill()` + reap if `proc.poll() is None` on timeout/mid-read exception
- Task 1: minor (deferred): `write_peaks_json` uses fixed `.json.tmp` suffix; unique tmp suffix would avoid race on simultaneous legacy cache-miss GETs on Windows
- Task 1: minor (deferred): `reuse_metrics` on full-reuse deduplicated jobs does not copy `word_count`/`speaker_count` from `plan.source_job.metrics`
- Task 1: complete (commits 2a2e0b0..f29de33, review clean)
- Task 2: dispatched (BASE `f29de33881e08987b129311b96927a12ad68d18c`)
- Task 2: complete (commits f29de33..80fa284, tests: npm test â†’ 23/23 passed, tsc clean; verified by resuming executor)
- Task 3: Ruling: added shared web/src/components/icons.tsx (inline SVG icon set) not listed in plan files — Why: Sidebar, LoginView, transport bar and editor all need the same Sun/Moon/Play/etc icons; zero-dependency constraint preserved — Cost if wrong: one extra file to inline back.
- Task 3: complete (commits 80fa284..HEAD, tests: npx tsc --noEmit ? 0 errors)
- Task 4: Ruling: 'En curso' pill filters client-side over the first 100 jobs (backend status param takes a single status, while active = queued|running|cancelling) — Why: no backend change needed — Cost if wrong: >100 jobs with active ones beyond page 1 would be hidden under that pill.
- Task 4: complete (commits 53c9b52..HEAD, tests: npx tsc --noEmit ? 0 errors)
- Task 5: Ruling: MultiTrackTimeline paints only the visible viewport on a sticky <canvas> over a full-width spacer (instead of one canvas as wide as the whole audio) — Why: long audio at 8x zoom would exceed browser canvas size limits; also keeps the ruler fixed while track rows scroll vertically (spec max-h 190px) — Cost if wrong: none functionally; small redraw per scroll event.
- Task 5: Ruling: Editor 'Documento' highlights search hits inline (yellow mark) while 'Segmentos' filters; SpeakerDrawer search drives both — Why: plan says 'filtering/highlighting'; filtering a flowing document would break paragraph context — Cost if wrong: trivial to change.
- Task 5: Ruling: App polls listJobs every 5s for sidebar counters only while active jobs exist and the Jobs view (which already polls) is not shown — Why: keep Jobs badge live from Editor/Upload — Cost if wrong: one extra request every 5s during processing.
- Task 5: complete (commits af53fa3..c064ec6, tests: npm test 23/23, tsc -b && vite build OK, pytest backend/tests 84 passed; manual browser check of Jobs, Editor karaoke, multitrack, dark mode, no console errors)
- Final review: self-review (no subagent spawned — session policy forbids spawning agents unasked)
