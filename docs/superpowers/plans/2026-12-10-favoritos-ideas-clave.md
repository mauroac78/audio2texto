# Favoritos, Ideas clave e indicador verde — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add job favorites (server-persisted, star + filter), a "Ideas clave" extractive panel in the editor, and turn the sidebar playback bars green.

**Architecture:** Favorites are a new `jobs.is_favorite` column exposed through `JobSummary`, a dedicated `PATCH /jobs/{id}/favorite` endpoint and a `favorite=true` list filter; existing SQLite DBs get the column via an idempotent `ALTER TABLE` in `init_db`, PostgreSQL via Alembic `0002`. Key ideas are computed client-side by a pure function over `JobResult.segments` and rendered as a third main-panel view in `TranscriptEditorView`.

**Tech Stack:** FastAPI + SQLAlchemy 2 + Alembic + pytest (backend); React 18 + TypeScript + Tailwind + vitest (web).

**Spec:** `docs/superpowers/specs/2026-12-10-favoritos-ideas-clave-design.md`

## Global Constraints

- Do not restyle or rename existing UI (labels stay "Jobs", "Editor", "Todos", etc.); only add the new controls.
- UI copy in Spanish (rioplatense, "Hacé clic"), exactly as given in each task.
- No new runtime dependencies (backend or web).
- Existing jobs in an existing SQLite DB must survive the schema change.
- Web build/test commands need Node 22 from the venv: prefix with
  `PATH="$(cd ../backend/.venv/Lib/site-packages/nodejs_wheel && pwd):$PATH" NODE_OPTIONS=--use-system-ca`
  and run npm as `node ../backend/.venv/Lib/site-packages/nodejs_wheel/lib/node_modules/npm/bin/npm-cli.js <cmd>` from `web/`.
- Backend tests: from `backend/`, `.venv/Scripts/python.exe -m pytest ...`. Known unrelated failure:
  `test_direct_upload_limits_validation_and_idempotency` (diarization models cached on this machine).

## Review Focus

1. Favoriting a job that is still `queued`/`running` (or `failed`) must work — favorites are not limited to completed jobs. → test in Task 1.
2. With `SCOPE_JOBS_BY_KEY`, favoriting another key's job returns 404, not a silent success. → test in Task 1.
3. Calling `init_db` twice on a DB that already has the column must not fail (app restarts). → test in Task 1.
4. Jobs without diarization (`speaker: null`) and segments flagged `possible_hallucination` in key ideas: no speaker label rendered for null; flagged segments excluded. → tests in Task 3.
5. Job without playback audio (`has_playback=false`): key-idea cards still render, click does nothing (no crash). → manual check in Task 4 (`seekTo` already no-ops without `playbackUrl`).

---

### Task 1: Backend favorites (column, migration, API)

**Files:**
- Modify: `backend/app/db/models.py` (class `Job`)
- Modify: `backend/app/db/session.py:48-49` (`init_db`)
- Create: `backend/alembic/versions/0002_job_favorite.py`
- Modify: `backend/app/api/schemas.py` (`JobSummary`, new request model)
- Modify: `backend/app/services/jobs.py` (`job_to_summary`, `job_to_detail`, `list_jobs`)
- Modify: `backend/app/api/routes/jobs.py` (list param + new endpoint)
- Test: `backend/tests/unit/test_db.py`, `backend/tests/integration/test_favorites.py`

**Interfaces:**
- Produces:
  - `Job.is_favorite: Mapped[bool]` — `Boolean, nullable=False, default=False, server_default=sa.false()`.
  - `JobSummary.is_favorite: bool = False` (inherited by `JobDetail`).
  - `class FavoriteUpdateRequest(BaseModel): is_favorite: bool`
  - `PATCH /api/v1/jobs/{job_id}/favorite` body `FavoriteUpdateRequest` → `200 JobSummary`; any job status; owner-scoped via `get_job_or_404`.
  - `GET /api/v1/jobs?favorite=true` — `favorite: bool | None = Query(default=None)`; `list_jobs(..., favorite: bool | None = None)` filters `Job.is_favorite == favorite` when not None (combinable with `status` and `q`).

- [ ] **Step 1: Write failing tests**

`tests/unit/test_db.py`:
```python
def test_init_db_adds_is_favorite_to_legacy_sqlite_jobs_table(tmp_path):
    engine = create_db_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    init_db(engine)
    with engine.begin() as conn:
        conn.exec_driver_sql("ALTER TABLE jobs DROP COLUMN is_favorite")
    init_db(engine)  # must re-add it
    init_db(engine)  # idempotent on restart
    cols = {c["name"]: c for c in sa.inspect(engine).get_columns("jobs")}
    assert "is_favorite" in cols
    assert cols["is_favorite"]["nullable"] is False
```

`tests/integration/test_favorites.py` (settings like `test_speaker_names_and_playback.py`: fake ASR, `embedded_worker=False`, so uploaded jobs stay `queued`):
- `test_favorite_toggle_on_queued_job_and_filter`: upload two WAVs (`_make_wav_bytes` pattern, different durations so they don't dedup); assert new summaries have `is_favorite is False`; `PATCH /jobs/{a}/favorite {"is_favorite": true}` → 200, body `is_favorite is True`, `status == "queued"`; `GET /jobs?favorite=true` → `total == 1`, `items[0]["id"] == a`; `GET /jobs/{a}` → `is_favorite is True`; `GET /jobs?favorite=true&q=<b's filename>` → `total == 0`; PATCH false → `GET /jobs?favorite=true` total 0.
- `test_favorite_unknown_job_404`: PATCH on a random uuid → 404.
- `test_favorite_respects_key_scope`: `scope_jobs_by_key=True`; create a second key (same way `test_security_and_cli.py` / existing scope tests do); job uploaded by key 1, PATCH with key 2 → 404.

- [ ] **Step 2: Run them, verify they fail**

Run: `.venv/Scripts/python.exe -m pytest tests/unit/test_db.py tests/integration/test_favorites.py -q`
Expected: FAIL (`no such column is_favorite` / 404/405 on the PATCH route / missing key).

- [ ] **Step 3: Implement**

- Model column as in Interfaces.
- `init_db`: after `create_all`, if dialect is `sqlite` and `is_favorite` is not in `inspect(engine).get_columns("jobs")`, run `ALTER TABLE jobs ADD COLUMN is_favorite BOOLEAN NOT NULL DEFAULT 0`.
- Alembic `0002_job_favorite` (`down_revision = "0001_initial"`): `op.add_column("jobs", sa.Column("is_favorite", sa.Boolean(), nullable=False, server_default=sa.false()))`; downgrade drops it.
- Pass `is_favorite=job.is_favorite` in both `job_to_summary` and `job_to_detail`.
- Endpoint: load with `get_job_or_404`, set flag, commit, return `job_to_summary(job)`. Do not touch `updated_at` semantics beyond what the ORM does.

- [ ] **Step 4: Run tests, verify pass (plus full suite)**

Run: `.venv/Scripts/python.exe -m pytest -q`
Expected: new tests PASS; `test_alembic_compiles_initial_schema_for_postgresql` still PASS; only the known unrelated failure remains.

- [ ] **Step 5: Commit**

```bash
git add backend/app backend/alembic/versions/0002_job_favorite.py backend/tests
git commit -m "feat(api): persist job favorites with toggle endpoint and list filter"
```

---

### Task 2: Favorites in the web UI (Jobs list + editor)

**Files:**
- Modify: `web/src/api/client.ts` (`JobSummary`, `listJobs`, new `setFavorite`)
- Modify: `web/src/components/icons.tsx` (new `IconStar`)
- Modify: `web/src/components/JobsDashboardView.tsx` (filter + row star)
- Modify: `web/src/components/TranscriptEditorView.tsx` (header star)

**Interfaces:**
- Consumes: Task 1 endpoint and fields.
- Produces:
  - `JobSummary.is_favorite: boolean`
  - `listJobs(params: { limit?; offset?; status?; q?; favorite?: boolean })` → sets `favorite=true` query param when `favorite` is true.
  - `setFavorite(jobId: string, isFavorite: boolean): Promise<JobSummary>` (PATCH, JSON body `{ is_favorite }`).
  - `IconStar: React.FC<IconProps & { filled?: boolean }>` — 5-point star, `fill="currentColor"` when `filled`, else `fill="none"` with stroke (same stroke style as other icons).
  - Shared button class for both stars: unfilled `text-slate-300 hover:text-amber-400 dark:text-slate-600`, filled `text-amber-400`.

- [ ] **Step 1: Add client fields/method and `IconStar`**

- [ ] **Step 2: Jobs list**

- `StatusFilter` gains `"favorites"`; `FILTERS` inserts `{ key: "favorites", label: "Favoritas ★" }` right after `"all"`.
- In `fetchJobs`: when `filter === "favorites"` call `listJobs({ ..., favorite: true })` with no status; the counts-update branch (`filter === "all" && !q`) is unchanged.
- Row: star button as the first child of the "Archivo" flex container (before the media icon). `onClick` calls `e.stopPropagation()` (must not open the editor), `aria-label` "Quitar de favoritos" / "Agregar a favoritos", `title` same. Optimistic update of `items`; on error revert and show the existing error mechanism of the view. When the active filter is `"favorites"` and the job is unfavorited, remove it from the list and decrement `total`.

- [ ] **Step 3: Editor header**

Star button immediately before the filename `<p>` block (same handlers/labels); optimistic update of `detail.is_favorite` with revert on error.

- [ ] **Step 4: Verify build and tests**

Run (from `web/`, with the Node 22 prefix from Global Constraints): `npm run build` and `npm test`
Expected: `tsc` clean, vite build OK, all vitest suites PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src
git commit -m "feat(web): favorite star in jobs list and editor with Favoritas filter"
```

---

### Task 3: `extractKeyIdeas` (pure function)

**Files:**
- Create: `web/src/lib/keyIdeas.ts`
- Test: `web/src/lib/__tests__/keyIdeas.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface KeyIdea { segmentId: number; start: number; end: number; speaker: string | null; text: string }
  export function extractKeyIdeas(segments: SegmentItem[], opts?: { min?: number; max?: number; ratio?: number }): KeyIdea[]
  ```
  Defaults `min = 3`, `max = 8`, `ratio = 0.2`.

Algorithm (from the spec):
- Eligible segment: not flagged `possible_hallucination`, and ≥ 4 words in `text` (whitespace split).
- Term = lowercase, accents stripped (`normalize("NFD")` + remove `\p{M}`), only letters/digits, length ≥ 3, not in a Spanish + basic English stopword set (module-level constant).
- Document frequency map = count of each term over all eligible segments' tokens.
- Segment score = Σ freq(term) over its terms / √(number of its terms); segments with 0 terms score 0.
- `k = clamp(round(eligible.length * ratio), min, max)`; if `eligible.length <= max`, return all eligible.
- Pick top-k by score (tie → earlier `start`), return sorted by `start`. `text` is the original trimmed text.

- [ ] **Step 1: Write failing tests** — `describe("extractKeyIdeas")`:
  - `returns [] for no segments`
  - `returns all eligible segments in time order when there are <= 8` (4 segments given out of order → output `start` ascending, length 4)
  - `drops segments with fewer than 4 words and possible_hallucination flags`
  - `caps at 8 and favors segments sharing recurring terms` (30 segments: 6 mention "presupuesto proyecto cliente", 24 filler distinct words → length `clamp(round(30*0.2),3,8)=6`, all 6 returned contain "presupuesto")
  - `ignores stopwords and accents when scoring` ("Reunión" and "reunion" count as the same term; a segment of only stopwords scores lowest)
  - `keeps speaker null for non-diarized segments`

- [ ] **Step 2: Run, verify fail** — `npm test -- keyIdeas` → FAIL (module not found).

- [ ] **Step 3: Implement** per the algorithm above.

- [ ] **Step 4: Run, verify pass** — `npm test -- keyIdeas` → PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/keyIdeas.ts web/src/lib/__tests__/keyIdeas.test.ts
git commit -m "feat(web): extractive key ideas selection from transcript segments"
```

---

### Task 4: "Ideas clave" panel in the editor

**Files:**
- Create: `web/src/components/KeyIdeasPanel.tsx`
- Modify: `web/src/components/icons.tsx` (new `IconBulb`)
- Modify: `web/src/components/TranscriptEditorView.tsx`

**Interfaces:**
- Consumes: `extractKeyIdeas`, `KeyIdea` (Task 3); existing `seekTo(time, autoplay)`, `resolveSpeakerDisplayName(id, result)`, `getSpeakerPalette(id)`, `formatTs` from `SpeakerDrawer`.
- Produces: `KeyIdeasPanel: React.FC<{ result: JobResult; canPlay: boolean; activeTime: number; onSelect: (time: number) => void }>`.

- [ ] **Step 1: `KeyIdeasPanel`**

Scrollable `max-w-4xl` column (same container classes as the document view). Header: `IconBulb` (amber) + "Ideas clave"; subtitle "Fragmentos más representativos de la grabación. Hacé clic para escucharlos." Cards: button per idea, left border in the speaker's `borderHex` (indigo `#6366F1` when speaker is null), first line `formatTs(start)` (mono) + speaker display name in `palette.textClass` (omitted when null), second line the text. Card whose `[start, end)` contains `activeTime` gets the indigo active ring. `disabled={!canPlay}` removes pointer cursor. Empty: "No hay suficiente texto para extraer ideas clave." Ideas computed with `useMemo(() => extractKeyIdeas(result.segments), [result.segments])`.

- [ ] **Step 2: Wire into the editor**

- State `keyIdeasOpen` (default `false`), reset to `false` in the job-load effect.
- Header button "Ideas clave" with `IconBulb`, placed first in the right-side group (before "Hablantes"), shown when `result`; same `topBtn` active/idle classes as the "Hablantes" toggle.
- Main panel: when `keyIdeasOpen`, render `<KeyIdeasPanel result={result} canPlay={playbackUrl !== null} activeTime={currentTime} onSelect={(t) => seekTo(t, true)} />` instead of the document/segments views (`tab` logic untouched otherwise). The timeline/player stays visible.

- [ ] **Step 3: Verify** — `npm run build` and `npm test` PASS.

- [ ] **Step 4: Commit**

```bash
git add web/src
git commit -m "feat(web): Ideas clave panel with click-to-play fragments"
```

---

### Task 5: Green playback indicator + end-to-end check

**Files:**
- Modify: `web/src/components/Sidebar.tsx:133`

- [ ] **Step 1:** Change the bars' classes `bg-indigo-500 dark:bg-indigo-300` → `bg-emerald-500 dark:bg-emerald-400`. Nothing else.

- [ ] **Step 2: Full verification**

- Backend: `.venv/Scripts/python.exe -m pytest -q` → only the known unrelated failure.
- Web: `npm test` PASS, `npm run build` OK.
- Run the app (`SKIP_WEB_BUILD=1 start_audio2text.bat`; curl with `--noproxy '*'`), and in the browser: star a job in the list and in the editor, use "Favoritas ★", restart the server and confirm the favorite persists; open "Ideas clave", click a card → audio jumps and plays; sidebar bars are green while playing.

- [ ] **Step 3: Commit**

```bash
git add web/src/components/Sidebar.tsx
git commit -m "feat(web): green sidebar playback indicator"
```
