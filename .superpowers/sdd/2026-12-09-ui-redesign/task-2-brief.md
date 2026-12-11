## Global Constraints

- **Shell:** Windows PowerShell 5.1 — never chain commands with `&&` or `||`; use `;` and check `$LASTEXITCODE`.
- **Frontend Node 24 PATH:** Prepend `(Resolve-Path backend\.venv\Scripts).Path` to `$env:PATH` before running `npm test` or `npm run build` inside `web/`.
- **Zero new external packages:** Do not add npm or Python dependencies (`wavesurfer.js`, external icon packs, etc.); use inline SVGs, HTML5 `<canvas>`, and Python stdlib `array` + `ffmpeg`.
- **Zero DB migrations:** `JobSummary` metrics must be read from existing `Job` columns (`duration_seconds`, `playback_relpath`, `metrics`).
- **Default Theme:** Light mode (`"light"`) when `localStorage.getItem("a2t_theme")` is absent; toggleable to `"dark"`.
- **Security & Git hygiene:** Preserve strict CSP (`default-src 'self'`, `media-src 'self' blob:`) and never commit `backend/.env`, `backend/data/`, `web/dist/`, `web/node_modules/`, `audios_prueba/`, `bash.exe.stackdump`, or `web/tsconfig.tsbuildinfo`.

---

### Task 2: Frontend Theme System, Speaker Color Palette, Multi-Track Timeline Math & API Client

**Files:**
- Modify: `web/tailwind.config.js`
- Modify: `web/index.html`
- Modify: `web/src/api/client.ts`
- Create: `web/src/lib/theme.ts`
- Create: `web/src/lib/speakerColors.ts`
- Create: `web/src/lib/timeline.ts`
- Create: `web/src/lib/__tests__/theme.test.ts`
- Create: `web/src/lib/__tests__/speakerColors.test.ts`
- Create: `web/src/lib/__tests__/timeline.test.ts`

**Interfaces:**
- Consumes: `GET /api/v1/jobs/{job_id}/peaks`, enriched `JobSummary` from Task 1.
- Produces:
  - `AudioPeaksPayload`, `Audio2TextClient.getJobPeaks(jobId: string): Promise<AudioPeaksPayload>`, enriched `JobSummary` TypeScript interface.
  - `ThemeMode = "light" | "dark"`, `getInitialTheme()`, `applyTheme(mode: ThemeMode)`, `toggleThemeMode(current: ThemeMode): ThemeMode`.
  - `SpeakerPalette`, `getSpeakerPalette(speakerId: string | null): SpeakerPalette`.
  - `TimelineTrack`, `chooseRulerStepSeconds(pxPerSecond: number): number`, `timeToPx(sec: number, pxPerSec: number): number`, `pxToTime(px: number, pxPerSec: number, duration: number): number`, `slicePeaksForInterval(peaks: number[], peaksPerSecond: number, startSec: number, endSec: number, targetBars: number): number[]`, `buildTimelineTracks(segments: SegmentItem[], speakers: SpeakerInfo[], speakerNames?: Record<string, string>): TimelineTrack[]`.

- [ ] **Step 1: Write failing Vitest unit tests for theme, speaker palettes, and timeline math**

Create `web/src/lib/__tests__/theme.test.ts`:
```ts
import { beforeEach, describe, expect, it } from "vitest";
import { applyTheme, getInitialTheme, THEME_STORAGE_KEY, toggleThemeMode } from "../theme";

describe("theme helpers", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove("dark");
  });

  it("defaults to light mode when no preference is stored", () => {
    expect(getInitialTheme()).toBe("light");
  });

  it("applies and toggles dark class on documentElement and persists choice", () => {
    applyTheme("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(getInitialTheme()).toBe("dark");

    const next = toggleThemeMode("dark");
    expect(next).toBe("light");
    applyTheme(next);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });
});
```

Create `web/src/lib/__tests__/speakerColors.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { getSpeakerPalette } from "../speakerColors";

describe("getSpeakerPalette", () => {
  it("assigns distinct deterministic palettes to SPEAKER_00, SPEAKER_01, SPEAKER_02", () => {
    const p0 = getSpeakerPalette("SPEAKER_00");
    const p1 = getSpeakerPalette("SPEAKER_01");
    const p2 = getSpeakerPalette("SPEAKER_02");
    expect(p0.borderHex).not.toBe(p1.borderHex);
    expect(p1.borderHex).not.toBe(p2.borderHex);
    expect(getSpeakerPalette("SPEAKER_00").key).toBe(p0.key);
  });

  it("returns neutral indigo palette when speakerId is null", () => {
    const neutral = getSpeakerPalette(null);
    expect(neutral.key).toBe("indigo");
    expect(neutral.activeWordClass).toContain("bg-indigo-");
  });
});
```

Create `web/src/lib/__tests__/timeline.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import {
  buildTimelineTracks,
  chooseRulerStepSeconds,
  pxToTime,
  slicePeaksForInterval,
  timeToPx,
} from "../timeline";

describe("timeline geometry & peak slicing", () => {
  it("converts between seconds and pixels and clamps pxToTime to [0, duration]", () => {
    expect(timeToPx(10, 40)).toBe(400);
    expect(pxToTime(200, 40, 60)).toBe(5);
    expect(pxToTime(-50, 40, 60)).toBe(0);
    expect(pxToTime(9999, 40, 60)).toBe(60);
  });

  it("picks human-readable ruler tick intervals according to zoom level", () => {
    expect(chooseRulerStepSeconds(150)).toBe(1);
    expect(chooseRulerStepSeconds(30)).toBe(5);
    expect(chooseRulerStepSeconds(3)).toBe(30);
  });

  it("slices and downsamples peaks accurately for a time interval", () => {
    const peaks = [0.1, 0.2, 0.8, 0.9, 0.4, 0.3, 0.05, 0.05, 0.6, 0.7];
    // 2 peaks/sec -> [1.0s, 3.0s] spans indices 2..6 -> [0.8, 0.9, 0.4, 0.3]
    const bars = slicePeaksForInterval(peaks, 2, 1.0, 3.0, 2);
    expect(bars).toEqual([0.9, 0.4]);
  });

  it("builds one track per diarized speaker or a single Audio track when undiarized", () => {
    const diarTracks = buildTimelineTracks(
      [
        { id: 0, source_segment_id: 0, start: 0, end: 2, speaker: "SPEAKER_00", text: "Hola", translated_text: null, flags: [] },
        { id: 1, source_segment_id: 1, start: 2, end: 5, speaker: "SPEAKER_01", text: "Buenas", translated_text: null, flags: [] },
      ],
      [
        { id: "SPEAKER_00", total_speech_seconds: 2 },
        { id: "SPEAKER_01", total_speech_seconds: 3 },
      ],
      { SPEAKER_00: "Ana" }
    );
    expect(diarTracks).toHaveLength(2);
    expect(diarTracks[0].label).toBe("Ana");
    expect(diarTracks[0].segments).toHaveLength(1);
    expect(diarTracks[1].label).toBe("SPEAKER_01");

    const monoTracks = buildTimelineTracks(
      [{ id: 0, source_segment_id: 0, start: 0, end: 4, speaker: null, text: "Texto", translated_text: null, flags: [] }],
      []
    );
    expect(monoTracks).toHaveLength(1);
    expect(monoTracks[0].id).toBe("__audio__");
    expect(monoTracks[0].label).toBe("Audio");
  });
});
```

- [ ] **Step 2: Run Vitest to confirm failure (RED)**

Run: `$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npm test; $rc=$LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }`
Expected: FAIL (`Cannot find module '../theme'`, `'../speakerColors'`, `'../timeline'`).

- [ ] **Step 3: Configure Tailwind `darkMode: 'class'`, update `index.html` & `client.ts`, and implement `theme.ts`, `speakerColors.ts`, `timeline.ts`**

Update `web/tailwind.config.js`:
```js
/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {},
  },
  plugins: [],
};
```

Update `web/index.html` body class:
```html
  <body class="bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 antialiased selection:bg-indigo-200 dark:selection:bg-indigo-500/40">
```

Update `web/src/api/client.ts`:
- Add optional fields to `JobSummary`:
  ```ts
  duration_seconds?: number | null;
  has_playback?: boolean;
  word_count?: number | null;
  speaker_count?: number | null;
  rtf?: number | null;
  processing_seconds?: number | null;
  ```
- Add `AudioPeaksPayload`:
  ```ts
  export interface AudioPeaksPayload {
    version: number;
    peaks_per_second: number;
    duration_seconds: number;
    peaks: number[];
  }
  ```
- Add method on `Audio2TextClient`:
  ```ts
  getJobPeaks(jobId: string): Promise<AudioPeaksPayload> {
    return this.request(`/jobs/${jobId}/peaks`);
  }
  ```

Create `web/src/lib/theme.ts`:
```ts
export type ThemeMode = "light" | "dark";

export const THEME_STORAGE_KEY = "a2t_theme";

export function getInitialTheme(): ThemeMode {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "dark" || stored === "light") {
      return stored;
    }
  } catch {
    // Ignore storage read errors
  }
  return "light";
}

export function applyTheme(mode: ThemeMode): void {
  const root = document.documentElement;
  if (mode === "dark") {
    root.classList.add("dark");
  } else {
    root.classList.remove("dark");
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore storage write errors
  }
}

export function toggleThemeMode(current: ThemeMode): ThemeMode {
  return current === "light" ? "dark" : "light";
}
```

Create `web/src/lib/speakerColors.ts`:
```ts
export interface SpeakerPalette {
  key: string;
  borderHex: string;
  barPlayedHex: string;
  barUpcomingHex: string;
  capsuleBgLightHex: string;
  capsuleBgDarkHex: string;
  dotClass: string;
  textClass: string;
  badgeClass: string;
  spokenWordClass: string;
  activeWordClass: string;
}

const PALETTES: SpeakerPalette[] = [
  {
    key: "rose",
    borderHex: "#F43F5E",
    barPlayedHex: "#E11D48",
    barUpcomingHex: "#FDA4AF",
    capsuleBgLightHex: "rgba(255, 228, 230, 0.72)",
    capsuleBgDarkHex: "rgba(244, 63, 94, 0.16)",
    dotClass: "bg-rose-500",
    textClass: "text-rose-600 dark:text-rose-300",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-200 dark:border-rose-500/30",
    spokenWordClass: "rounded-sm bg-rose-100/90 text-slate-900 dark:bg-rose-500/25 dark:text-rose-100",
    activeWordClass: "inline-block rounded bg-rose-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-rose-400 dark:text-slate-950",
  },
  {
    key: "indigo",
    borderHex: "#6366F1",
    barPlayedHex: "#4F46E5",
    barUpcomingHex: "#A5B4FC",
    capsuleBgLightHex: "rgba(224, 231, 255, 0.75)",
    capsuleBgDarkHex: "rgba(99, 102, 241, 0.18)",
    dotClass: "bg-indigo-500",
    textClass: "text-indigo-600 dark:text-indigo-300",
    badgeClass: "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-200 dark:border-indigo-500/30",
    spokenWordClass: "rounded-sm bg-indigo-100/90 text-slate-900 dark:bg-indigo-500/25 dark:text-indigo-100",
    activeWordClass: "inline-block rounded bg-indigo-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-indigo-400 dark:text-slate-950",
  },
  {
    key: "emerald",
    borderHex: "#10B981",
    barPlayedHex: "#059669",
    barUpcomingHex: "#6EE7B7",
    capsuleBgLightHex: "rgba(209, 250, 229, 0.75)",
    capsuleBgDarkHex: "rgba(16, 185, 129, 0.16)",
    dotClass: "bg-emerald-500",
    textClass: "text-emerald-600 dark:text-emerald-300",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-200 dark:border-emerald-500/30",
    spokenWordClass: "rounded-sm bg-emerald-100/90 text-slate-900 dark:bg-emerald-500/25 dark:text-emerald-100",
    activeWordClass: "inline-block rounded bg-emerald-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-emerald-400 dark:text-slate-950",
  },
  {
    key: "amber",
    borderHex: "#F59E0B",
    barPlayedHex: "#D97706",
    barUpcomingHex: "#FCD34D",
    capsuleBgLightHex: "rgba(254, 243, 199, 0.78)",
    capsuleBgDarkHex: "rgba(245, 158, 11, 0.16)",
    dotClass: "bg-amber-500",
    textClass: "text-amber-600 dark:text-amber-300",
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-200 dark:border-amber-500/30",
    spokenWordClass: "rounded-sm bg-amber-100/95 text-slate-900 dark:bg-amber-500/25 dark:text-amber-100",
    activeWordClass: "inline-block rounded bg-amber-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-amber-400 dark:text-slate-950",
  },
  {
    key: "violet",
    borderHex: "#8B5CF6",
    barPlayedHex: "#7C3AED",
    barUpcomingHex: "#C4B5FD",
    capsuleBgLightHex: "rgba(237, 233, 254, 0.78)",
    capsuleBgDarkHex: "rgba(139, 92, 246, 0.18)",
    dotClass: "bg-violet-500",
    textClass: "text-violet-600 dark:text-violet-300",
    badgeClass: "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/15 dark:text-violet-200 dark:border-violet-500/30",
    spokenWordClass: "rounded-sm bg-violet-100/90 text-slate-900 dark:bg-violet-500/25 dark:text-violet-100",
    activeWordClass: "inline-block rounded bg-violet-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-violet-400 dark:text-slate-950",
  },
  {
    key: "cyan",
    borderHex: "#06B6D4",
    barPlayedHex: "#0891B2",
    barUpcomingHex: "#67E8F9",
    capsuleBgLightHex: "rgba(207, 250, 254, 0.78)",
    capsuleBgDarkHex: "rgba(6, 182, 212, 0.16)",
    dotClass: "bg-cyan-500",
    textClass: "text-cyan-600 dark:text-cyan-300",
    badgeClass: "bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-500/15 dark:text-cyan-200 dark:border-cyan-500/30",
    spokenWordClass: "rounded-sm bg-cyan-100/90 text-slate-900 dark:bg-cyan-500/25 dark:text-cyan-100",
    activeWordClass: "inline-block rounded bg-cyan-300 px-1 font-semibold text-slate-950 shadow-sm dark:bg-cyan-400 dark:text-slate-950",
  },
];

export function getSpeakerPalette(speakerId: string | null | undefined): SpeakerPalette {
  if (!speakerId) {
    return PALETTES[1]; // Neutral indigo when non-diarized
  }
  const match = speakerId.match(/(\d+)$/);
  let idx = 0;
  if (match) {
    idx = Number(match[1]);
  } else {
    for (let i = 0; i < speakerId.length; i += 1) {
      idx = (idx * 31 + speakerId.charCodeAt(i)) >>> 0;
    }
  }
  return PALETTES[idx % PALETTES.length];
}
```

Create `web/src/lib/timeline.ts`:
```ts
import { SegmentItem, SpeakerInfo } from "../api/client";
import { getSpeakerPalette, SpeakerPalette } from "./speakerColors";

export interface TimelineTrack {
  id: string;
  speakerId: string | null;
  label: string;
  speechSeconds: number;
  palette: SpeakerPalette;
  segments: SegmentItem[];
}

export function timeToPx(seconds: number, pxPerSecond: number): number {
  return Math.max(0, seconds * pxPerSecond);
}

export function pxToTime(px: number, pxPerSecond: number, durationSeconds: number): number {
  if (pxPerSecond <= 0 || durationSeconds <= 0) return 0;
  return Math.max(0, Math.min(durationSeconds, px / pxPerSecond));
}

export function chooseRulerStepSeconds(pxPerSecond: number): number {
  const candidates = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const minSpacingPx = 75;
  for (const step of candidates) {
    if (step * pxPerSecond >= minSpacingPx) {
      return step;
    }
  }
  return 600;
}

export function slicePeaksForInterval(
  peaks: number[],
  peaksPerSecond: number,
  startSec: number,
  endSec: number,
  targetBars: number
): number[] {
  const count = Math.max(1, Math.floor(targetBars));
  if (peaks.length === 0 || peaksPerSecond <= 0 || endSec <= startSec) {
    return new Array<number>(count).fill(0.35);
  }
  const startIdx = Math.max(0, Math.floor(startSec * peaksPerSecond));
  const endIdx = Math.min(peaks.length, Math.max(startIdx + 1, Math.ceil(endSec * peaksPerSecond)));
  const slice = peaks.slice(startIdx, endIdx);
  if (slice.length === 0) {
    return new Array<number>(count).fill(0.25);
  }

  const out: number[] = [];
  for (let b = 0; b < count; b += 1) {
    const from = Math.floor((b * slice.length) / count);
    const to = Math.max(from + 1, Math.floor(((b + 1) * slice.length) / count));
    let maxVal = 0;
    for (let j = from; j < to && j < slice.length; j += 1) {
      if (slice[j] > maxVal) maxVal = slice[j];
    }
    out.push(Math.round(maxVal * 1000) / 1000);
  }
  return out;
}

export function buildTimelineTracks(
  segments: SegmentItem[],
  speakers: SpeakerInfo[],
  speakerNames?: Record<string, string>
): TimelineTrack[] {
  const segBySpeaker = new Map<string, SegmentItem[]>();
  for (const seg of segments) {
    if (!seg.speaker) continue;
    const list = segBySpeaker.get(seg.speaker) || [];
    list.push(seg);
    segBySpeaker.set(seg.speaker, list);
  }

  const speakerIds = speakers.length > 0
    ? speakers.map((s) => s.id)
    : Array.from(segBySpeaker.keys());

  if (speakerIds.length === 0) {
    const totalDur = segments.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0);
    return [
      {
        id: "__audio__",
        speakerId: null,
        label: "Audio",
        speechSeconds: totalDur,
        palette: getSpeakerPalette(null),
        segments,
      },
    ];
  }

  return speakerIds.map((spkId) => {
    const meta = speakers.find((s) => s.id === spkId);
    const spkSegs = segBySpeaker.get(spkId) || [];
    const custom = speakerNames?.[spkId]?.trim() || meta?.name?.trim();
    const speechSeconds =
      meta?.total_speech_seconds ??
      spkSegs.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0);
    return {
      id: spkId,
      speakerId: spkId,
      label: custom || spkId,
      speechSeconds,
      palette: getSpeakerPalette(spkId),
      segments: spkSegs,
    };
  });
}
```

- [ ] **Step 4: Run Vitest to confirm GREEN**

Run: `$env:PATH = (Resolve-Path backend\.venv\Scripts).Path + ';' + $env:PATH; Push-Location web; npm test; $rc=$LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }`
Expected: PASS (`7 test files passed`).

- [ ] **Step 5: Commit Task 2**

```powershell
git add web/tailwind.config.js web/index.html web/src/api/client.ts web/src/lib/theme.ts web/src/lib/speakerColors.ts web/src/lib/timeline.ts web/src/lib/__tests__/theme.test.ts web/src/lib/__tests__/speakerColors.test.ts web/src/lib/__tests__/timeline.test.ts
git commit -m "feat(web): add light/dark theme helpers, speaker palettes, timeline math, and peaks API client"
```

---
