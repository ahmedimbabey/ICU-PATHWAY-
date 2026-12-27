# Hospital Ward Section Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Ward:
- an obs schedule driven by NEWS2, with doctor overrides;
- escalation tracking;
- four scored risk assessments (Morse, Braden, Padua, MUST);
- discharge planning (EDD, fit flag, checklist);

all shown on the ward board, the chart and handover, with ward sample data.

**Architecture:**
- **Data:** `src/data/ward.js` holds every threshold, list and tool definition.
- **New state arrays:** `obsOverrides`, `escalations`, `riskAssessments`. Discharge planning lives on `p.dischargePlan`.
- **Domain modules:**
  - `src/domain/obs.js`: schedule and overrides;
  - `src/domain/escalation.js`;
  - `src/domain/risk.js`;
  - `src/domain/discharge-plan.js`.

  Status is worked out on read. Every write goes through `db.commit` with `assertCan`.
- **UI:** `src/ui/ward.js` holds the chart Ward panel and the forms. The ward board and handover read the domain status functions.

**Tech Stack:** plain ES modules, no build, no dependencies; `node --test`; Playwright smoke (`hospital/tests/e2e/smoke.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-27-hospital-ward-design.md` (binding).

## Global Constraints

- **Scope:** only `hospital/` and `docs/` change. The root pathways app is never modified.
- **Stack:** no dependencies and no build. Tests: `cd hospital && npm test`. Smoke: `node hospital/tests/e2e/smoke.mjs` from the repo root.
- **Writes:** every write goes through `db.commit` with `assertCan` in the domain and `guardActive`. Validation happens before the commit.
- **Storage:** new arrays `obsOverrides`, `escalations` and `riskAssessments` are added to `emptyState()`, and `version` is bumped to 3 so old saved data reseeds once.
- **Obs intervals:**

  | NEWS2 | Interval | Label |
  |---|---|---|
  | 0 | 720 min | 12-hourly |
  | 1–4 | 240 min | 4-hourly |
  | single parameter 3 (total ≤ 4) | 60 min | Hourly |
  | 5–6 | 60 min | Hourly |
  | ≥7 | 15 min | Continuous |

  Next due is the latest complete ward set + interval. With no complete set since arrival on the ward, obs are due at arrival. Flags: `amber` when due within 30 min, `red` once overdue.
- **Override choices:**
  - Intervals: 15, 30, 60, 120, 240, 360, 480 and 720 min.
  - Durations: 240, 480, 720 and 1440 min, or `null` (until cancelled).
  - Reasons: `Post-procedure`, `Clinical concern`, `End of life care`, `Stable — reduce frequency`, `Other`.
  - Lifetime: an override ends on transfer off the ward or on discharge. A set that opens or raises an escalation ends any override whose interval is longer than the NEWS2 interval.
- **Escalation:**
  - Levels: `urgent` (NEWS2 5–6, or a single 3) and `emergency` (≥7).
  - Targets: urgent, informed 30 / reviewed 60 min; emergency, informed 15 / reviewed 30 min.
  - Both targets count from the triggering set's charted time.
  - A rise from urgent to emergency voids the earlier informed step and restarts the clocks at the first ≥7 set.
  - After review, a new escalation opens only for a higher level, or more than 720 min after the review.
  - Review outcomes: `Plan changed`, `Continue current plan`, `Refer to critical care`, `Treatment escalation plan / limits agreed`.
  - Informed time: up to 120 min back. Review is allowed without an informed step.
  - Open escalations end when the patient leaves the ward.
- **Risk tools:** items, points and levels exactly as in the spec table (Morse, Braden, Padua, MUST).
  - Redo intervals: Morse 1440, Braden 1440, Padua 4320, MUST 10080 min.
  - First assessment due by arrival + 1440 min. Due once the interval passes; overdue 120 min after that.
  - The `Risk due` chip and count appear only once due.
- **Discharge plan:**
  - EDD: from today to today + 60 days.
  - Checklist: `Medicines reconciled`, `Discharge prescription ready`, `Follow-up arranged`, `Transport arranged`, `Patient and family education`, `Equipment / home support arranged`.
  - The plan is cleared on leaving the ward.
  - Discharge warns but does not block: `N checklist items not done`.
- **Permissions** (in `src/roles.js`):

  | Permission | Roles |
  |---|---|
  | `obsFrequency` | doctor |
  | `escalate` | nurse, doctor |
  | `escalationReview` | doctor |
  | `riskAssessment` | nurse, doctor |
  | `edd` | doctor |
  | `dischargeChecklist` | nurse, doctor |
- **Audit summaries** use fixed strings and list values only:
  - `Obs frequency: Hourly for 8 h`
  - `Obs frequency override cancelled`
  - `Obs frequency override ended: deterioration`
  - `Escalation: doctor informed`
  - `Escalation reviewed: Continue current plan`
  - `Risk assessment: Morse 50 High`
  - `EDD set: 2027-01-02`
  - `Medically fit for discharge` / `Medically fit removed`
  - `Discharge checklist: Transport arranged` / `Discharge checklist unticked: Transport arranged`

  The name of the doctor informed never appears in the audit.
- **Commit trailer:** every commit message ends with exactly these two lines, with no other Co-Authored-By line:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01CfArBQsdCopEqFFCaspNgU`

## Review Focus

1. **Obs before any ward vitals, and partial sets.** Obs are due at ward arrival. A partial set never resets the clock. An ICU or ER set from before the move does not count. Tested in Task 1.
2. **Escalation state changes:**
   - urgent → emergency voids the informed step;
   - review without informed;
   - re-trigger at the same level within 12 h stays closed;
   - a higher level, or the same level after 12 h, opens a new one;
   - leaving the ward ends it.

   Tested in Task 2.
3. **A relaxed override, then deterioration:** an 8-hourly override followed by a NEWS2 7 set gives a 15-min interval, ends the override and writes the audit line. A tighter override survives. Tested in Task 2.
4. **Risk-due boundaries:** exactly at arrival + 24 h it is due; more than 120 min past (+1561 min) it is overdue. Redo intervals are measured from the last assessment. Re-arriving on the ward resets to arrival + 24 h. Tested in Task 3.
5. **Leaving the ward clears state:** the discharge plan clears, escalations end, overrides end. A patient sent to the ICU and back starts afresh, and history is kept. Tested in Tasks 1–3.

---

### Task 1: Ward data, obs schedule and doctor overrides

**Files:**
- Create: `hospital/src/data/ward.js`, `hospital/src/domain/obs.js`, `hospital/tests/obs.test.js`
- Modify:
  - `hospital/src/db.js`: the three arrays; version 3.
  - `hospital/src/roles.js`: the six permissions.
  - `hospital/src/domain/patients.js`: end overrides on leaving the ward, a hook for Tasks 2–3 (see Interfaces).
- Test: `hospital/tests/roles.test.js`, `hospital/tests/db.test.js`

**Interfaces:**
- **Produces, `data/ward.js`:**
  - `OBS_INTERVALS` (rule list);
  - `OVERRIDE_INTERVALS`, `OVERRIDE_DURATIONS`, `OVERRIDE_REASONS`;
  - `ESCALATION` (levels, targets, `REVIEW_OUTCOMES`, `REOPEN_AFTER_MIN = 720`, `INFORMED_BACK_MIN = 120`);
  - `RISK_TOOLS` (`{ id, name, items: [{ id, label, options: [{ label, points }] }], levels: [{ min, max, label }], redoMin }` for `morse`, `braden`, `padua`, `must`);
  - `RISK_FIRST_DUE_MIN = 1440`, `RISK_OVERDUE_MIN = 120`;
  - `DISCHARGE_CHECKLIST` (`[{ id, label }]`), `EDD_MAX_DAYS = 60`;
  - `intervalLabel(min)`: 15 → `Continuous`, 60 → `Hourly`, 240 → `4-hourly`, 720 → `12-hourly`, others → `Every N min` / `N-hourly`.
- **Produces, `domain/obs.js`:**
  - `wardStayStart(patient)`: the ISO `from` of the current ward stay, or null.
  - `news2Interval(score)`: minutes. `score` is `news2()`'s result.
  - `activeOverride(db, patient, now)`: the record or null.
  - `setObsOverride(db, actor, patientId, { intervalMin, durationMin, reason })`: patient must be on the ward.
  - `cancelObsOverride(db, actor, patientId)`.
  - `obsStatus(db, patient, now)`: null if not on the ward; otherwise:
    ```
    { lastAt, score, intervalMin, source: 'news2'|'override', override, dueAt, flag: 'ok'|'amber'|'red', minutesToDue }
    ```
  - `leaveWard(st, patient, at)`: called inside the transfer and discharge commits whenever the current stay leaves `ward`. It ends active overrides (`endedAt`, `endedReason: 'left ward'`). Tasks 2 and 3 extend it to end escalations and clear the discharge plan.
- **Override record:**
  ```
  { id, patientId, intervalMin, durationMin, reason, setAt, setBy, until|null, endedAt|null, endedReason|null }
  ```

- [ ] **Step 1: Write failing tests** (`obs.test.js`):
  - `news2Interval`:
    - 0 → 720;
    - 3 → 240;
    - a single 3 with total 3 → 60;
    - 5 → 60;
    - 7 → 15.
  - `obs due at ward arrival with no ward vitals`. An ER set recorded before the transfer does not count.
  - `partial set does not reset the clock`.
  - Flags: due in 31 min is ok; in 30 min amber; at due time amber; 1 min past red.
  - `override replaces interval while active; expires at until; cancel ends it; audit 'Obs frequency: Hourly for 8 h'`, and `'Obs frequency: 8-hourly until cancelled'` for a null duration.
  - Refusals: nurse; patient not on the ward; an interval not in the list.
  - `transfer to ICU ends the override; obsStatus null off the ward`.

  In `roles.test.js`: the six permissions.

  In `db.test.js`: a version-2 state reseeds, and the new arrays are in `emptyState`.
- [ ] **Step 2: Run** `cd hospital && npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit:** `Add ward data, NEWS2-driven obs schedule and doctor obs overrides`.

### Task 2: Escalation tracking

**Files:**
- Create: `hospital/src/domain/escalation.js`, `hospital/tests/escalation.test.js`
- Modify:
  - `hospital/src/domain/vitals.js`: after a ward vitals set is saved, in the same commit, end a relaxed override when the set opens or raises an escalation.
  - `hospital/src/domain/obs.js`: `leaveWard` ends open escalations.

**Interfaces:**
- **Consumes:** `news2`, `vitalsFor`, `wardStayStart`, `activeOverride`, `news2Interval`, `ESCALATION`.
- **Escalation record:**
  ```
  { id, patientId, level, triggerAt, informed: { at, by, doctorId|null, doctorOther|null }|null,
    reviewed: { at, by, outcome }|null, endedAt|null, endedReason|null }
  ```
  - **Created lazily:** the first write action (`recordInformed` or `recordReviewed`) creates the record for the currently open escalation computed on read.
  - **Level rises:** when an open record's computed level rises to `emergency`, the read model reports `informed: null` for the emergency level and `triggerAt` = the first ≥7 set. The write that informs stores the new level and triggerAt.
- **Produces:**
  - `escalationStatus(db, patient, now)`: null if not on the ward. Otherwise `{ open, level, triggerAt, informed, reviewed, informedLate, reviewLate, minutesOpen }` for the current open escalation, or `{ open: false, lastReviewed }`.
  - `recordInformed(db, actor, patientId, { doctorId, doctorOther, at })`: permission `escalate`. Refused when no escalation is open.
  - `recordReviewed(db, actor, patientId, { outcome, at })`: permission `escalationReview`. Refused when none is open. Closes it.
  - `escalationTriggerLevel(score)`: `'urgent' | 'emergency' | null`.

- [ ] **Step 1: Write failing tests** (`escalation.test.js`):
  - `NEWS2 5 set on ward opens urgent; informed late after 30 min; review late after 60`.
  - `single-parameter 3 opens urgent`.
  - `rise to emergency voids informed and restarts clocks at first ≥7 set`.
  - `review without informed closes; record shows informed null`.
  - `after review: same level within 720 min stays closed; higher level opens; same level after 720 min opens`.
  - `informed time >120 min back refused; future refused; nurse cannot review; audit summaries exact, no doctor name`.
  - `relaxed override (480) ended by a NEWS2 7 set with audit 'Obs frequency override ended: deterioration'; a 15-min override survives`.
  - `leaving the ward ends an open escalation`.
  - `ER/ICU sets do not open ward escalations`.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit:** `Add ward escalation tracking and end relaxed obs overrides on deterioration`.

### Task 3: Risk assessments and discharge planning

**Files:**
- Create: `hospital/src/domain/risk.js`, `hospital/src/domain/discharge-plan.js`, `hospital/tests/risk.test.js`, `hospital/tests/discharge-plan.test.js`
- Modify:
  - `hospital/src/domain/obs.js`: `leaveWard` clears `p.dischargePlan`.

**Interfaces:**
- **Consumes:** `RISK_TOOLS`, `RISK_FIRST_DUE_MIN`, `RISK_OVERDUE_MIN`, `DISCHARGE_CHECKLIST`, `EDD_MAX_DAYS`, `wardStayStart`.
- **Produces, risk:**
  - `scoreRisk(toolId, answers)`: returns `{ total, level }`. It throws on a missing or unknown answer.
  - `recordRisk(db, actor, patientId, toolId, answers)`: permission `riskAssessment`. Allowed in any unit for an active patient. Audit `Risk assessment: Morse 50 High`.
  - `riskHistory(db, patientId, toolId)`.
  - `riskStatus(db, patient, now)`: null when not on the ward. Otherwise `{ tools: { <id>: { last|null, dueAt, state: 'ok'|'due'|'overdue' } }, anyDue }`.
- **Produces, discharge plan:**
  - `setEdd(db, actor, patientId, dateStr)`;
  - `setMedicallyFit(db, actor, patientId, bool)`;
  - `setChecklistItem(db, actor, patientId, itemId, bool)`;
  - `dischargePlanStatus(patient, now)`: `{ edd, eddLabel: 'Today'|'Tomorrow'|'Fri 2 Jan'|'Overdue 2 d'|null, fit, done, total, missing: [labels] }`, or null when not on the ward.
  - Refusals: a no-op change; an EDD in the past or more than 60 days ahead; an unknown item; the wrong role.
- **Discharge warning:** `dischargePatient` is not changed. The warning is UI-only (Task 4), and reads `dischargePlanStatus`.

- [ ] **Step 1: Write failing tests:**
  - `scoreRisk`:
    - Morse: all highest options → 125 High; 25 → Moderate; 24 → Low.
    - Braden: all lowest → 6 Very high; 19 → No risk; 15 → Mild; 13 → Moderate; 10 → High; 9 → Very high.
    - Padua: 4 → High; 3 → Low.
    - MUST: 2 → High; 1 → Medium; 0 → Low.
    - A missing answer throws.
  - `riskStatus`:
    - first due at ward arrival + 1440: ok at +1439; due at +1440; overdue at +1561 (more than 120 past);
    - redo measured from the last assessment;
    - re-arriving on the ward resets to the new arrival + 1440.
  - `recordRisk audit exact; refused for discharged; allowed for ICU patient`.
  - `discharge plan`:
    - EDD today OK; yesterday refused; +61 days refused;
    - `eddLabel` Today / Tomorrow / weekday date / `Overdue 2 d`;
    - fit toggle audits;
    - checklist tick/untick audits; `done/total`;
    - nurse cannot set EDD but can tick;
    - leaving the ward clears the plan.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit:** `Add scored ward risk assessments and discharge planning`.

### Task 4: Chart Ward panel and forms

**Files:**
- Create: `hospital/src/ui/ward.js`
- Modify:
  - `hospital/src/ui/chart.js`: the Ward panel at the top of the Overview for ward patients. The risk tools are also reachable from the Overview for ER and ICU patients.
  - `hospital/src/ui/admin.js`: the discharge form shows the checklist warning.
  - `hospital/styles.css`
  - `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- **Consumes:** all Task 1–3 functions; `inputValue` (`ui/dom.js`) for every input read; `runAction`/`showError` as the existing chart actions use them; `can`.
- **Produces** (for Task 5):
  - `obsText(status)`: e.g. `Due 14:00`, `Due in 20 min`, `Overdue 45 min`.
  - `escalationText(status)`: e.g. `Urgent · not informed 40 min`, `Emergency · informed, not reviewed 20 min`, `—`.
  - `riskChips(status)`: elements.
  - `dischargeText(status)`.

All are exported from `ui/ward.js`.

Details the brief fixes:
- **Ward panel sections, in order:**
  1. **Obs:**
     - a line such as `Hourly (NEWS2 5) · last 13:10 · due 14:10`, or `Hourly (Dr Haddad, until 18:00)`, with the flag class;
     - a doctor gets **Change frequency** (interval, duration and reason selects) and **Cancel override**.
  2. **Escalation**, shown only when open or reviewed in the last 12 h:
     - level, trigger time and the two steps with their late flags;
     - **Doctor informed**: a select of doctor-role staff plus "Other" with a text field, and a time;
     - **Reviewed** (doctor only): outcome select and time.
  3. **Risk assessments:**
     - for each tool: last score, level, date, next due and state;
     - **Assess** opens that tool's form (a radio group per item with the points shown) and saves;
     - **History** lists earlier scores.
  4. **Discharge plan:**
     - EDD date input (doctor) with its label;
     - a **Medically fit** toggle (doctor);
     - checklist checkboxes (nurse and doctor).
- **Forms:** every form has Cancel, and none of them prints `null`, `undefined` or `NaN`.
- **Discharge form warning:** `2 checklist items not done: Transport arranged, Follow-up arranged`, shown for ward patients with an incomplete checklist.

- [ ] **Step 1: Write the smoke step** `ward escalation and risk on the chart`:
  - Sign in as N2001.
  - Open a ward patient and record a complete vitals set scoring NEWS2 ≥ 5.
  - The panel shows `Urgent`.
  - Record **Doctor informed** (pick a doctor).
  - Do a Morse assessment that scores High; the panel shows `High`.
  - Sign in as D1001: **Reviewed** with `Continue current plan`; the escalation shows as reviewed.
  - Set EDD to today; the label shows `Today`.
- [ ] **Step 2: Run** the smoke test. Expected: the new step FAILS.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit:** `Add the Ward panel: obs schedule, escalation, risk assessments and discharge plan`.

### Task 5: Ward board, handover, seed, README

**Files:**
- Modify:
  - `hospital/src/ui/board.js`: ward columns, sort and summary.
  - `hospital/src/domain/handover.js`, `hospital/src/ui/handover.js`: the ward block.
  - `hospital/src/seed.js`, `hospital/README.md`
  - `hospital/tests/handover.test.js`, `hospital/tests/seed.test.js`, `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- **Consumes:**
  - `obsStatus`, `escalationStatus`, `riskStatus`, `dischargePlanStatus`;
  - `obsText`, `escalationText`, `riskChips`, `dischargeText` (`ui/ward.js`).

Details the brief fixes:
- **Ward board columns:** the existing ones, plus Obs due (flag class), Escalation, Risk (Morse and Braden chips plus `Risk due`), and Discharge (`eddLabel` plus `Fit` plus `done/total`). The ER and ICU boards are unchanged.
- **Ward sort:**
  1. open emergency escalations;
  2. open urgent escalations;
  3. red obs;
  4. bed order.
- **Summary line:** `Obs overdue <n> · Escalations open <n> · Risk due <n> · Home today <n>`, counting ward patients only.
- **Handover ward block:**
  - obs frequency and next due;
  - the open escalation and its status, or the last review outcome in this shift;
  - all four risk levels;
  - EDD, Fit and checklist progress.
- **Seed:** at least 8 ward patients covering the spec's sample list, created through the domain functions with the seed clock, with times relative to now. The seed must stay fast; report its timing.
- **README:** a "Ward" section.

- [ ] **Step 1: Write failing tests:**
  - `handover ward card has ward block; ER/ICU card none`.
  - `seed has ward data`, asserting every item in the spec's sample list.
  - Smoke step `ward board flags and sorts`: summary line present; the first row is the open escalation; an overdue-obs row has the red class; a `Home today` patient shows `Today`.
- [ ] **Step 2: Run** `npm test` and the smoke test. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit:** `Show ward obs, escalations, risk and discharge on the board and handover; add ward sample data`.
