---
name: Audio2text
description: Private, offline transcription for a team; the sound becomes text without leaving the building.
colors:
  violeta-audio2text: "#7c3aed"
  violeta-audio2text-deep: "#6d28d9"
  violeta-audio2text-soft: "#a78bfa"
  violeta-audio2text-wash: "#f5f3ff"
  ink-canvas: "#faf9fc"
  ink-surface: "#ffffff"
  ink-line: "#e7e6ee"
  ink-field-border: "#a29fb3"
  ink-muted-text: "#545165"
  ink-body-text: "#403d51"
  ink-strong-text: "#181526"
  ink-night-canvas: "#080513"
  ink-night-surface: "#181526"
  ink-night-line: "#292637"
  review-amber: "#b45309"
  review-amber-night: "#fbbf24"
  search-yellow: "#fef08a"
  danger-rose: "#e11d48"
  done-emerald: "#047857"
typography:
  page-title:
    fontFamily: "ui-sans-serif, system-ui, sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji'"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.33
    letterSpacing: "-0.025em"
  transcript:
    fontFamily: "ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.75
  body:
    fontFamily: "ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.43
  label:
    fontFamily: "ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.33
  timecode:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.33
    fontFeature: "'tnum' 1"
rounded:
  sm: "2px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  2xl: "16px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.violeta-audio2text}"
    textColor: "{colors.ink-surface}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: "8px 14px"
  button-primary-hover:
    backgroundColor: "{colors.violeta-audio2text-deep}"
  button-secondary:
    backgroundColor: "{colors.ink-surface}"
    textColor: "{colors.ink-body-text}"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    padding: "8px 12px"
  toggle-pressed:
    backgroundColor: "{colors.violeta-audio2text-wash}"
    textColor: "{colors.violeta-audio2text-deep}"
    rounded: "{rounded.full}"
    padding: "4px 12px"
  input:
    backgroundColor: "{colors.ink-surface}"
    textColor: "{colors.ink-strong-text}"
    rounded: "{rounded.lg}"
    padding: "8px 12px"
  card:
    backgroundColor: "{colors.ink-surface}"
    rounded: "{rounded.xl}"
    padding: "16px"
  privacy-note:
    backgroundColor: "{colors.violeta-audio2text-wash}"
    textColor: "{colors.ink-strong-text}"
    typography: "{typography.label}"
    rounded: "{rounded.lg}"
    padding: "8px 12px"
---

# Design System: Audio2text

## Overview

**Creative North Star: "La onda que se vuelve texto"**

Everything in Audio2text is about one transformation: a recording, a wave of sound, becomes text a team can read, correct and trust. The logo draws it (a violet ribbon wave that turns into a page) and the interface keeps telling that story quietly: the wave reappears where sound is waiting or being processed (the upload drop zone, an empty list, a job that is running), and disappears once there is text, because from then on the transcript is the work surface.

The interface is an operating tool, not a showcase. It is calm, dense where reading needs it and spare everywhere else: neutral ink surfaces with a faint violet cast, one violet for action and the current state, and a small set of signal colors that always mean the same thing. Identity comes from coherence (the same violet as the logo, the same wave, the privacy promise always in sight) rather than from decoration.

The promise that nothing leaves the team's machines is part of the visual system: it is stated where it matters (the sidebar, the login, the export panel) in the brand's own voice, never as a marketing banner.

**Key Characteristics:**
- One brand violet, the logo's, for primary actions, focus, selection and "you are here".
- Neutrals tinted toward the brand hue, with the same lightness steps as Tailwind's slate so contrast never changed.
- Flat surfaces separated by tone and hairline borders; shadows only for what floats.
- The wave motif marks sound in transit (upload, queue, processing), never decoration on text.
- Signal colors are reserved: amber for "to review", yellow for search, voices never use either.

## Colors

A single violet against violet-tinted inks, with reserved signal colors that never double as voice colors.

### Primary
- **Violeta Audio2text** (#7c3aed): primary buttons, links, focus rings, pressed toggles, the active sidebar item, progress fills (as a gradient from #8b5cf6 to #6d28d9, or #8b5cf6 to #c4b5fd at night). White on it reads at 5.7:1.
- **Violeta Audio2text deep** (#6d28d9): hover of primary buttons and violet text on light surfaces (7.1:1 on white).
- **Violeta Audio2text soft** (#a78bfa / #c4b5fd): violet text and icons on night surfaces (6.6:1 and 9.7:1 on #181526).
- **Violeta Audio2text wash** (#f5f3ff, at night violet at 10 to 15 % opacity): pressed toggles, the privacy note, the dragging state of the drop zone.

### Neutral
- **Ink canvas / night canvas** (#faf9fc / #080513): page background.
- **Ink surface / night surface** (#ffffff / #181526): panels, cards, dialogs, the editor's text area.
- **Ink line / night line** (#e7e6ee / #292637): hairline borders and dividers.
- **Ink field border** (#a29fb3 light; #545165 at night): input and control outlines.
- **Ink muted, body and strong text** (#545165, #403d51, #181526; at night #a29fb3, #d4d2de, #ffffff): hints, body copy, headings.

### Signals
- **Review amber** (#b45309 light, #fbbf24 night): fragments to review (flag and counter; the wavy underline is #d97706 light and #fbbf24 night; timeline triangles), "cancelling" progress.
- **Search yellow** (#fef08a fill, yellow at 35 % at night; #a16207 / #fde047 timeline bars): search matches; the current match is an amber fill (#fcd34d) with an amber outline.
- **Danger rose** (#e11d48): destructive actions and errors.
- **Done emerald** (#047857 light, #34d399 night): completed jobs.
- **Voices**: rose, blue, emerald, fuchsia, cyan and lime (500 for dots and timeline borders, 700/300 for names). Transcripts without separated voices use the brand violet.

### Named Rules
**The One Violet Rule.** The brand violet means "act here" or "this is where you are". It is never a voice color and never a status color.

**The Reserved Signals Rule.** Amber and yellow only mean "to review" and "search match". No voice, badge or decoration may use them, so a mark in the text is never ambiguous.

**The Shape Plus Color Rule.** A signal is never told apart by color alone: review is a wavy underline and a triangle, a search match is a fill and a bar, an edited fragment carries a pencil.

## Typography

**Body Font:** the system sans stack (`ui-sans-serif, system-ui, sans-serif`), chosen so the app loads nothing from outside the server and reads natively on Windows and Linux.
**Label-Mono Font:** the system monospace stack, with tabular figures, for time codes, durations and file-format chips.

### Hierarchy
- **Page title** (700, 1.5rem, line-height 1.33, tracking -0.025em): one per view ("Transcripciones", "Nueva transcripción").
- **Transcript** (400, 1rem, line-height 1.75, measure up to 56rem): the text being read and corrected; the largest reading size in the app.
- **Body** (400 to 600, 0.875rem, line-height 1.43): controls, lists, dialogs.
- **Label** (500, 0.75rem, line-height 1.33): hints, metadata lines, panel notes.
- **Timecode** (400 to 600, 0.75rem monospace, tabular): paragraph times, player clock, timeline ruler (11px on canvas).

## Layout

- App shell: a left sidebar (expanded 240px, collapsed 68px), and a main area. The editor collapses the sidebar to give the text the room.
- Reading column: the transcript sits in a centered column of up to 56rem (72rem when original and translation are side by side), with a 150px gutter for voice and time. Toolbars above the text share the column's width, so controls sit over what they change.
- "Ambos" (original and translation) goes side by side only when the text pane is at least 880px wide; otherwise the translation stacks under each paragraph.
- Spacing follows a 4px base (4, 8, 16, 24, 32). Lists and controls are compact; the transcript breathes (20 to 24px between paragraphs).
- Breakpoints are Tailwind's defaults (640, 768, 1024, 1280px). The speakers panel opens on its own only from 1280px; on phones the timeline tracks start hidden and the view toolbar scrolls sideways in one row.

## Elevation & Depth

Flat by tone. Layers are told apart by background (canvas, surface, wash) and 1px hairlines; nothing at rest casts a shadow beyond a faint lift on buttons.

**Shadow Vocabulary**
- **Hairline lift** (`0 1px 2px 0 rgb(0 0 0 / 0.05)`): primary buttons, the floating pencil, and the few standalone forms that sit alone on the canvas (the upload form, the processing card).
- **Floating** (`0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)`): menus, the export panel, the selection bar, and the login card alone on an empty page.
- **Modal** (`0 25px 50px -12px rgb(0 0 0 / 0.25)`): dialogs over a dimmed backdrop.

**The Only What Floats Rule.** A shadow means "this is above the page" (a menu, a popover, a dialog). List rows, panels and the cards inside a view stay flat.

## Shapes

Gently rounded, never pill-shaped containers: controls and inputs at 8px, cards and panels at 12px, dialogs and standalone forms at 16px, small inline marks at 2 to 6px. Full rounding is reserved for toggles and filter chips, voice dots and the play button. Borders are 1px hairlines; the drop zone is the only dashed border (2px), because it is waiting for a file.

The wave (see Components) is the one organic form in the system.

## Components

### Buttons
Quiet and specific: a verb on every label.
- **Primary** (Violeta Audio2text, white text, 8px radius, 8px 14px, semibold 0.875rem): one per view region ("Exportar", "Transcribir", "Descargar"). Hover deepens to #6d28d9; disabled at 50 % opacity.
- **Secondary** (surface, 1px #d4d2de border, ink body text): everything else that acts. Hover tints the surface.
- **Ghost icon** (36px square, no border): toolbar icons with a name for screen readers and a tooltip.
- **Focus**: a 2px violet ring offset by 2px from the surface, on every control.

### Toggles and filter chips
Fully rounded pills. Pressed: violet wash, violet border (#c4b5fd), deep violet text. Unpressed: surface with a field border.

### Inputs
Surface background, 1px field border, 8px radius. Focus turns the border violet and adds a solid 2px violet ring (no translucent glow). Labels always visible above the field; placeholders are examples.

### Cards and list rows
12px radius, surface background, 1px hairline, no shadow. The jobs list row: selection box, favorite, media icon in a violet-washed square, name and metadata, status with a colored dot, actions menu.

### Navigation
The sidebar: active item on a violet wash with strong text; inactive items in body ink. The privacy note sits above the utilities: a violet-washed block with a shield ("Sin nube. Todo se procesa en este servidor."), reduced to the shield with a tooltip when collapsed.

### Signature: the wave
A two-stroke sine ribbon drawn in a violet gradient (#c4b5fd to #6d28d9; #a78bfa to #c4b5fd at night), decorative and hidden from screen readers. It appears where sound is waiting or in transit: the upload drop zone, the empty jobs list, and, animated (2.4s linear slide, still under reduced motion), next to the stage of a running job.

### Signature: review and search marks
Fragments to review carry an amber wavy underline in the text and an amber triangle on the timeline ruler; search matches are a yellow fill in the text and a yellow bar on the ruler; the current match adds an outline. Edited fragments carry a small violet pencil that opens the original.

## Do's and Don'ts

### Do:
- **Do** use the brand violet (#7c3aed, hover #6d28d9) for the one primary action of a region and for focus.
- **Do** keep the privacy promise visible where it matters, worded as a fact ("Sin nube. Todo se procesa en este servidor.").
- **Do** use the wave only for sound waiting or in transit, and keep it decorative (`aria-hidden`).
- **Do** pair every signal color with a shape (wavy underline, triangle, bar, pencil).
- **Do** keep both themes: every color above has a light and a night value.

### Don't:
- **Don't** give a voice the brand violet, amber or yellow; the voice palette is rose, blue, emerald, fuchsia, cyan and lime.
- **Don't** add shadows to list rows, panels or cards inside a view; shadows are for what floats (menus, popovers, dialogs).
- **Don't** load fonts, images or scripts from outside the server; the system font stacks are deliberate.
- **Don't** put the wave on or around the transcript text; once there is text, the text leads.
- **Don't** use translucent focus glows; focus is a solid 2px violet ring.
