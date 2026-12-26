# Hospital ICU Section Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the ICU its own tools in the hospital prototype:
- a 24-hour ICU chart (vitals, RASS, ventilator, drips, fluid balance);
- continuous infusions with rate changes;
- lines and tubes with days in place;
- ICU board columns and an ICU block on handover cards.

**Architecture:**
- **Domain modules** (pure, tested with `node --test`) record and read the new data through `db.commit`:
  - `domain/devices.js`
  - `domain/infusions.js`
  - `domain/icu-entries.js` (fluids, ventilator, void)
  - `domain/icu.js` (grid assembly and summaries)
- **UI:** a new chart tab `ui/chart-icu.js` renders the grid from `icuDay(...)`. The board and handover read `icuSummary(...)`.

**Tech Stack:** plain ES modules, no build, no dependencies; `node --test`; Playwright smoke test (`hospital/tests/e2e/smoke.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-26-hospital-icu-design.md` (binding; the plan argues from it).

## Global Constraints

- **Allowed paths:** only `hospital/` and `docs/` change. The root pathways app (index.html, sw.js, src/, pathways/, styles.css at repo root) is never modified.
- **No dependencies, no build step.** Tests: `cd hospital && npm test`; smoke: `node hospital/tests/e2e/smoke.mjs` from the repo root.
- **State writes:** every write goes through `db.commit(actor, action, patientId, summary, mutate)`, and permission is checked in the domain with `assertCan`. Discharged patients are read-only (`guardActive`).
- **New arrays and reseeding:** the new state arrays `fluids`, `ventSettings` and `infusionRates` are added to `emptyState()` in `src/db.js`. Older saved data then reseeds automatically.
- **Audit summaries** are fixed strings, plus values from fixed lists or the doctor's drug name. They never contain free text:
  - `Fluid recorded: in, IV fluids, 250 mL`
  - `Ventilator settings recorded`
  - `Infusion rate changed: <drug>`
  - `Entry marked entered in error: <fluid|ventilator|rate>`
  - `Event started: Central line (R IJ)`
- **ICU day:** 07:00–07:00 local time (`dayWindow` in `src/time.js`). Hour columns run 07 … 06.
- **Entry time limits:** entries may be timed in the current ICU day or the previous one, never in the future.
- **Fluid categories:**
  - In: `IV fluids`, `Enteral feed`, `Oral`, `Blood products`, `Other in`.
  - Out: `Urine`, `Drain`, `NG / gastric`, `Stool`, `Other out`.
  - Amounts are whole mL from 1 to 5000.
- **Ventilator modes:** `AC/VC`, `AC/PC`, `SIMV`, `PSV`, `CPAP`, `Other`. Fields: FiO₂ %, PEEP cmH₂O, Vt mL, set rate, and pressure support (optional, or null).
- **RASS:** an integer from −5 to +4, optional on vitals, never range-flagged, not part of NEWS2.
- **Devices:**

  | Type | Status | Label | Board label | Review after (days) |
  |---|---|---|---|---|
  | `intubated` | existing | | ETT | 7 |
  | `central_line` | existing | | CVC | 7 |
  | `urinary_catheter` | existing | | IDC | 3 |
  | `arterial_line` | new | "Arterial line" | Art | 7 |
  | `feeding_tube` | new | "Feeding tube (NG/OG)" | NGT | 14 |

  - Day 1 is the insertion calendar date, local time.
  - The "review" flag shows once the day count reaches `reviewAfterDays`.
- **Permissions** (added in `src/roles.js`): `fluids`, `ventilator` and `titrate` go to nurse and doctor. Continuous orders use the existing `order` permission; RASS uses `vitals`.
- **Showing time:** anything shown outside the grid (board, handover) carries its recorded time.
- **Commit trailer:** every commit message ends with exactly these two lines, and no other Co-Authored-By line:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01CfArBQsdCopEqFFCaspNgU`

## Review Focus

1. **An ICU day crossing midnight:** an entry at 02:30 belongs in column 02 of the day that started at 07:00 the day before, never the next day's grid. Tested in Task 4.
2. **Voided entries:** a voided rate, fluid or ventilator entry must drop out of every total, the infusion volume, the current settings, the board and handover. Voiding the latest rate restores the previous rate from its time. Tested in Tasks 2, 3 and 4.
3. **Infusion volume across a rate change mid-hour, and the current hour:** for example, 5 mL/h from 07:00, changed to 8 mL/h at 07:30, read at 07:45 = 2.5 + 2 = 4.5, rounded to 5 mL (rounding is per hour, half up). A paused rate (0) adds nothing; a discontinued infusion stops at its discontinue time. Tested in Task 2.
4. **Discharge with a running infusion:** discharge discontinues every running infusion at the discharge time, in the same commit. A rejected or never-verified continuous order never runs. Tested in Task 2.
5. **A ventilator entry or late-charted line:**
   - A ventilator entry is refused without an active intubated event.
   - Device insertion time can be up to 14 days back. Day counts use the insertion time, bundles start at the recording time, and a future insertion time is refused.

   Tested in Tasks 1 and 3.

---

### Task 1: Devices, RASS, new state arrays and permissions

**Files:**
- Modify: `hospital/src/data/bundles.js` (EVENT_TYPES + DEVICES)
- Modify: `hospital/src/domain/bundles.js` (`startEvent` options)
- Create: `hospital/src/domain/devices.js`
- Modify: `hospital/src/domain/vitals.js` (rass)
- Modify: `hospital/src/db.js` (emptyState arrays)
- Modify: `hospital/src/roles.js` (fluids, ventilator, titrate)
- Modify: `hospital/src/ui/chart-bundles.js` (site and insertion-time inputs when starting an event)
- Modify: `hospital/src/ui/chart-clinical.js` (RASS input; UO hidden while the patient is in ICU; RASS column in the vitals table)
- Test: `hospital/tests/devices.test.js`, `hospital/tests/vitals.test.js`, `hospital/tests/db.test.js`, `hospital/tests/roles.test.js`

**Interfaces:**
- Produces:
  - `DEVICES: { [eventType]: { short: string, reviewAfterDays: number, sites: string[] } }` in `data/bundles.js`. Sites:
    - `central_line`: `['R IJ','L IJ','R subclavian','L subclavian','R femoral','L femoral']`
    - `arterial_line`: `['R radial','L radial','R femoral','L femoral','R brachial','L brachial']`
    - `intubated`: `['Oral ETT','Nasal ETT','Tracheostomy']`
    - `urinary_catheter`: `['Urethral','Suprapubic']`
    - `feeding_tube`: `['NG','OG','NJ']`
  - `startEvent(db, actor, patientId, type, { site, insertedAt } = {})`. It stores `event.site` (string or null) and `event.insertedAt` (ISO; defaults to `at`). Bundle instances still start at `at`.
  - `deviceDay(event, now): number`: calendar days from `insertedAt`, starting at 1.
  - `devicesFor(db, patientId, now): Array<{ id, type, label, short, site, insertedAt, day, review: boolean }>`: active device events, in insertion order.
  - `deviceText(d): string`, e.g. `'CVC R IJ d3'`, or `'CVC d8 · review'` when flagged.
  - Vitals sets may carry `rass`.
  - `cleanVitals(v): object` exported from `vitals.js`: the validation `recordVitals` uses (throws the same messages), reused by Task 3.
  - `recordVitals(db, actor, patientId, v, at = now)`: optional `at` (Date) within the current or previous ICU day and not in the future (same messages as Task 3's `assertEntryTime`; define that check in `vitals.js` as `assertEntryTime(db, t)` and export it, and Task 3 imports it).

- [ ] **Step 1: Write failing tests.** In `devices.test.js`:
  - `startEvent stores site and insertedAt, bundles start at record time`:
    - Central line with site `'R IJ'` and `insertedAt` 3 days earlier.
    - Assert `event.site === 'R IJ'`.
    - The CLABSI instance `startedAt` equals the record time.
  - `startEvent refuses unknown site, future insertedAt, insertedAt older than 14 days`: each throws.
  - `deviceDay counts calendar days from 1`:
    - Inserted 2026-12-19 16:00, now 2026-12-20 08:00 → 2.
    - Same instant → 1.
  - `devicesFor flags review at reviewAfterDays`: a urinary catheter on day 3 has `review` true; on day 2 it is false.
  - `deviceText formats`: `'CVC R IJ d3'`; with review → `'IDC d3 · review'`; a null site omits the site.
  - `audit summary includes site`: the last audit entry's summary is `'Event started: Central line (R IJ)'`.

  In `vitals.test.js`:
  - `rass accepted -5..4 integers, rejects 5, -6, 1.5`.
  - `rass never flagged`: `flagVitals({rass:-4})` → `{}`.
  - `news2 ignores rass`.

  - `recordVitals with at stores that time; refuses future and older than previous ICU day`.

  In `db.test.js`: `state missing fluids/ventSettings/infusionRates reseeds`.

  In `roles.test.js`: nurse and doctor can do `fluids`, `ventilator` and `titrate`; pharmacist, lab and admin cannot.
- [ ] **Step 2: Run** `cd hospital && npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - **Event types:** add `arterial_line` ("Arterial line") and `feeding_tube` ("Feeding tube (NG/OG)") to `EVENT_TYPES`. They start no bundles.
  - **RASS:** add `rass` to the validated vitals fields without adding it to `VITAL_RANGES` flagging. Use a separate integer check.
  - **Chart Bundles tab:** when starting an event that has `DEVICES[type]`, show a site select (with an optional "—") and an optional "Inserted at" datetime-local input.
  - **Vitals form:** add a RASS select (−5…+4, plus blank). When `currentStay(patient).unit === 'icu'`, do not render the UO input.
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `Add device sites, insertion time and days in place; add RASS`.

### Task 2: Continuous infusions

**Files:**
- Create: `hospital/src/domain/infusions.js`
- Modify: `hospital/src/domain/orders.js` (validate `continuous`, `startRate`)
- Modify: `hospital/src/domain/pharmacy.js`:
  - `verifyMed` writes the first rate when the order is continuous;
  - `recordDose` refuses continuous orders.
- Modify: `hospital/src/domain/patients.js` (discharge discontinues running infusions)
- Modify: `hospital/src/ui/chart-meds.js`:
  - the **Continuous infusion** checkbox and start rate in the order form;
  - an **Infusions** section with current rate, last change time, rate history, a "Change rate" form (titrate permission), and "Entered in error" on rate entries.
- Test: `hospital/tests/infusions.test.js`, `hospital/tests/pharmacy.test.js`, `hospital/tests/patients.test.js`

**Interfaces:**
- Consumes: `voidEntry` from Task 3. To avoid a dependency, this task implements rate voiding as `voidRate(db, actor, rateId)` in `infusions.js`. Task 3's `voidEntry` delegates to it for `kind === 'rate'`.
- Produces:
  - Med order details may include `continuous: true` and `startRate: number` (mL/h, > 0, ≤ 999). When `continuous` is set, `frequency` is stored as `'continuous'`.
  - `isRunning(order, t): boolean`: verified, `verifiedAt ≤ t`, and not discontinued or cancelled at or before t.
  - `recordRate(db, actor, orderId, rate, at = now)`:
    - Permission `titrate`; rate from 0 to 999.
    - The order must be continuous and running at `at`.
    - `at` must fall within the entry time limits and be no earlier than `verifiedAt`.
    - Pushes `{id, patientId, orderId, at, by, rate}` to `infusionRates`.
  - `voidRate(db, actor, rateId)`:
    - Permission `titrate`; sets `voidedAt` and `voidedBy`.
    - Refuses to void the initial rate written at verification. Correct it with a new rate instead.
  - `rateAt(db, orderId, t): number|null`: the rate of the latest non-voided entry at or before t, or null if not running.
  - `infusionVolume(db, orderId, from, to): number`: unrounded mL over [from, to), clamped to the running interval.
  - `infusionsFor(db, patientId, now): Array<{ order, rate, since, paused: boolean }>`: running continuous orders.

- [ ] **Step 1: Write failing tests** in `infusions.test.js`:
  - `continuous order requires startRate`: frequency is stored as `'continuous'`.
  - `verify writes initial rate at verifiedAt`.
  - `rejected continuous order never runs`: `infusionsFor` is empty.
  - `rateAt follows changes; void restores previous rate`:
    - Verified at 07:00 at 5 mL/h; changed to 8 at 07:30.
    - At 07:45 the rate is 8.
    - After voiding the 8, the rate at 07:45 is 5.
  - `infusionVolume mid-hour change`: with the times above, `infusionVolume(07:00, 07:45)` = 4.5.
  - `paused adds nothing`: rate 0 from 08:00 to 09:00 gives volume 0 for that hour.
  - `discontinue stops volume`.
  - `recordRate refuses: future time, older than previous ICU day, non-continuous order, rate 1000, no titrate permission`.
  - `recordDose refuses continuous order` (in `pharmacy.test.js`).
  - `discharge discontinues running infusion at discharge time` (in `patients.test.js`):
    - `status` becomes `'discontinued'` and `discontinuedAt` equals the discharge time.
    - The volume after discharge is 0.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - **Volume:** a piecewise sum over the non-voided rate entries, clipped to [from, to) and to the running interval.
  - **Discharge:** in the discharge commit, for each verified continuous order, set `status = 'discontinued'`, `discontinuedAt = at` and `discontinuedBy`.
  - **UI:** the Medications tab lists continuous orders under **Infusions**, not in the dose list, and never offers "Give dose" for them.
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `Add continuous infusions with rate changes`.

### Task 3: Fluids, ventilator settings, entered-in-error

**Files:**
- Create: `hospital/src/domain/icu-entries.js`
- Test: `hospital/tests/icu-entries.test.js`

**Interfaces:**
- Consumes: `voidRate` (Task 2) and `devicesFor` (Task 1).
- Produces:
  - `FLUID_IN` and `FLUID_OUT` (arrays of the category strings from Global Constraints); `VENT_MODES`.
  - `assertEntryTime(db, t)` (imported from `vitals.js`, Task 1):
    - Throws `'Time cannot be in the future'` if t > now.
    - Throws `'Entries are limited to the current and previous ICU day'` if t < `dayWindow(now).start − 24h`.
  - `recordHourlyObs(db, actor, patientId, { hour, vitals, urineMl })`:
    - One commit. `vitals` is cleaned with `cleanVitals` and stored as a vitals set at the hour's start, or at now if `hour` is in the current hour (needs `vitals`). `urineMl`, when given, is stored as a fluid `out, Urine` entry for that hour (needs `fluids`).
    - At least one of the two is required: `'Enter at least one observation'`.
    - Audit summary: `Hourly observations recorded: <vitals field names>, urine`, listing only what was given.
  - `recordFluid(db, actor, patientId, { dir, category, ml, hour })`:
    - `hour` is any Date; it is stored as the ISO of the hour start, and the time limits apply to that hour start.
    - Permission `fluids`.
  - `recordVent(db, actor, patientId, { mode, fio2, peep, vt, rate, ps = null, at = now })`:
    - Permission `ventilator`.
    - Requires an intubated event active at `at`.
    - Ranges: fio2 21–100; peep 0–30; vt 100–1500; rate 0–60; ps null or 0–40.
  - `ventAt(db, patientId, t)`: the latest non-voided settings at or before t while intubated is active at t; otherwise null.
  - `voidEntry(db, actor, kind, id)`:
    - `kind` is `'fluid'`, `'ventilator'` or `'rate'`.
    - Permission per kind: `fluids`, `ventilator` or `titrate`. `'rate'` delegates to `voidRate`.
    - Refuses an already-voided entry, or an entry older than the time limits.

- [ ] **Step 1: Write failing tests:**
  - `recordFluid stores hour start and validates`:
    - 07:40 is stored as 07:00.
    - Refuses `ml` 0, 5001 and 2.5, an unknown category, and a category from the wrong direction.
    - Audit: `'Fluid recorded: in, IV fluids, 250 mL'`.
  - `entry time limits`: a future hour throws; two days back throws; the previous ICU day is accepted.
  - `recordVent requires active intubation`: refused before the event starts; accepted after.
  - `ventAt returns latest non-voided`: voiding the latest restores the earlier settings; after the intubated event ends, it returns null.
  - `voidEntry marks, excludes, audits`:
    - Sets `voidedAt` and `voidedBy`.
    - The audit summary is `'Entry marked entered in error: fluid'`.
    - A second void throws.
  - `recordHourlyObs stores vitals at hour start and urine in one commit`:
    - Hour 03:00 while now is 09:00 → the vitals set is at 03:00, there is a Urine fluid entry with hour 03:00, and exactly one audit entry is added.
    - Current hour → the vitals `at` is now.
    - Empty input throws.
  - `permissions`: a pharmacist cannot record a fluid or vent entry.
  - `discharged patient read-only`.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** in `icu-entries.js`.
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `Add fluid balance and ventilator entries with entered-in-error`.

### Task 4: ICU grid assembly and summaries

**Files:**
- Create: `hospital/src/domain/icu.js`
- Test: `hospital/tests/icu.test.js`

**Interfaces:**
- Consumes: `vitalsFor`, `infusionsFor`, `rateAt`, `infusionVolume`, `ventAt`, `devicesFor`, `FLUID_IN`, `FLUID_OUT`, `dayWindow`.
- Produces:
  - `icuDay(db, patientId, dayStart, now)`. The returned object:
    ```
    { start, end, hours: Date[24],
      vitals: { [field]: (number|null)[24] },   // hr, sbp, dbp, rr, spo2, temp, gcs, rass; latest per hour
      vent: { cells: (object|null)[24], changed: boolean[24] } | null,   // null if never ventilated that day
      infusions: [{ orderId, label, cells: (number|null)[24], changed: boolean[24] }],
      intake: { [category]: number[24], Infusions: number[24] },   // Infusions rounded per hour
      output: { [category]: number[24] },
      totalIn: number[24], totalOut: number[24], balance: number[24], // running from 07:00
      totals: { intake: {...}, output: {...}, in: number, out: number, balance: number },
      missing: { vitals: boolean[24], urine: boolean[24] },  // finished hours, in ICU at hour start, nothing non-voided recorded
      entries: { fluid: [...], vent: [...], rate: [...] } }   // including voided, for the per-hour lists
    ```
    - Hours after `now` are null or 0 and are left out of the totals.
    - Voided entries are left out of every number.
  - `icuSummary(db, patientId, now)`:
    ```
    { vent: {text, at}|null, drips: [{label, rate, paused}], devices: [devicesFor items],
      rass: {value, at}|null, balanceToday: number,
      balanceBetween(from, to): number }
    ```
    - `vent.text` is compact, e.g. `'SIMV 40% P8'`.

- [ ] **Step 1: Write failing tests:**
  - `hour bucketing across midnight`: a fluid entry at 02:30 on 21 Dec lands in index 19 (02:00) of the day starting 20 Dec 07:00.
  - `vitals latest per hour`: two sets at 08:10 and 08:50 → the 08:50 values.
  - `infusion intake per hour rounded`: 5 → 8 mL/h at 07:30 gives `intake.Infusions[0]` = 7 (2.5 + 4 = 6.5, rounded half up).
  - `running balance and totals`: in 250 at 07:00, out 80 at 08:00 → `balance[0]` = 250, `balance[1]` = 170, `totals.balance` = 170.
  - `voided fluid excluded everywhere`.
  - `future hours empty`: now is 09:15 → `totalIn[3..23]` are all 0, and the current hour's infusion volume runs only to 09:15.
  - `missing hours`:
    - Now is 10:20, with vitals at 07 and 09 and urine at 07 → `missing.vitals` is true only at index 1 (08), and `missing.urine` is true at 08 and 09.
    - Index 3 (10:00, the current hour) is false.
    - Hours before the patient's ICU stay began are false.
  - `vent null when never ventilated; cells show settings in force at hour end`.
  - `icuSummary`: vent text and time; drips with paused; `balanceToday` matches `icuDay(...).totals.balance` up to now.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** `icu.js`, reading only through the existing domain functions.
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `Assemble the 24-hour ICU grid and ICU summaries`.

### Task 5: ICU chart tab

**Files:**
- Create: `hospital/src/ui/chart-icu.js`
- Modify: `hospital/src/ui/chart.js`:
  - add `icu: { label: 'ICU chart', render: renderIcuChart }` after `vitals`;
  - the tab bar shows `icu` only when the patient is in ICU, or has any fluids, ventSettings or infusionRates.
- Modify: `hospital/src/ui/routes.js` if needed for `?day=` handling (route: `#/patient/<id>/icu` with optional `/<yyyy-mm-dd>` for the day start date).
- Modify: `hospital/styles.css` (grid: sticky first column, horizontal scroll, changed-cell marker, struck-through voided entries)
- Modify: `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- Consumes: `icuDay`, `recordFluid`, `recordVent`, `recordRate`, `voidEntry`, `FLUID_IN`, `FLUID_OUT`, `VENT_MODES`, `can`.
- Produces: the page described in the spec, under "The grid" and "Recording".

Details the brief fixes:
- **Heading:** `ICU day 26 Dec 07:00 – 27 Dec 07:00`, plus ‹ Previous day / Next day › links. Next day is hidden on the current day.
- **Editing:**
  - Editable only when the patient is in ICU and the day is the current or previous ICU day, and only for roles with the relevant permission.
  - Otherwise the grid shows read-only text: `Read-only — patient is not in ICU` or `Read-only — older than the previous ICU day`.
- **Hour forms:**
  - Clicking an hour header or cell selects the hour, then shows the form panel with four tabs: **Hourly obs** (the default: HR, SBP, DBP, RR, SpO₂, Temp, GCS, RASS, On oxygen, Urine mL, saved with `recordHourlyObs`) / Fluid / Ventilator / Rate change.
  - Missing vitals or urine cells show a small marker, styled with the amber chip colour, with a visually hidden text `missing`.
  - The form panel also lists that hour's entries, each with an **Entered in error** button (with a confirm) where permitted. Voided entries are shown struck through with `Entered in error by <name> at <hh:mm>`.
  - The ventilator form is offered only when an intubated event is active. Rate change is offered only when an infusion is running.
- **Vitals link:** the vitals rows have a link `Record vitals` to the Vitals tab.
- **Scrolling:** on the current day, the grid scrolls so the current hour column is visible.
- **Values:** signed balances such as `+730 mL` and `−120 mL` use a true minus sign.

- [ ] **Step 1: Write the smoke steps.** First, `nurse records hourly obs from the grid`: select the current hour, enter HR 88 and Urine 60, and save. The HR cell for that hour shows 88, and total out rises by 60. Then `nurse records fluid and sees totals change`:
  - Sign in as N2001 and open the first ICU patient's ICU chart.
  - Read the Totals column balance.
  - Add `in, IV fluids, 250 mL` at the current hour.
  - The balance rises by 250.
  - Mark the entry Entered in error: the balance returns to the original and the entry is struck through.
- [ ] **Step 2: Run** the smoke test. Expected: the new step FAILS.
- [ ] **Step 3: Implement** the tab and CSS.
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit** `Add the 24-hour ICU chart tab`.

### Task 6: ICU board, handover ICU block, seed, README

**Files:**
- Modify: `hospital/src/ui/board.js` (ICU-only columns Vent, Drips, Lines, RASS and Balance, after NEWS2)
- Modify: `hospital/src/domain/handover.js` (card gains `icu: icuSummary(...)` for patients whose current unit is icu, with `balanceShift` = `balanceBetween(shift.start, min(shift.end, now))`)
- Modify: `hospital/src/ui/handover.js` (ICU block; label `Balance this ICU day so far` on the current view, `Balance this shift` on the previous view)
- Modify: `hospital/src/seed.js` (data as below)
- Modify: `hospital/README.md` (ICU section)
- Modify: `hospital/tests/handover.test.js`, `hospital/tests/seed.test.js`, `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- Consumes: `icuSummary`, `deviceText`, `fmtShortTime` (`ui/dom.js`).

Details the brief fixes:
- **Board cells:**
  - Vent: `SIMV 40% P8` with the time underneath, or `—`.
  - Drips: one line per drip, `Noradrenaline 8 mL/h`, or `paused`.
  - Lines: chips from `deviceText`. Review chips use the amber style already used for chips.
  - RASS: the value and its time, or `—`.
  - Balance: `+420 mL since 07:00`.
- **Seed (ICU patients only):**
  - Vitals with RASS every 1–2 hours over 24 hours.
  - Fluid entries giving at least one positive and one negative day balance.
  - At least 2 patients ventilated (intubated event with a site, at least 2 ventilator entries each).
  - At least 2 running continuous infusions, one with 3 or more rate changes.
  - Device events with sites, including one past its review day (e.g. a urinary catheter inserted 4 days ago).
  - Times relative to now.
  - The existing seed tests must still pass. Add `seed has ICU data` asserting the counts above.

- [ ] **Step 1: Write failing tests:**
  - `handover ICU card has icu summary; non-ICU card has none`.
  - `previous shift balance uses that shift's window`.
  - `seed has ICU data`.
  - Smoke step `ICU board shows ICU columns; ward board does not`. A rate change made in the Medications tab appears on the ICU board's Drips cell.
- [ ] **Step 2: Run** `npm test` and the smoke test. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Add a README "ICU" section covering the ICU chart, infusions, lines and tubes, board columns and handover block. State that the bundle steps are still placeholders.
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit** `Show ICU data on the board and handover; add ICU sample data`.
