# Draft Notes, NEWS2 and Shift Handover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add private draft notes, a NEWS2 early warning score, and a per-unit shift handover page to the hospital prototype.

**Architecture:** Three domain modules (`domain/drafts.js`, `domain/news2.js`, `domain/handover.js`) that use the existing `db.commit` and permission patterns, plus UI changes in the existing view files and one new view (`ui/handover.js`). New state arrays `drafts` and `handoverNotes` go into `emptyState()`; the existing validity check then reseeds data saved by the previous build.

**Tech Stack:** Plain ES modules in `hospital/`, no build, no dependencies; Node 22 `node:test` (`cd hospital && npm test`); Playwright smoke (`node hospital/tests/e2e/smoke.mjs` from the repo root).

**Spec:** `docs/superpowers/specs/2026-12-25-hospital-drafts-news2-handover-design.md` (base: `docs/superpowers/specs/2026-12-20-hospital-system-prototype-design.md`).

## Global Constraints

- Only files under `hospital/` (and this plan/spec) change. The root pathways app is untouched.
- No dependencies, no build step. UI text only via `el({ text })` / `textContent` — never `innerHTML`.
- Every `<form>` has a `submit` listener that calls `preventDefault()`.
- Every write goes through `db.commit` (audited); draft text and handover text never appear in an audit summary.
- NEWS2 values, bands, colours and response text exactly as the spec's two tables (Scale 1; GCS 15 = Alert 0, GCS < 15 = 3; oxygen = 2).
- NEWS2 response text (exact):
  - low: `Continue routine monitoring (at least every 4–12 hours).`
  - lowMedium: `Urgent ward-based review: registered nurse to inform the medical team.`
  - medium: `Urgent review by a clinician skilled in acute illness; monitor at least hourly.`
  - high: `Emergency assessment by the critical care team; continuous monitoring.`
- Band labels (exact): `Low`, `Low–medium`, `Medium`, `High`. Incomplete set shows `—` with title/label `Incomplete set`.
- Shifts: Day 07–19, Night 19–07, local time — use `shiftWindow(t)` from `src/time.js`.
- Every commit ends with exactly these trailer lines and no other Co-Authored-By line:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and
  `Claude-Session: https://claude.ai/code/session_01CfArBQsdCopEqFFCaspNgU`.

## Review Focus

1. **NEWS2 boundary values** (e.g. RR 8/9, 11/12, 20/21, 24/25; SpO₂ 91/92, 93/94, 95/96; SBP 90/91, 100/101, 110/111, 219/220; HR 40/41, 50/51, 90/91, 110/111, 130/131; Temp 35.0/35.1, 36.0/36.1, 38.0/38.1, 39.0/39.1) score exactly per the table, and decimals such as Temp 38.05 fall in the band a nurse would expect (38.1–39.0 means > 38.0). (Task 2 table test.)
2. **Vitals set missing one parameter** → no score, `—` / `Incomplete set`; trend compares only complete sets. (Task 2 test.)
3. **Another user's drafts** → never listed, never signable or deletable by them. (Task 1 test.)
4. **Handover across midnight** (night shift 19:00–07:00) → doses and notes from 23:00 and 02:00 both appear on the 03:00 handover; a concerns line saved at 18:59 is gone at 19:00. (Task 4 test.)
5. **Discharged or transferred patient** → drafts discarded on discharge; a patient transferred out mid-shift no longer appears on the old unit's handover and does appear on the new one. (Tasks 1 and 4 tests.)

---

### Task 1: Draft notes

**Files:**
- Create: `hospital/src/domain/drafts.js`, `hospital/tests/drafts.test.js`
- Modify: `hospital/src/db.js` (`drafts: []` in `emptyState`), `hospital/src/domain/notes.js` (export the note-building used by `addNote` so `signDraft` reuses it — e.g. `export function buildNote(db, actor, patientId, { kind, type, text })` returning the note object, validated; `addNote` calls it), `hospital/src/domain/patients.js` (discharge removes the patient's drafts in the same commit), `hospital/src/ui/chart-notes.js`, `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- Consumes: `db.commit`, `db.id`, `assertCan`, `getPatient`, `guardActive`, actor `{ id, name, role }` (from sign-in).
- Produces:
  - Draft shape `{ id, patientId, kind, type, text, author: { id, name, role }, createdAt, updatedAt }`.
  - `saveDraft(db, actor, patientId, { id?, kind, type, text }) -> draft` — new draft when `id` absent; otherwise updates that draft (must be the actor's own, same patient). Same permission as the note kind; patient must be active; text must be non-blank. Audit action `draftSave`, summary `Draft <kind> <type> note saved`.
  - `draftsFor(db, actor, patientId, kind) -> draft[]` — only `author.id === actor.id`, newest `updatedAt` first.
  - `deleteDraft(db, actor, draftId) -> void` — own drafts only (`Draft not found` otherwise, including someone else's). Audit `draftDelete`, summary `Draft <kind> <type> note deleted`.
  - `signDraft(db, actor, draftId, { type, text }?) -> note` — optional overrides of the draft's type/text (the form's current values); in ONE commit: push the signed note (signedAt = now) and remove the draft. Audit action `note`, summary `<kind> <type> note signed` (same as `addNote`). Own drafts only.

- [ ] **Step 1: Write the failing tests** in `hospital/tests/drafts.test.js` (use `makeDb`, `DOC`, `NURSE` from helpers; admit a patient with `admitPatient(db, ADMIN, …)`; make a second doctor `{ id: 'doc-2', name: 'Dr. Other', role: 'doctor' }`):
  - `saveDraft creates a private draft and updating it does not duplicate` — save, then save with `{ id }` and new text → `draftsFor(db, DOC, pid, 'doctor')` has length 1 with the new text and a later `updatedAt`; `notesFor(db, pid, 'doctor')` is empty.
  - `another doctor cannot see, delete or sign my draft` — `draftsFor(db, DOC2, …)` is `[]`; `deleteDraft(db, DOC2, d.id)` and `signDraft(db, DOC2, d.id)` throw `/Draft not found/`; `saveDraft(db, DOC2, pid, { id: d.id, … })` throws `/Draft not found/`.
  - `signDraft creates a signed note at sign time and removes the draft` — save at 08:00, `setNow` 09:30, sign with `{ text: 'final text' }` → note `signedAt` is 09:30, text `final text`; drafts empty; last audit action `note`.
  - `draft permissions follow the note kind` — nurse saving a doctor draft throws `/Not permitted/`; doctor saving a nursing draft throws `/Not permitted/`; blank text throws `/Note text is required/`; invalid type throws `/Invalid note type/`.
  - `draft text never appears in the audit` — save `Secret-Draft-Words`, update, delete → `JSON.stringify(db.state.audit)` lacks it.
  - `discharge discards the patient's drafts` — save a draft, `dischargePatient(...)` → `db.state.drafts` has none for that patient; `saveDraft` afterwards throws (patient not active).
  - In `tests/db.test.js`: stored v1 state without `drafts` reseeds (same pattern as the existing staff test).

- [ ] **Step 2: Run to verify failure** — `cd hospital && npm test` → FAIL (`Cannot find module '../src/domain/drafts.js'`).

- [ ] **Step 3: Implement** `drafts.js`, the `buildNote` extraction in `notes.js` (behaviour of `addNote` unchanged; existing notes tests must stay green), `drafts: []` in `emptyState`, and draft removal inside the discharge commit.

- [ ] **Step 4: Run** — `cd hospital && npm test` → all pass.

- [ ] **Step 5: UI in `chart-notes.js`.** When writable: a **My drafts** card above the form (hidden when empty) listing `draftsFor` — each row: type, first line of text, `Saved <fmtDateTime(updatedAt)>`, buttons **Continue**, **Sign**, **Delete** (Delete asks `window.confirm('Delete this draft?')`). **Continue** loads the draft's type and text into the form and remembers its id; the form then shows `Editing draft saved <time>` and a **Cancel** link-button that clears the form. The form gets a **Save draft** button (`type="button"`) next to **Sign note**: saves (create or update), re-renders, shows status `Draft saved`. **Sign note** while editing a draft calls `signDraft(…, { type, text })` instead of `addNote`. Errors via `showError(form, err)` as today. The remembered draft id lives in a module-level `Map` keyed by `patientId|kind` so it survives `ctx.rerender()`; clear it on sign, delete and cancel.

- [ ] **Step 6: Smoke** — add a step after the existing doctor-note step: `doctor saves a draft, it is private, then signs it` — as D1001 on Doctor notes: type `Draft smoke text`, click **Save draft** → `.drafts` lists it and no `.note` card contains it; sign out, sign in N2001, open the same patient's Doctor notes → no `.drafts` element; sign out, sign in D1001, open Doctor notes → **Continue**, change text to `Signed from draft`, **Sign note** → a `.note` shows `Signed from draft` and `.drafts` is gone. Run `node hospital/tests/e2e/smoke.mjs` → all steps `ok`.

- [ ] **Step 7: Commit** — `git add` the files above; message `Add private draft notes that can be signed later`.

---

### Task 2: NEWS2 scoring (domain)

**Files:**
- Create: `hospital/src/domain/news2.js`, `hospital/tests/news2.test.js`
- Modify: `hospital/src/domain/vitals.js` (accept boolean `o2`), `hospital/src/domain/summary.js` (`patientAlerts` adds `news2Band`), `hospital/src/seed.js` (oxygen for some patients), `hospital/tests/vitals.test.js`, `hospital/tests/summary.test.js`, `hospital/tests/seed.test.js`

**Interfaces:**
- Consumes: `vitalsFor(db, patientId)` (vitals sets `{ id, at, by, hr?, sbp?, dbp?, rr?, spo2?, temp?, gcs?, pain?, uo?, o2? }`).
- Produces:
  - `news2(set) -> { total: number, band: 'low'|'lowMedium'|'medium'|'high', parts: { rr, spo2, o2, sbp, hr, consciousness, temp } } | null` — `null` unless rr, spo2, sbp, hr, temp and gcs are all numbers. `o2` missing/false = air.
  - `NEWS2_BANDS = { low: { label: 'Low', colour: 'green', response }, lowMedium: { label: 'Low–medium', colour: 'amber', response }, medium: { label: 'Medium', colour: 'amber', response }, high: { label: 'High', colour: 'red', response } }` with the exact response strings from Global Constraints.
  - `latestNews2(db, patientId) -> { score, at, trend: 'up'|'down'|'same'|null } | null` — `score` is the `news2()` result of the most recent **complete** set; `trend` compares its total with the previous complete set (null if none); `null` when no complete set.
  - `patientAlerts(...)` gains `news2Band: 'medium'|'high'|null` (null for low/lowMedium/none and for discharged patients).
  - `recordVitals` accepts `o2` (boolean; any other value throws `On oxygen must be true or false`); `o2` alone does not count as "at least one vital sign".

- [ ] **Step 1: Write the failing tests** in `hospital/tests/news2.test.js`:
  - `news2 scores each parameter at every band boundary` — a table test: start from a zero-scoring base `{ rr: 16, spo2: 98, sbp: 120, hr: 70, temp: 37.0, gcs: 15 }` and for each row override one field and assert `parts[field]` and `total`:
    rr 8→3, 9→1, 11→1, 12→0, 20→0, 21→2, 24→2, 25→3; spo2 91→3, 92→2, 93→2, 94→1, 95→1, 96→0; sbp 90→3, 91→2, 100→2, 101→1, 110→1, 111→0, 219→0, 220→3; hr 40→3, 41→1, 50→1, 51→0, 90→0, 91→1, 110→1, 111→2, 130→2, 131→3; temp 35.0→3, 35.1→1, 36.0→1, 36.1→0, 38.0→0, 38.05→1, 38.1→1, 39.0→1, 39.1→2; gcs 14→3 (consciousness); `o2: true`→2 (o2).
    Temperature bands use: ≤35.0 → 3; ≤36.0 → 1; ≤38.0 → 0; ≤39.0 → 1; else 2 (so 38.05 → 1).
  - `news2 bands` — total 0 → low; total 4 with no 3 → low; a single 3 (rr 8, total 3) → lowMedium; total 5 → medium; 6 → medium; 7 → high; a single 3 with total 5 → medium.
  - `news2 returns null for an incomplete set` — each of rr, spo2, sbp, hr, temp, gcs removed in turn → `null`.
  - `latestNews2 uses complete sets and reports trend` — record complete (total 1), then incomplete, then complete (total 6) → score.total 6, trend `up`; then complete total 2 → `down`; equal → `same`; single complete set → trend null; none → null.
  - In `vitals.test.js`: `o2` true/false stored; `o2: 'yes'` throws `/On oxygen must be true or false/`; `{ o2: true }` alone throws `/Enter at least one valid vital sign/`.
  - In `summary.test.js`: `news2Band` is `high` for a total-7 latest set, `medium` for 5, `null` for 3 and for no vitals.
  - In `seed.test.js`: across active seed patients, at least one has `latestNews2` band `high` and at least one band `medium` or `lowMedium`; at least one vitals set has `o2: true`.

- [ ] **Step 2: Run to verify failure** — `cd hospital && npm test` → FAIL (missing module / assertions).

- [ ] **Step 3: Implement** `news2.js` (pure functions; thresholds as above), `o2` in `recordVitals`, `news2Band` in `patientAlerts`, and in `seed.js` an optional per-row `o2: true` flag passed into that patient's vitals sets (set it on the sickest ICU and ER rows; adjust that row's vitals only if needed so the seed guarantees hold — existing seed tests must stay green).

- [ ] **Step 4: Run** — `cd hospital && npm test` → all pass.

- [ ] **Step 5: Commit** — message `Add NEWS2 scoring from vitals with oxygen flag`.

---

### Task 3: NEWS2 on screen

**Files:**
- Modify: `hospital/src/ui/chart-clinical.js` (vitals form + table), `hospital/src/ui/board.js`, `hospital/src/ui/chart.js` (header), `hospital/styles.css`, `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- Consumes (Task 2): `news2`, `latestNews2`, `NEWS2_BANDS`, `patientAlerts().news2Band`.
- Produces: CSS classes `news2 news2-green|news2-amber|news2-red`; board column header text `NEWS2`; header element `[data-testid="news2"]`.

- [ ] **Step 1: Smoke first** — add step `NEWS2 shows on the board, header and vitals tab`: sign in N2001, ICU board has a `NEWS2` column and at least one `.news2-red` cell; open that patient → `[data-testid="news2"]` contains `High` and the exact high response text; on the Vitals tab record HR 135, SBP 85, RR 26, SpO₂ 90, Temp 39.5, GCS 13, tick **On oxygen** → the newest vitals row's NEWS2 cell reads `19` (3+3+3+3+2+3+2). Then record only HR 80 → newest row's NEWS2 cell reads `—`. Run the smoke → FAIL at the new step.

- [ ] **Step 2: Vitals tab** — add an **On oxygen** checkbox (`#v-o2`, label "On oxygen") to the vitals form, sent as `o2: checkbox.checked`; add a `NEWS2` column to the vitals table showing `news2(set)?.total` in a `.news2` chip coloured by band, or `—` with `title="Incomplete set"`; add an `O₂` column showing `Yes` when `o2` is true.

- [ ] **Step 3: Board** — add a `NEWS2` column after `Day` showing the latest score chip (or `—`) for active patients; omit the column on the discharged list. Add an alert chip `NEWS2 <total> — <band label>` when `news2Band` is medium or high.

- [ ] **Step 4: Header** — show, when `latestNews2` is not null: `NEWS2 <total>` chip, band label, trend arrow (`↑` up, `↓` down, `→` same, nothing when null), and the band's response text; the element carries `data-testid="news2"`. Show nothing for discharged patients.

- [ ] **Step 5: CSS** — green/amber/red chip styles that keep text contrast ≥ 4.5:1 and do not rely on colour alone (the band label is always next to the colour in the header; the board chip has `title="<band label>"`).

- [ ] **Step 6: Run** — `cd hospital && npm test && cd .. && node hospital/tests/e2e/smoke.mjs` → all pass / all `ok`.

- [ ] **Step 7: Commit** — message `Show NEWS2 on the unit board, patient header and vitals tab`.

---

### Task 4: Shift handover

**Files:**
- Create: `hospital/src/domain/handover.js`, `hospital/src/ui/handover.js`, `hospital/tests/handover.test.js`
- Modify: `hospital/src/db.js` (`handoverNotes: []` in `emptyState`), `hospital/src/roles.js` (`handover: ['nurse', 'doctor']`), `hospital/src/ui/app.js` (route + top-bar link), `hospital/styles.css` (print stylesheet), `hospital/tests/e2e/smoke.mjs`, `hospital/README.md`, `hospital/tests/db.test.js`, `hospital/tests/roles.test.js`

**Interfaces:**
- Consumes: `listUnit`, `currentStay`, `shiftWindow`, `latestNews2`, `NEWS2_BANDS`, `flagVitals`, `vitalsFor`, `patientAlerts`, `bundleStatus`, `notesFor`, `marFor` / `db.state.doses`, `db.state.orders` with open statuses, `can`.
- Produces:
  - Handover note shape `{ id, patientId, shiftStart (ISO), text, author: { name, role }, at }`.
  - `saveHandoverNote(db, actor, patientId, text) -> note` — `assertCan(actor, 'handover')`, patient active, text trimmed; empty text allowed (clears). Stored for `shiftWindow(db.now()).start`. Audit action `handoverNote`, summary `Handover concerns updated` (never the text).
  - `handoverFor(db, unit, now) -> { shift: { start, end, label }, patients: Card[] }` where Card = `{ patient, bed, news2 (latestNews2 result), abnormalVitals: { field, value, flag }[] (from the latest vitals set), abnormalLabs: string[], doses: { drug, outcome, note, at }[] (this shift), pendingOrders: string[], bundleItems: { bundle, item, state }[] (state due|overdue), lastNotes: { doctor: string|null, nursing: string|null } (first line of the latest signed note signed this shift), concerns: note|null (latest for this patient and this shift) }`. Patients = `listUnit(db, unit)` active patients in bed order.

- [ ] **Step 1: Write the failing tests** in `hospital/tests/handover.test.js`:
  - `handover lists the unit's active patients in bed order with their shift data` — admit two ICU patients (ICU2, ICU1), record vitals (one abnormal), give a dose at 09:00, sign a nursing note at 10:00, place a lab order; at 11:00 `handoverFor(db, 'icu', now)` → patients ordered ICU1, ICU2; the dose, note first line, pending order and abnormal vital appear on the right card; `shift.label` `Day`.
  - `night shift spans midnight` — at 03:00, doses at 23:00 (previous day) and 02:00 both appear; a dose at 18:30 the previous day does not.
  - `concerns line is per shift` — save at 18:59 → present at 18:59; at 19:00 `concerns` is null; saving twice in one shift keeps only the latest in the card (`text` second value, author and time of second save).
  - `transferred patient moves to the new unit's handover` — transfer ICU→ward mid-shift → absent from `handoverFor(db,'icu')`, present on `ward`.
  - `saveHandoverNote permissions and audit` — pharmacist throws `/Not permitted/`; discharged patient throws; audit summary is `Handover concerns updated` and `JSON.stringify(audit)` lacks the text.
  - `db.test.js`: stored v1 state without `handoverNotes` reseeds. `roles.test.js`: `can('nurse','handover')`, `can('doctor','handover')` true; `can('pharmacist','handover')` false.

- [ ] **Step 2: Run to verify failure** — `cd hospital && npm test` → FAIL.

- [ ] **Step 3: Implement** `domain/handover.js`, `handoverNotes: []`, the `handover` permission.

- [ ] **Step 4: Run** — `cd hospital && npm test` → all pass.

- [ ] **Step 5: UI** — `ui/handover.js` `handoverView(ctx, root, { unit })` registered at `/handover/:unit`; top-bar link `Handover` (→ `/handover/icu` for nurses/doctors; only when `can(role,'handover')`). Page: heading `Handover — <Unit label>`, subheading `<Day|Night> shift <hh:mm>–<hh:mm>`, unit tabs ER / Ward / ICU, a **Print** button (`window.print()`), then one `article.handover-card` per patient with the Card fields (empty lists show `None`; NEWS2 chip with band label and trend arrow). Each card has a one-line `Concerns / plan` form (`input` + **Save**) prefilled with the current text, showing `Saved by <name> at <hh:mm>` when present; saving re-renders. Unknown unit → `Unknown unit` like the board. A patient name links to the chart.
- [ ] **Step 6: Print stylesheet** — `@media print`: hide `#topbar`, buttons, unit tabs, the banner's close controls (keep the prototype banner text), and form inputs (show the saved concerns text instead); `article.handover-card { break-inside: avoid; }`; black text on white.

- [ ] **Step 7: Smoke** — add step `nurse writes a handover concern and it shows on the handover page`: sign in N2001, click `Handover` → ICU cards count equals ICU board rows; type `Watch lactate` in the first card's concerns, **Save** → card shows `Watch lactate` and `Saved by Nurse Brindle Fenn`; sign in P3001 → no `Handover` link in the top bar. Run the full smoke → all `ok`.

- [ ] **Step 8: README** — add sections: **Draft notes** (Save draft, private, sign later, discarded on discharge), **NEWS2** (where it shows, the on-oxygen box, GCS-based consciousness, incomplete sets score "—", Scale 1 only), **Shift handover** (who, what is on a card, concerns line per shift, Print). Note that loading this version replaces data saved by the previous version with fresh demo data.

- [ ] **Step 9: Run everything** — `cd hospital && npm test && cd .. && node hospital/tests/e2e/smoke.mjs` → all pass / all `ok`.

- [ ] **Step 10: Commit** — message `Add per-unit shift handover page with concerns and print view`.
