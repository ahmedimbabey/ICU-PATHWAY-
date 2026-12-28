# Hospital Anaesthesia Record Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One anaesthesia record per theatre case — pre-op assessment, induction and airway, an intra-operative chart, end of anaesthetic with handover, addenda — written by anaesthetists, readable by all, with a print page.

**Architecture:** A pure domain module `hospital/src/domain/anaesthesia.js` writing only through `db.commit` into a new `anaesthetics` state array, with fixed lists in `hospital/src/data/anaesthesia.js`. UI in a new `hospital/src/ui/anaesthesia.js`, mounted as a block on the case card in `src/ui/surgery.js`, plus a print route. Nothing in the existing theatre flow gains a check.

**Tech Stack:** Plain ES modules, no build, no dependencies; `node --test` (`cd hospital && npm test`); Playwright smoke `node hospital/tests/e2e/smoke.mjs` from the repo root.

**Spec:** `docs/superpowers/specs/2026-12-31-hospital-anaesthesia-record-design.md`

## Global Constraints

- Only `hospital/` and `docs/` change; the root pathways app (repo-root `index.html`, `sw.js`, `src/`, `pathways/`, `styles.css`) is never touched.
- Drugs and fluids here are not orders or doses: no change to pharmacy, the medicines chart, stock or `chargesFor`.
- No existing theatre function (sign in, sign out, recovery arrival, Aldrete, recovery discharge, operation note) gains a check on the anaesthesia record.
- Permission `anaesthesiaRecord` = `['anaesthetist']`. Refusals via `assertCan` (`Not permitted: <role> cannot <action>`).
- Storage version 9; new state key `anaesthetics: []`. Record `{ id: db.id('an'), caseId, patientId, assessment: null, induction: null, entries: [], end: null, addenda: [] }`, created by its first write.
- Every stored part and entry has `at` (ISO) and `by = { id, name, role }` (`loggedBy` from `src/domain/reversal.js`).
- No record for Local anaesthesia: writes refused with `No anaesthetic record for local anaesthesia`.
- Writes use `openCase` from `src/domain/theatre.js` (patient admitted, case not cancelled).
- Times are to the minute; "not before sign in" means not before the start of the minute WHO sign in was completed (`Math.floor(t / 60000) * 60000`); never in the future (`Times cannot be in the future`).
- Audit summaries, fixed strings only: `Anaesthetic assessment saved`, `Anaesthetic assessment completed`, `Induction recorded`, `Anaesthetic chart: vitals`, `Anaesthetic chart: drug given`, `Anaesthetic chart: fluid given`, `Anaesthetic chart: losses`, `Anaesthetic chart: ventilator settings`, `Anaesthetic chart: event`, `Anaesthetic entry struck out`, `Anaesthetic ended`, `Anaesthetic addendum`. No drug names, doses, values, notes or names.
- All lists, ranges and labels exactly as in the spec ("Pre-op assessment", "Induction and airway", "Intra-operative chart", "End of anaesthetic").
- Flag texts: `Anaesthetic assessment not complete`, `Anaesthetic record open`, `No vitals for over 5 minutes`.
- Validation and `assertCan` happen before `db.commit`; all writes through `db.commit`.

## Review Focus

1. An emergency induced before any assessment — the assessment can still be saved and completed after induction, until the end is signed; a Complete one saved before induction is locked after it (`Assessment is locked — add an addendum`).
2. Late entries — an entry timed before an earlier-added one sorts into place; the end time must not be before the latest entry (struck-out entries ignored).
3. Struck-out entries — leave totals, graph and the vitals-gap reminder; only the adder within 2 hours; struck twice refused.
4. Booked type changes after recording (rebooked to/from Local) — what was recorded stays shown; new writes follow the current type.
5. Two tabs / two anaesthetists — both can add entries; each shows its own author; a stale tab's commit is caught by the existing revision check.

---

### Task 1: Data lists, permission and storage v9

**Files:**
- Create: `hospital/src/data/anaesthesia.js`
- Modify: `hospital/src/roles.js`, `hospital/src/db.js`
- Test: `hospital/tests/anaesthesia-data.test.js`, `hospital/tests/roles.test.js`, `hospital/tests/db.test.js`

**Interfaces:**
- Produces from `data/anaesthesia.js` (placeholder header comment, as `data/theatre.js`): `ASA_GRADES` [1..6], `MALLAMPATI` [1..4], `MOUTH_OPENING`, `NECK_MOVEMENT`, `DENTITION`, `CONDITIONS`, `AIRWAY_PLANS` (with `NOT_APPLICABLE = 'Not applicable'` exclusive), `AIRWAY_DEVICES`, `SIZED_DEVICES` (`Laryngeal mask`, `Endotracheal tube`, `Tracheostomy`), `LARYNGOSCOPY_GRADES` [1,2,3,4,'Not applicable'], `REGIONAL_TYPES` (`Spinal`, `Epidural`, `Regional block`), `REGIONAL_SITES` `{ Spinal: [...], Epidural: [...], 'Regional block': [...] }`, `NEEDLE_TYPES`, `REGIONAL_SIDES`, `DRUGS` (array of `{ name, unit, route }` in spec order), `DOSE_UNITS`, `ROUTES`, `FLUIDS` (array of `{ name, group: 'crystalloid'|'colloid'|'blood' }`: Hartmann's, Sodium chloride 0.9%, Glucose 5% crystalloid; Gelatin, Albumin 4.5% colloid; the four blood products blood), `VENT_MODES`, `EVENTS` (last `Other`), `END_AIRWAY`, `END_STATE`, `RECOVERY_INSTRUCTIONS`, `RANGES` `{ weight:[1,400], height:[30,250], hr:[20,250], sbp:[40,300], dbp:[20,200], spo2:[50,100], etco2:[0,15], temp:[30,43], dose:[0,10000], volume:[1,5000], loss:[0,20000], fio2:[21,100], vt:[50,1500], rate:[4,40], peep:[0,20], size:[1,10], gauge:[16,27], attempts:[1,5] }`, `TEXT_LIMITS` `{ conditionsNote:500, eventNote:200, handover:1000, instructionsNote:1000, addendum:1000 }`, `VITALS_GAP_MINUTES = 5`.
- Produces: `can('anaesthetist','anaesthesiaRecord')` true, every other role false.
- Produces: `emptyState().version === 9` with `anaesthetics: []`.

- [ ] **Step 1: Failing tests**
  - `anaesthesia-data.test.js`: every list non-empty with unique entries; `DRUGS` has 28 drugs, `Fentanyl` is `mcg`/`IV`, `Sevoflurane` is `%`/`Inhaled`, `Bupivacaine 0.5%` is `mL`/`Spinal`; every drug's unit in `DOSE_UNITS` and route in `ROUTES`; `REGIONAL_SITES` has a list for each `REGIONAL_TYPES` entry; `EVENTS.at(-1) === 'Other'`; `FLUIDS` groups as above.
  - `roles.test.js`: `anaesthesiaRecord` only for anaesthetist.
  - `db.test.js`: version 9, `anaesthetics` array; a stored v8 state is reseeded.
- [ ] **Step 2: Run** `cd hospital && npm test` — new tests fail.
- [ ] **Step 3: Implement** the data file, the permission and the storage key; bump any tests and seed that pin version 8.
- [ ] **Step 4: Run** `npm test` — all pass; smoke from repo root all ok.
- [ ] **Step 5: Commit** `Add the anaesthesia lists, permission and storage v9`.

### Task 2: Assessment and induction

**Files:**
- Create: `hospital/src/domain/anaesthesia.js`
- Test: `hospital/tests/anaesthesia.test.js`

**Interfaces:**
- Consumes: `openCase`, `assertCan`, `loggedBy`, `getPatient`, `ANAESTHESIA_RISKS`.
- Produces:
  - `anaestheticFor(db, caseId)` → a copy of the record or `null`.
  - `saveAssessment(db, actor, caseId, input, { complete = false } = {})`. Input `{ asa, emergency, mallampati, mouthOpening, neckMovement, dentition, weight, height, conditions: [], conditionsNote, airwayPlan: [], risksDiscussed: [] }`; all optional when not complete (blank = null), each validated against its list/range when given (weight one decimal, height whole or one decimal); `risksDiscussed` ⊆ `ANAESTHESIA_RISKS[c.anaesthesiaType]`; `airwayPlan` with `Not applicable` must be alone (`Not applicable cannot go with another airway plan`). `complete: true` needs asa, mallampati, mouthOpening, neckMovement, dentition, weight, non-empty airwayPlan, else `Complete needs ASA, Mallampati, mouth opening, neck movement, dentition, weight and airway plan`. Stored as `assessment = { ...fields, status: 'complete'|'in progress', at, by }`; `emergency` default (when the input leaves it undefined) is `c.urgency === 'Emergency'`. Refused `Assessment is locked — add an addendum` when stored status is complete and induction exists, or when the end is signed. Saving with `complete:false` over a complete one (before induction) stores `in progress`. Audit `Anaesthetic assessment saved` / `Anaesthetic assessment completed`.
  - `recordInduction(db, actor, caseId, input)`. Input `{ at, airway: { device, size, grade, attempts, inPlace }, regional: { site, gauge, needleType, side } | null }`. Needs WHO sign in complete (`Complete WHO sign in first`), once (`Induction is already recorded`). Airway required for every non-Local type; `size` required (1–10, step 0.5) for `SIZED_DEVICES`; for `Endotracheal tube` without `inPlace`, grade (from `LARYNGOSCOPY_GRADES`) and attempts (1–5 whole) required, with `inPlace` they are stored null. `regional` required for `REGIONAL_TYPES` (`Record the regional technique`), ignored (stored null) otherwise; site from `REGIONAL_SITES[type]`, gauge 16–27 whole, needle type and side from lists. Audit `Induction recorded`.
  - Internal helpers later tasks reuse: `writableRecord(db, actor, caseId)` (assertCan + openCase + Local refusal, returns case), `minuteTime(db, c, value)` (parses, checks future and sign-in bound, returns ISO).

- [ ] **Step 1: Failing tests** (use the theatre test helpers in `tests/helpers.js` to book a case and complete sign in)
  - nurse and admin refused; Local case refused with the exact message; cancelled case refused (`Case is cancelled`).
  - in-progress save with only ASA; complete save missing weight refused with the exact message; complete save stores `status:'complete'` and audit `Anaesthetic assessment completed`; audit rows contain no field values.
  - Emergency case defaults `emergency: true`; explicit `false` kept.
  - `Not applicable` with `Laryngeal mask` refused; risk not in the type's list refused; weight 0 and 400.5 refused.
  - induction before sign in refused; at a time before the sign-in minute refused; in the future refused; twice refused.
  - tube without grade refused; tube with `inPlace` and no grade accepted (grade null); laryngeal mask without size refused; size 4.25 refused.
  - Spinal case without regional refused; with site `L3–4`, gauge 25, `Pencil-point`, `Not applicable` accepted.
  - Review Focus 1: no assessment → induction → in-progress save, then complete save, both accepted; a complete assessment saved before induction → after induction any save refused `Assessment is locked — add an addendum`.
- [ ] **Step 2–4:** run (fail) → implement → run (pass).
- [ ] **Step 5: Commit** `Add the anaesthetic assessment and induction`.

### Task 3: Intra-operative entries, end, addenda and flags

**Files:**
- Modify: `hospital/src/domain/anaesthesia.js`
- Test: `hospital/tests/anaesthesia.test.js`

**Interfaces:**
- Consumes: Task 2 helpers; `assertReversible`, `canReverse` from `reversal.js`; `allergyMatch` from `pharmacy.js`.
- Produces:
  - `addEntry(db, actor, caseId, kind, input)`, kind `vitals | drug | fluid | losses | vent | event`. Needs sign in complete and no end (`Anaesthetic has ended — add an addendum`). Stored entry `{ id: db.id('ae'), kind, at, addedAt, by, values, struck: null }`; `values` per kind as the spec, numbers validated against `RANGES` (spo2/hr/sbp/dbp/rate/peep/fio2/vt whole; etco2 and temp one decimal; dose two decimals, above 0). Vitals need at least one value (`Enter at least one value`), `dbp < sbp` when both (`Diastolic must be below systolic`). Drug: `{ drug, dose, unit, route, allergyOverride }`, unit/route default from `DRUGS`; an allergy match without `allergyOverride` refused with `Allergy: <allergy> — tick "Given despite allergy" to record it`, with it stored `allergy: <allergy>`. Losses need one value above 0 (`Enter blood loss or urine`). Vent: mode required, `Volume control` needs vt and rate (`Volume control needs tidal volume and rate`). Event: from `EVENTS`, note ≤ 200 required for `Other` (`Describe the event`). Audit per kind as Global Constraints. Returns the entry.
  - `strikeEntry(db, actor, caseId, entryId)` — each entry also stores `addedAt` (commit time); `assertReversible(entry, entry.addedAt, actor, db.now())` (2 hours from when it was added, not its clinical time); sets `struck = { at, by, reason: 'Entered in error' }`. Allowed after the end is signed too. Audit `Anaesthetic entry struck out`.
  - `chartOf(record)` → `{ entries (sorted by at, then addedAt), series: { hr, sbp, dbp, spo2, etco2 } as [{ at, value }], totals: { crystalloid, colloid, blood, bloodLoss, urine } }` — struck entries excluded from series and totals but kept in `entries`.
  - `endAnaesthetic(db, actor, caseId, input)` — needs induction (`Record induction first`), once (`Anaesthetic is already ended`); `{ at, airway, state, handedTo, instructions: [], instructionsNote, handoverNote }`; `at` not before induction or the latest unstruck entry (`End cannot be before the last entry`), not in the future; `handedTo` a staff id with role `theatre_nurse` (`Choose the theatre nurse taking over`). Audit `Anaesthetic ended`.
  - `addAnaestheticAddendum(db, actor, caseId, text)` — any time after a record exists (`Nothing recorded yet`), non-blank ≤ 1000; audit `Anaesthetic addendum`.
  - `anaestheticFlags(db, c, now)` → `{ assessmentIncomplete, recordOpen, vitalsGap }`, all false for Local, cancelled cases and discharged patients. `assessmentIncomplete`: no complete assessment and no end. `recordOpen`: sign out complete and no end (with or without a record). `vitalsGap`: induction recorded, no end, and the latest unstruck vitals entry (or induction) is more than `VITALS_GAP_MINUTES` before `now`.

- [ ] **Step 1: Failing tests**
  - each kind's range edges (e.g. hr 19/251, spo2 101, etco2 15.1, dose 0, volume 5001, fio2 20, peep 21) and the exact messages above; entries before sign in refused; after end refused.
  - allergy: patient allergic to `Penicillin`-class does not block `Fentanyl`; an allergy matching `Cefazolin` (use whatever `allergyMatch` matches, e.g. allergy `Cefazolin`) refused, then accepted with `allergyOverride: true` and `allergy` stored.
  - late entry sorts before an earlier-added one in `chartOf`; totals by group; struck entry excluded from totals and series but present with `struck`.
  - strike: other anaesthetist refused (`Only the person who logged it can reverse it`), after 2 h refused, twice refused.
  - end: before induction refused; before the latest entry refused; struck later entry ignored; handedTo a nurse (ward) refused; after end, `addEntry` refused and addendum accepted; audit rows hold no notes or values.
  - flags: Local all false; signed-out case with no record → `recordOpen`; after end → false; cancelled → all false; discharged patient → all false; `vitalsGap` true at induction + 6 min with no vitals, false at + 4 min, false after a vitals entry at + 5.
- [ ] **Step 2–4:** run (fail) → implement → run (pass).
- [ ] **Step 5: Commit** `Add the anaesthetic chart, end, addenda and flags`.

### Task 4: Anaesthesia block on the case card and flags in the UI

**Files:**
- Create: `hospital/src/ui/anaesthesia.js`
- Modify: `hospital/src/ui/surgery.js` (mount the block in `caseCard` after the WHO block; add flag chips), `hospital/src/ui/theatre.js` (the `Anaesthetic record open` chip on the list, as the frozen-section chip), `hospital/styles.css` only inside `hospital/` if needed
- Test: `hospital/tests/anaesthesia-ui.test.js`

**Interfaces:**
- Consumes: Task 2–3 domain functions; `lineChart(points, { label, low, high })` from `ui/svgchart.js`; the `saveOnChange`/`runAction`/`mayRedraw` patterns in `ui/surgery.js`.
- Produces: `anaesthesiaBlock(ctx, patient, c, open)` → element or null (null for Local with no record). Heading `Anaesthesia` (h4 like the other case blocks). Sections:
  - Local with no record: `No anaesthetic record for local anaesthesia` (muted).
  - Assessment: read view (status chip `In progress`/`Complete`, every field, allergies from the patient or `No known allergies`, fasting from `c.preop` or `Not recorded`, BMI one decimal when weight and height). For anaesthetists while writable: form with `Save` and `Complete` buttons.
  - Induction: read view; form after sign in, before induction. Fields shown by device and type (size for sized devices; grade/attempts for tube unless `Airway already in place`; regional for regional types).
  - Chart: four small line charts (`Heart rate`, `Blood pressure` with sbp and dbp — two `lineChart`s or one per series, implementer's choice — `SpO₂`, `End-tidal CO₂`), totals line (`Crystalloid`, `Colloid`, `Blood products`, `Blood loss`, `Urine`, in mL), entries table (time, kind, details, by; struck rows with `line-through` class and `Entered in error`; allergy warning text on drug rows); `Strike out` button where `canReverse`. Add-entry form with a kind picker and the time box defaulting to now.
  - End: read view; form after induction while not ended (`Handed over to` lists theatre nurses).
  - Addenda list and `Add addendum` for anaesthetists once a record exists.
  - `Print anaesthetic record` link to `#/anaesthetic/<caseId>` when a record exists.
  - Flag chips at the top of the block from `anaestheticFlags`.
- Refusals shown with the existing `showError` alert pattern; unsaved forms block redraw via `mayRedraw` like other forms.

- [ ] **Step 1: Failing tests** (fake DOM, as `surgery-ui.test.js`)
  - nurse sees the block read-only with no forms; anaesthetist sees the assessment form; Local case shows the local message.
  - completing the assessment via the form shows `Complete`; incomplete `Complete` click shows the exact refusal in the alert.
  - after induction, adding a vitals entry adds a table row and a chart; striking it shows `Entered in error` and removes it from totals.
  - totals text after a fluid and a losses entry.
  - `Anaesthetic record open` chip on the case card and on the theatre list for a signed-out case without end; gone after end.
  - no `undefined`, `null` or `NaN` text anywhere in the block for a fresh and a full record.
- [ ] **Step 2–4:** run (fail) → implement → run (pass); smoke still all ok.
- [ ] **Step 5: Commit** `Add the anaesthesia block to theatre cases`.

### Task 5: Print page, seed, README, smoke

**Files:**
- Modify: `hospital/src/ui/anaesthesia.js` (print view), `hospital/src/ui/app.js` (route `/anaesthetic/:caseId`), `hospital/src/seed.js`, `hospital/README.md`, `hospital/tests/e2e/smoke.mjs`
- Test: `hospital/tests/anaesthesia-ui.test.js`, `hospital/tests/seed.test.js`

**Interfaces:**
- Produces: `anaestheticPrintView(ctx, root, caseId)` — patient name and MRN, operation, theatre, date, anaesthetist, assessment, induction, the charts, entries table, totals, end, addenda, a `Print` button (`window.print`) and `Back to chart` link, styled like `consentPrintView`; unknown case or no record → `Record not found`.
- Seed: through the domain functions with times relative to `db.now()` as the existing theatre sample flow (`seed.js` around the `recordOperationNote` / `arriveRecovery` steps): one finished non-Local case gets a complete assessment, induction with `Endotracheal tube` (size 7.5, grade 1, attempts 1), vitals every 5 min from induction to the end, drugs (Propofol, Fentanyl, Rocuronium, Cefazolin, Ondansetron, Sugammadex), Hartmann's 1000 mL, losses, Volume control vent settings, an end handed to `thn-1` and one addendum; a case that is in theatre now (if the seed has one) gets assessment, induction and a few entries, open. Times inside the existing case timings (after sign in, before sign out / out of theatre).

- [ ] **Step 1: Failing tests**
  - print view renders the sections and `Record not found` for an unknown id; readable as nurse and finance.
  - `seed.test.js` at 07:00, 19:00 and 00:05: the finished seeded record exists with end signed, every entry time between sign-in completion and now, no struck entries, `anaestheticFlags` false for it; no audit entry in the future; audit summaries from the fixed list only.
- [ ] **Step 2: Run** — fail.
- [ ] **Step 3: Implement** the view, route, seed records, README section `Anaesthesia record` under the theatre part (who writes, the four parts, not on the medicines chart or bill, strike-out rule, flags, print), and a smoke step: log in A8001, open the seeded open case's (or another non-Local case after sign in) Anaesthesia block, add a vitals entry, see the row, open the print page and see `Anaesthetic record`. Earlier smoke steps unchanged.
- [ ] **Step 4: Run** `npm test` all pass; smoke 3× all ok.
- [ ] **Step 5: Commit** `Add the anaesthetic print page, sample records, README and smoke step`.
