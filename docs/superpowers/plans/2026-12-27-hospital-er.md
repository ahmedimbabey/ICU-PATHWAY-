# Hospital ER Section Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the ER into a working emergency department in the hospital prototype:
- CTAS triage with a waiting room and unidentified arrivals;
- key times and delay flags;
- seen-by-doctor, disposition and boarding;
- left without being seen;
- a sepsis screen;
- a tracking board and ER handover details.

**Architecture:**
- ER data lives on the patient as an `er` object. Waiting is an ER stay with `bed: null`.
- Domain modules:
  - `src/data/er.js` holds the constants;
  - `src/domain/er.js` holds writes and reads, all through `db.commit` with permission checks.
- UI:
  - `src/ui/er.js` holds the triage form and the chart ER panel;
  - the ER board and handover read `erStatus(...)`.

**Tech Stack:** plain ES modules, no build, no dependencies; `node --test`; Playwright smoke (`hospital/tests/e2e/smoke.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-27-hospital-er-design.md` (binding).

## Global Constraints

- **Paths:** only `hospital/` and `docs/` change. The root pathways app is never modified.
- **Stack:** no dependencies and no build step.
  - Tests: `cd hospital && npm test`.
  - Smoke: `node hospital/tests/e2e/smoke.mjs` from the repo root.
- **Writes:** every write goes through `db.commit` with `assertCan` in the domain. Discharged patients are read-only (`guardActive`).
- **CTAS (exact values):**

  | Level | Name | Colour | Target |
  |---|---|---|---|
  | 1 | Resuscitation | blue | 0 min |
  | 2 | Emergent | red | 15 min |
  | 3 | Urgent | yellow | 30 min |
  | 4 | Less urgent | green | 60 min |
  | 5 | Non-urgent | white (with border) | 120 min |

  The level name and number always appear as text, never colour alone.
- **Wait flags:** amber from 75 % of the target, red once past it. CTAS 1 is red until seen.
- **Time-in-ER flags:** amber from 240 min, red from 360 min. These are constants in `src/data/er.js`.
- **Arrival modes:** `Walk-in`, `Ambulance`, `Referral`, `Other`.
- **Complaints:** `Chest pain`, `Shortness of breath`, `Abdominal pain`, `Fever`, `Headache`, `Weakness / stroke symptoms`, `Trauma / injury`, `Altered consciousness`, `Syncope`, `Back pain`, `Vomiting / diarrhoea`, `Allergic reaction`, `Bleeding`, `Psychiatric / behavioural`, `Other`. `Other` requires text.
- **Arrival time:** not in the future, and at most 12 h back. Every ER clock counts from `er.arrivedAt`.
- **Sepsis screen:**
  - Positive when infection is suspected **and** (qSOFA ≥ 2 **or** NEWS2 ≥ 5).
  - qSOFA: RR ≥ 22, SBP ≤ 100, GCS < 15 (1 point each), from the latest vitals values.
  - Result values: `positive` / `negative` / `incomplete` / `not valid for age`.
  - It is `not valid for age` under 16 or when age is unknown. It is shown only while the patient is in the ER.
- **Permissions** (in `src/roles.js`):

  | Permission | Roles |
  |---|---|
  | `triage` | nurse, doctor |
  | `seen` | doctor |
  | `erDecision` | doctor |
  | `erBed` | nurse, doctor, admin |
  | `lwbs` | nurse, doctor |
  | `identity` | doctor, admin |
  | Start sepsis pathway | existing `bundleEvent` |
- **Audit summaries** never contain free text:
  - `Triaged: CTAS 2, Chest pain`
  - `Re-triaged: CTAS 3 → 2`
  - `Seen by doctor`
  - `ER decision: Admit to ICU`
  - `Bed assigned: ER3`
  - `Suspected infection: yes`
  - `Left without being seen`
  - `Identity updated`
- **Commit trailer:** every commit message ends with exactly these two lines and no other Co-Authored-By line:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01CfArBQsdCopEqFFCaspNgU`

## Review Focus

1. **A waiting patient (`bed: null`) must not break anything that assumes a bed**:
   - board sort;
   - bed-free checks, so two waiting patients never "conflict";
   - handover bed order;
   - transfer from Waiting.

   Tested in Task 1.
2. **Unknown age (unidentified patient)**: every age display shows `?`, never `NaN`, and the sepsis screen says `not valid for age`. Tested in Tasks 1 and 2.
3. **Leaving the ER by any route** (transfer to Ward or ICU, discharge, left without being seen) sets `er.leftAt` in the same commit. The ER flags and the sepsis screen then stop showing. Tested in Tasks 1 and 2.
4. **Clock boundaries**:
   - At exactly 75 % of the target the flag is amber; at exactly 100 % it is still amber, and it turns red once past.
   - CTAS 1 is red from minute 0.
   - Re-triage changes the target used from then on, measured from arrival.

   Tested in Task 1.
5. **A patient admitted the old way to the ER** (no `er` record) shows `Not triaged`, sorts after triaged patients, and can be triaged from the chart without creating a new patient. Tested in Tasks 2 and 3.

---

### Task 1: ER data, triage registration, waiting room, status

**Files:**
- Create: `hospital/src/data/er.js`, `hospital/src/domain/er.js`, `hospital/tests/er.test.js`
- Modify: `hospital/src/domain/patients.js`:
  - `checkBedFree` ignores a null bed;
  - waiting (null-bed) patients sort after bedded ones in `listUnit`;
  - `transferPatient` and `dischargePatient` set `er.leftAt` when leaving the ER.
- Modify: `hospital/src/ui/dom.js`: `ageYears` returns `'?'` for a missing or invalid dob.
- Modify: `hospital/src/roles.js` (all six new permissions).
- Test: `hospital/tests/patients.test.js`, `hospital/tests/roles.test.js`, `hospital/tests/dom.test.js`

**Interfaces:**
- Produces:
  - **Constants in `data/er.js`:** `CTAS` (array of `{level, name, colour, targetMin}`), `LOS_AMBER_MIN = 240`, `LOS_RED_MIN = 360`, `ARRIVAL_MODES`, `COMPLAINTS`, `ctasInfo(level)`.
  - **`triagePatient(db, actor, input)`** (permission `triage`). `input` fields:
    ```
    { name, sex, dob, unidentified, arrivalMode, complaint, complaintOther,
      level, arrivedAt, bed /* null = Waiting */, allergies, vitals, suspectedInfection }
    ```
    - **Unidentified:** when `unidentified`, the name becomes `Unknown patient <n>`, where n is the count of unidentified patients so far + 1. Sex may then be `'Unknown'`, and dob may be null.
    - **In one commit:**
      - Creates the patient with `diagnosis` = the complaint (or `Other: <text>` in the record only), `attending` null, and the ER stay.
      - Creates `er = { arrivedAt, arrivalMode, complaint, complaintOther, unidentified, triages: [{at, by, level}], suspectedInfection, seenAt: null, seenBy: null, decision: null, leftAt: null, outcome: null }`.
      - Records the optional vitals set at the triage time.
      - Runs `onUnitChange` as admit does.
    - Returns the patient.
  - **`erStatus(patient, now)`**: returns null when the patient has no `er` record or `er.leftAt` is set. Otherwise:
    ```
    { level, info, arrivedAt, waitedMin, seen: boolean, seenAt, seenBy,
      waitFlag: 'ok'|'amber'|'red'|null,          // null once seen
      losMin, losFlag: 'ok'|'amber'|'red',
      decision, boarding: 'ward'|'icu'|null, boardingMin }
    ```
    Times are counted in minutes, rounded down.

- [ ] **Step 1: Write failing tests.** In `er.test.js`:
  - `triagePatient creates waiting patient with er record and vitals`: bed null, the vitals set exists, and the audit summary is `Triaged: CTAS 3, Fever`.
  - `triage validates`:
    - Each of these is refused: unknown complaint; `Other` without text; level 6; arrival 13 h back; future arrival; missing name when not unidentified.
    - For each, the state is unchanged.
  - `unidentified patient`:
    - The name is `Unknown patient 1`, then `Unknown patient 2`.
    - Sex `Unknown` and dob null are accepted.
  - `two waiting patients do not conflict; a bed already taken is refused`.
  - `erStatus wait flags`:
    - CTAS 3 (30 min target): 22 min is ok, 23 min amber (75 % of 30 = 22.5), 30 min amber, 31 min red.
    - CTAS 1 at 0 min is red.
    - A seen patient has `waitFlag` null.
  - `erStatus los flags`: 239 min is ok, 240 amber, 359 amber, 360 red.
  - `re-triage target applies from arrival` (uses Task 2's function, so put this test in Task 2).
  - `boarding`: with a decision `icu` and still in the ER, `boarding` is `'icu'` and `boardingMin` counts from the decision.

  In `patients.test.js`:
  - `transfer out of ER sets er.leftAt; erStatus then null`.
  - `discharge from ER sets er.leftAt`.
  - `listUnit puts waiting after bedded`.

  In `dom.test.js`: `ageYears(null)` gives `'?'`.

  In `roles.test.js`: the six permissions, exactly as in the table.
- [ ] **Step 2: Run** `cd hospital && npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `Add CTAS triage registration, waiting room and ER status`.

### Task 2: ER actions and sepsis screen

**Files:**
- Modify: `hospital/src/domain/er.js`
- Test: `hospital/tests/er.test.js`

**Interfaces:**
- Consumes: `erStatus` and `triagePatient` (Task 1); `startEvent` (`domain/bundles.js`); `news2` and `latestNews2` (`domain/news2.js`); `vitalsFor`; `ageYears` (`ui/dom.js`, or a domain copy if domain code must not import UI; put an `ageAt(dob, now)` in `src/time.js` and make `ageYears` use it).
- Produces:
  - `triageExisting(db, actor, patientId, { arrivalMode, complaint, complaintOther, level, arrivedAt, suspectedInfection })`: for a patient in the ER with no `er` record. `arrivedAt` defaults to the start of the ER stay.
  - `retriage(db, actor, patientId, level)`: permission `triage`. Refused after `leftAt`, or when the level is unchanged.
  - `setSuspectedInfection(db, actor, patientId, value)`: permission `triage`.
  - `markSeen(db, actor, patientId)`: permission `seen`. Once only. Sets `attending` to the actor's name when it is empty.
  - `setDecision(db, actor, patientId, kind)`: permission `erDecision`. `kind` is `'home'`, `'ward'` or `'icu'`. It can change until `leftAt`. Audit labels: `Discharge home`, `Admit to Ward`, `Admit to ICU`.
  - `assignErBed(db, actor, patientId, bed)`: permission `erBed`. The patient must be waiting (null bed) in the ER, and the bed must be a free ER bed. It closes the waiting stay and opens an ER stay with that bed.
  - `leaveWithoutBeingSeen(db, actor, patientId)`:
    - Permission `lwbs`. Refused once the patient has been seen.
    - In one commit: sets `er.leftAt` and `er.outcome = 'lwbs'`, closes the stay, sets `dischargedAt`, cancels open orders, ends bundles and events, and removes drafts, as discharge does. It does **not** add a discharge-summary note.
  - `updateIdentity(db, actor, patientId, { name, sex, dob })`: permission `identity`. Sets `er.unidentified = false`.
  - `sepsisScreen(db, patient, now)`: `{ result, qsofa: number|null, news2: number|null }`, following the Global Constraints rules.
    - If infection is not suspected, the result is `negative`.
    - It returns null when the patient is not currently in the ER.

- [ ] **Step 1: Write failing tests:**
  - `re-triage target applies from arrival`: CTAS 4 arrival, re-triaged to 2 at minute 10 → at minute 12, `waitFlag` is amber (12 ≥ 11.25); at minute 16 it is red.
  - `retriage audit 'Re-triaged: CTAS 4 → 2'`; the same level is refused.
  - `markSeen once; sets attending if empty; nurse refused`.
  - `setDecision changes until leftAt; boarding reflects latest`.
  - `assignErBed from waiting; refuses taken bed; refuses non-waiting patient; nurse allowed`.
  - `leaveWithoutBeingSeen ends visit like discharge without summary; refused after seen`:
    - The patient is in the discharged list.
    - Open orders are cancelled, and there is no discharge-summary note.
  - `updateIdentity clears unidentified; audit has no name`.
  - `triageExisting for old-style ER patient`.
  - `sepsisScreen`:
    - positive via qSOFA (RR 24 + SBP 95);
    - positive via NEWS2 ≥ 5 with qSOFA 1;
    - negative when infection is not suspected;
    - incomplete when infection is suspected but RR, SBP and GCS are all missing;
    - `not valid for age` at age 15 and with a null dob;
    - null after the patient leaves the ER.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `Add ER actions: re-triage, seen, decision, bed, left without being seen, identity, sepsis screen`.

### Task 3: Triage form and the chart's ER panel

**Files:**
- Create: `hospital/src/ui/er.js`
- Modify: `hospital/src/ui/board.js` (a **Triage** button on the ER board for the `triage` permission, opening the form route `#/triage`)
- Modify: `hospital/src/ui/app.js` and/or `hospital/src/ui/routes.js` (route `#/triage`)
- Modify: `hospital/src/ui/chart.js` (the header's **ER** line; an **ER** panel at the top of the Overview for patients in the ER)
- Modify: `hospital/styles.css` (CTAS chips; the sepsis banner)
- Modify: `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- Consumes: all Task 1 and Task 2 functions; `can`; the existing `vitals` form field definitions (`VITAL_LABELS`, from `chart-clinical.js`).
- Produces: `ctasChip(level): HTMLElement` exported from `ui/er.js`. It shows the text `CTAS <n> · <name>` with the level's colour, and is used by Task 4.

Details the brief fixes:
- **Triage form:**
  - Fields in order: Unidentified patient (checkbox), Name, Sex, Date of birth, Arrival time (datetime-local, prefilled now), Arrival mode, Chief complaint (select; an "Other" text field appears when Other is chosen), CTAS level (five radio buttons, each with its chip), Bed (select of free ER beds plus `Waiting`, default Waiting), Allergies, Suspected infection, and optional first vitals (HR, SBP, DBP, RR, SpO₂, Temp, GCS, On oxygen).
  - Unidentified hides Name and makes Sex and DOB optional (Sex offers `Unknown`).
  - Half-typed inputs throw through the existing `inputValue` helper in `ui/dom.js`.
  - On save, go to the patient's chart.
- **ER header line:**
  ```
  CTAS 2 · Emergent · Arrived 09:10 (52 min) · Not seen 22/15 min · In ER 52 min · Awaiting ICU bed 1 h 10
  ```
  - Parts are shown only when they apply. The wait and time-in-ER parts carry amber/red classes.
  - When the sepsis screen is positive, a red banner reads `Sepsis screen positive (qSOFA 2, NEWS2 6)`, with a **Start sepsis pathway** button when there is no active sepsis event and the user has `bundleEvent`. The button calls `startEvent(db, actor, id, 'sepsis')`.
  - `incomplete` shows the muted text `Sepsis screen incomplete — record RR, SBP, GCS`.
- **ER panel actions**, each shown only with permission and when it applies:
  - Triage (for no `er` record), Re-triage (level select), Suspected infection toggle.
  - Seen by doctor, Decision (three buttons, current one marked), Assign bed (free ER beds).
  - Discharge (link to the existing discharge form, when the decision is home).
  - Left without being seen (with confirm `Record that this patient left without being seen?`).
  - Update identity (for unidentified patients).
- [ ] **Step 1: Write the smoke step** `nurse triages a waiting patient; doctor marks seen and admits to ICU`:
  - Sign in as N2001.
  - On the ER board, press Triage: name `Test Arrival`, sex F, DOB 1980-01-01, complaint Fever, CTAS 2, Waiting, Suspected infection ticked, RR 24, SBP 95, and save.
  - The chart shows `CTAS 2 · Emergent` and the sepsis banner.
  - Sign out, and sign in as D1001.
  - Seen by doctor, then Decision Admit to ICU.
  - The header shows `Awaiting ICU bed`.
- [ ] **Step 2: Run** the smoke test. Expected: the new step FAILS.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit** `Add the triage form and the ER panel on the patient chart`.

### Task 4: ER tracking board, handover ER block, seed, README

**Files:**
- Modify: `hospital/src/ui/board.js` (the ER board columns, sort and summary line; the Discharged list shows `Left without being seen` for lwbs)
- Modify: `hospital/src/domain/handover.js` and `hospital/src/ui/handover.js` (ER block on ER cards)
- Modify: `hospital/src/seed.js`, `hospital/README.md`
- Modify: `hospital/tests/handover.test.js`, `hospital/tests/seed.test.js`, `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- Consumes: `erStatus`, `sepsisScreen`, `ctasChip`, `fmtShortTime`.

Details the brief fixes:
- **ER board columns:**
  - CTAS (chip, or `Not triaged`), Bed (or `Waiting`), Name, Complaint;
  - Arrived (`09:10 · 52 min`), Seen (`✓ 09:25` or `Not seen 22/30 min`, flagged), In ER (`3 h 05`, flagged);
  - NEWS2 (existing cell), Disposition (`Home` / `Awaiting Ward bed · 40 min` / `Awaiting ICU bed · 1 h 10` / `—`);
  - Alerts (existing chips, plus `Sepsis screen +`).
- **Sort:** not seen first (CTAS ascending, then arrival ascending); then seen (arrival ascending); untriaged last.
- **Summary line:** `Waiting <n> · Not seen <n> · Boarding <n> · Longest stay <h> h <mm>`.
- **Other boards:** the Ward and ICU boards are unchanged. The phone layout still works.
- **Handover ER card block:** CTAS chip, time in ER, seen or not, disposition/boarding, and the sepsis screen when positive.
- **Seed:**
  - At least 6 ER patients across CTAS 1–5, with arrival times relative to now.
  - Among them:
    - 2 waiting with no bed;
    - 1 not seen past target;
    - 1 seen with a home decision;
    - 1 boarding for ICU for over 60 min;
    - 1 with suspected infection and a positive screen;
    - 1 unidentified.
  - The existing ER patients get `er` records that fit their story. Ex-ER patients now on the Ward or ICU keep `er` records with `leftAt`.
  - Add the test `seed has ER data` asserting these counts.
  - The existing seed tests must still pass.
- **README:** an "ER" section covering triage, CTAS targets, board flags, boarding, left without being seen, the sepsis screen, and placeholder thresholds.

- [ ] **Step 1: Write failing tests:**
  - `handover ER card has ER block; ward card none`.
  - `seed has ER data`.
  - Smoke step `ER board sorts by urgency and shows summary`: the first row is the most urgent not-seen patient, the summary line is present, and the triaged `Test Arrival` from Task 3 (or a freshly triaged patient) appears in the right position.
- [ ] **Step 2: Run** `npm test` and the smoke test. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit** `Show the ER tracking board and ER handover details; add ER sample data`.
