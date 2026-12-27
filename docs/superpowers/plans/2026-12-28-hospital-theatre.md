# Hospital Operating Theatre Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an operating theatre section covering:
- surgical cases booked onto per-theatre daily lists;
- surgical, anaesthesia and blood consent before the operating room, reusing tablet signatures;
- a ward pre-op checklist;
- the WHO surgical safety checklist, with a domain-enforced sign-in consent gate;
- a write-once operation note that states how any unplanned additional procedure was consented;
- recovery with an Aldrete score;
- new surgeon, anaesthetist and theatre nurse roles;
- a Theatres page, a Surgery chart tab, chips, handover lines and sample data.

**Architecture:**
- **Data:** `src/data/theatre.js` holds every list and placeholder.
- **Domain:** `src/domain/theatre.js` owns cases (book, move, reorder, cancel, consent linking, emergency consent, pre-op, WHO checklist and gate, `caseStatus`). `src/domain/surgery-note.js` owns the operation note, addenda and recovery.
- **Consent:** `src/domain/consent.js` gains consent kinds (`procedure`, `surgical`, `anaesthesia`).
- **UI:** `src/ui/theatre.js` (Theatres page) and `src/ui/surgery.js` (Surgery chart tab). `src/ui/consent.js` forms take a kind.
- **Rules:** all status is worked out on read. Every write goes through `db.commit` with `assertCan`.

**Tech Stack:** plain ES modules, no build, no dependencies. Tests with `node --test`, plus the Playwright smoke test (`hospital/tests/e2e/smoke.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-28-hospital-theatre-design.md` (binding; its "controller's call" lines are binding too, including the "Addition: histopathology" section).

## Global Constraints

### Scope, tests and storage
- **Scope:** only `hospital/` and `docs/` change. The root pathways app is never modified.
- **Running tests:** `cd hospital && npm test`. Smoke: `node hospital/tests/e2e/smoke.mjs` from the repo root.
- **Writes:** every write goes through `db.commit` with `assertCan` and `guardActive`. Validation runs before the commit. The cross-tab revision check stays as it is.
- **Storage:** add `cases` to `emptyState()` and bump `version` to 5. Old saved data reseeds once.

### Roles and staff
- **Roles** (in `src/roles.js`): add `surgeon` (Surgeon), `anaesthetist` (Anaesthetist) and `theatre_nurse` (Theatre nurse).
- **Doctor-role helper:** export `DOCTOR_ROLES = ['doctor', 'surgeon', 'anaesthetist']` and `isDoctor(staffOrRole)`. Every existing `role === 'doctor'` staff check that means "a doctor" uses it:
  - `domain/procedures.js` (second doctor, operator);
  - `domain/escalation.js`;
  - `ui/consent.js`, `ui/procedures.js`, `ui/ward.js`.
  - `ui/admin.js` attending select: include the doctor roles.
- **Staff** (password `demo1234`):

  | ID | Name | Role |
  |---|---|---|
  | `sur-1` S7001 | Dr. Orrin Vance | surgeon |
  | `sur-2` S7002 | Dr. Petra Sollis | surgeon |
  | `ana-1` A8001 | Dr. Linus Carrow | anaesthetist |
  | `thn-1` T8101 | Nurse Wren Hollow | theatre_nurse |
- **Permissions:** new ones, verbatim:

  | Permission | Roles |
  |---|---|
  | `bookCase` | surgeon |
  | `surgicalConsent` | surgeon |
  | `anaesthesiaConsent` | anaesthetist |
  | `preop` | nurse, theatre_nurse |
  | `whoChecklist` | theatre_nurse, surgeon, anaesthetist |
  | `operationNote` | surgeon |
  | `recovery` | theatre_nurse |
  | `recoveryOverride` | anaesthetist |

  Widened: `doctorNote`, `order`, `vitals`, `consent` and `procedure` also include surgeon and anaesthetist.

### Data in `src/data/theatre.js`
- **Theatres and operations:**
  - `THEATRES`: `[{id:'or1',name:'OR 1'},{id:'or2',name:'OR 2'}]`.
  - `OPERATIONS`: the 10 spec entries exactly (sides, bloodLikely, minutes, additional), plus placeholder risks, benefits and alternatives arrays. Ids:

    | Id | Operation |
    |---|---|
    | `lap_appendix` | Laparoscopic appendicectomy |
    | `lap_chole` | Laparoscopic cholecystectomy |
    | `hernia` | Inguinal hernia repair |
    | `hemiarthroplasty` | Hip hemiarthroplasty |
    | `laparotomy` | Laparotomy |
    | `knee_scope` | Knee arthroscopy |
    | `debridement` | Wound debridement |
    | `orif` | Open reduction and internal fixation |
    | `tracheostomy` | Tracheostomy |
    | `bka` | Below-knee amputation |
  - `operationInfo(id)` throws `Unknown operation`.
- **Anaesthesia:**
  - `ANAESTHESIA_TYPES`: `General`, `Spinal`, `Epidural`, `Regional block`, `Sedation`, `Local`.
  - `ANAESTHESIA_RISKS`: keyed by type, placeholder arrays.
  - `CASE_URGENCY`: `Elective`, `Urgent`, `Emergency`.
- **Pre-op:** `PREOP_CHECKLIST` holds these 9 items, verbatim and in order:

  | Id | Label | Rule |
  |---|---|---|
  | `identity` | Identity band correct | `mustYes: true` |
  | `allergies` | Allergies checked and recorded | `mustYes: true` |
  | `fasting` | Fasting confirmed | `mustYes: true`, `fastingTimes: true` |
  | `consent` | Consent forms present | `mustYes: true` |
  | `site` | Operation site marked | `mustYesIf: 'sides'` |
  | `jewellery` | Jewellery, make-up and prostheses removed | |
  | `pregnancy` | Pregnancy test done | |
  | `blood` | Group and save / blood available | `mustYesIf: 'bloodLikely'` |
  | `meds` | Pre-op medicines given or withheld as instructed | |
- **WHO checklist:** `WHO_CHECKLIST` = `{ signIn: [...7], timeOut: [...5], signOut: [...5] }`. Labels are verbatim from the spec, ids short snake_case.
- **Other lists, verbatim from the spec:**
  - `OP_COMPLICATIONS`;
  - `ADDITIONAL_CHOICES` (`None`, `Covered by consent`, `Life-threatening — done without consent`, `Not done — needs consent after waking`);
  - `CANCEL_REASONS`;
  - `RECOVERY_OVERRIDE_REASONS` (`Transfer to ICU`, `Other`);
  - `ABANDONED_BEFORE_START = 'Abandoned before start'`.
- **Aldrete:** `ALDRETE` = 5 items (activity, respiration, circulation, consciousness, saturation), each with options `[{points:0|1|2,label}]` using the standard Aldrete wording. `ALDRETE_DISCHARGE = 9`.
- **Scheduling constants:** `CASE_MAX_DAYS = 60`, `LIST_START = '08:00'`.

### Consent kinds
- A consent record gains `kind: 'procedure'|'surgical'|'anaesthesia'`; a missing value counts as `procedure`.
- **Surgical:** `procedureId` is an operation id. It stores `additional: [..]` and needs `surgicalConsent`.
- **Anaesthesia:** it stores `anaesthesiaType`, with `procedureId` and `side` null. It needs `anaesthesiaConsent`. `Local` is refused, because local anaesthesia needs no consent.
- **Validity, withdrawal, expiry and print** are unchanged.
- **Audit:**
  - `Consent signed: <operation name> (<type>)` for surgical;
  - `Consent signed: Anaesthesia — <anaesthesiaType> (<type>)` for anaesthesia.
- **Emergency case consent:** created only through `recordCaseEmergencyConsent`, with kind `surgical`, type `Emergency — consent not possible`, both doctors' signatures, a reason, an optional other, and `additional`. It covers surgical and anaesthesia consent. It covers blood only when the reason is `Life-threatening emergency`.

### The sign-in gate
Ticking any sign-in item, and completing sign in, requires all of the following:
- the case is not cancelled;
- the patient is active;
- pre-op is complete, or skipped with `Skipped — emergency` (Emergency cases only; surgeon or anaesthetist);
- every required consent is linked and valid now:
  - surgical: same patient, operation and side; not used;
  - anaesthesia: same type; not needed for Local;
  - blood: a valid unused `transfusion` procedure consent when `bloodLikely`;
  - or an emergency case consent standing in, as above.

Phases go in order. A phase locks when complete, and nothing is ticked twice. Once sign in is complete, a later withdrawal does not undo it.

### Consents marked used
- At sign out complete, every linked consent is marked used.
- **Exception, `Abandoned before start`:** only the anaesthesia consent is marked used. The surgical consent stays unused.
- Cancelling with `Patient declined` or `Entered in error` withdraws the linked unused consents, with withdraw reasons `Patient withdrew` and `Entered in error` respectively.

### Operation note rules
- **Write once,** with addenda `{ at, by, text, kind: 'addendum'|'discussed' }`.
- **Times** are ≤ now and in order: intoTheatre ≤ anaesthesiaStart ≤ knifeToSkin ≤ closure ≤ outOfTheatre. intoTheatre is at most 24 h back. Recordable after time out.
- **Additional procedure rules:**
  - `Covered by consent` needs one or more items from the linked consent's `additional` list, and is refused when the list is empty.
  - If the operation performed is a different catalogue operation from the booked one, `None` is refused. `Covered by consent` then needs a picked item whose text includes that operation's name (case-insensitive); otherwise the choice must be `Life-threatening`.
  - `Life-threatening` needs a second doctor-role staff member other than the actor, and procedure text.
  - `Not done` needs finding text.
  - The side never differs from the booking.

### Recovery and status
- **Recovery discharge** needs an operation note and a latest Aldrete ≥ 9, or a `recoveryOverride` with a reason. Destination is `Back to <unit label>` or `ICU — transfer needed`.
- **`caseStatus` label precedence:**
  1. `Cancelled`
  2. `Not done — discharged`
  3. `Done — abandoned`
  4. `Done`
  5. `In recovery`
  6. `Sign out done`
  7. `Operation in progress`
  8. `Signed in`
  9. `Ready for theatre`
  10. `Pre-op pending`
  11. `Consent pending`

### Audit strings (fixed; no names, signatures or free text)
- `Case booked: <op>`, `Case moved`, `Case reordered`, `Case cancelled: <reason>`
- `Consent linked: <op>`
- `Pre-op checklist complete: <op>`, `Pre-op skipped: emergency`
- `Sign in complete: <op>`, `Time out complete: <op>`, `Sign out complete: <op>`
- `Operation note recorded: <op>` + ` (<choice>)` when the choice isn't None
- `Operation note addendum: <op>`
- `Arrived in recovery`, `Aldrete <n>`, `Discharged from recovery`

`<op>` is the catalogue operation name.

### Commit trailer
Every commit message ends with exactly these two lines and no other Co-Authored-By:
```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01CfArBQsdCopEqFFCaspNgU
```

## Review Focus

1. **No route around the sign-in gate:**
   - each missing, withdrawn, expired, used, wrong-operation, wrong-side or wrong-type consent;
   - a Local anaesthetic skipping anaesthesia consent correctly;
   - blood likely with an emergency reason other than life-threatening;
   - emergency consent on a non-Emergency case;
   - pre-op skipped on a non-Emergency case;
   - linking after sign in.

   Tested in Task 2.
2. **The additional-procedure rules:** a different operation with `None`, `Covered by consent` with an item not on the list, and an empty list. Tested in Task 3.
3. **List order and moving:** a new Emergency case goes to the top; moving a case to another date puts it at the end; nothing moves after sign in; estimated start times are 08:00 plus the cumulative minutes of the earlier non-cancelled cases. Tested in Task 2 (domain) and Task 5 (page).
4. **Existing doctor-only flows accept surgeons and anaesthetists where they now should, and nothing else widens:** a surgeon can co-sign a procedure's emergency consent; a theatre nurse cannot write a doctor note. Tested in Task 1.
5. **Time-of-day independence:** the seed and handover tests pass at 07:00, 19:00 and just after midnight. Tested in Task 5.

---

### Task 1: Roles, theatre data, consent kinds, storage v5

**Files:**
- Create:
  - `hospital/src/data/theatre.js`
  - `hospital/tests/theatre-data.test.js`
- Modify:
  - `hospital/src/roles.js`
  - `hospital/src/db.js`
  - `hospital/src/domain/consent.js`
  - `hospital/src/domain/procedures.js`
  - `hospital/src/domain/escalation.js`
  - `hospital/src/ui/consent.js`
  - `hospital/src/ui/procedures.js`
  - `hospital/src/ui/ward.js`
  - `hospital/src/ui/admin.js`
- Test: `hospital/tests/roles.test.js`, `consent.test.js`, `db.test.js`, `staff.test.js`, `procedures.test.js`

**Interfaces:**
- **Produces:**
  - `DOCTOR_ROLES` and `isDoctor(x)` (a staff object or a role string);
  - everything listed under "Data in `src/data/theatre.js`" above;
  - `signConsent(db, actor, patientId, input)` accepts `input.kind`:
    - `'surgical'` with `{ procedureId: <operation id>, side, additional: [string], ...existing fields }`;
    - `'anaesthesia'` with `{ anaesthesiaType, ...existing fields }`;
  - `consentState` and `consentValid` work for every kind;
  - `consentsFor` is unchanged.

- [ ] **Step 1: Write failing tests.**
  - Roles:
    - the 3 roles, the 8 new permissions, and the 5 widened ones;
    - a theatre nurse cannot `doctorNote`;
    - `isDoctor('surgeon')` is true; `isDoctor({role:'theatre_nurse'})` is false.
  - Staff: S7001, S7002, A8001 and T8101 sign in with `demo1234`.
  - Data: 10 operations, with their ids, sides and bloodLikely as listed above; the checklist lengths 9/7/5/5; `operationInfo('x')` throws.
  - Consent:
    - a surgeon signs surgical consent for `hernia`, side Right, with `additional`; the audit is exact;
    - a doctor (`doctor` role) is refused surgical consent;
    - an anaesthetist signs `General`; the audit is `Consent signed: Anaesthesia — General (Patient)`;
    - `Local` is refused;
    - a surgeon is refused anaesthesia consent;
    - existing consents without `kind` still behave as procedure consents.
  - Procedures: a surgeon (`sur-1`) can be the second doctor on a procedure emergency consent and the operator; a theatre nurse cannot.
  - DB: a version-4 state reseeds.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit** `Add theatre roles and data, surgical and anaesthesia consent kinds`.

### Task 2: Cases, lists, consent linking, pre-op, WHO checklist and the gate

**Files:**
- Create: `hospital/src/domain/theatre.js`, `hospital/tests/theatre.test.js`

**Interfaces:**
- **Consumes:** Task 1 data and consent, `useConsent`, `withdrawConsent` logic (an in-commit form if needed), `cleanSignature`.
- **Case record:**
  ```
  { id, patientId, operationId, side, urgency, theatreId, date: 'YYYY-MM-DD', position, anaesthesiaType, bloodLikely,
    minutes, indication, surgeonId, anaesthetistId|null, bookedAt, bookedBy,
    consents: { surgical: id|null, anaesthesia: id|null, blood: id|null }, emergencyConsentId: null|id,
    preop: { answers: { <itemId>: { value: 'Yes'|'N/A', at, by } }, lastFood: iso|null, lastFluid: iso|null, completeAt: null|iso, skipped: null|{ at, by } },
    who: { signIn: { ticks:{}, completeAt }, timeOut: {...}, signOut: {...} },
    note: null, recovery: null, cancelled: null|{ at, by, reason } }
  ```
- **Produces:**
  - Booking and the list:
    - `bookCase(db, actor, patientId, input)`;
    - `moveCase(db, actor, caseId, { theatreId, date })`;
    - `reorderCase(db, actor, caseId, 'up'|'down')`;
    - `cancelCase(db, actor, caseId, reason)`.
  - Consent:
    - `linkCaseConsent(db, actor, caseId, slot: 'surgical'|'anaesthesia'|'blood', consentId)`;
    - `linkableCaseConsents(db, c, slot, now)`;
    - `recordCaseEmergencyConsent(db, actor, caseId, { reason, other, additional, doctorSignature, secondDoctorId, secondDoctorSignature })`;
    - `requiredConsents(c)` returns `['surgical', 'anaesthesia'?, 'blood'?]`.
  - Pre-op:
    - `answerPreop(db, actor, caseId, itemId, value)`;
    - `setFastingTimes(db, actor, caseId, { lastFood, lastFluid })`;
    - `skipPreop(db, actor, caseId)`.
  - WHO checklist: `tickWho(db, actor, caseId, phase: 'signIn'|'timeOut'|'signOut', itemId)`.
  - Status: `caseStatus(db, c, now)` returns `{ label, readiness: { surgical, anaesthesia, blood, preop } }`. The consent values are `'ok'|'missing'|'invalid'|'na'`; preop is `'ok'|'pending'|'skipped'`.
  - Lists:
    - `casesOn(db, theatreId, date)` (ordered by position);
    - `casesFor(db, patientId)`;
    - `listStartTimes(cases)` returns `[ 'HH:MM' ]`, with cancelled cases taking no time.
- **Booking details:**
  - `date` is a local date string between today and +60 days.
  - The surgeon must be a surgeon and the anaesthetist an anaesthetist (optional when Local).
  - New Elective or Urgent cases go to the end of the list, Emergency to the top (positions renumbered).
  - The "consent" pre-op item can be `Yes` only while every required consent is valid.
  - Completing pre-op sets `completeAt` and writes the audit.

- [ ] **Step 1: Write failing tests** (`theatre.test.js`):
  - Booking:
    - booking validation: role, the side rule, the date range;
    - an Emergency case goes to the top;
    - reorder at the edges is refused;
    - `moveCase` to another date goes to the end;
    - move or reorder after sign in is refused.
  - `listStartTimes` with 60 + 90 minutes gives `['08:00','09:00','10:30']` and skips cancelled cases.
  - Linking: the slot rules and refusals for every mismatch (operation, side, type, kind, patient, used, withdrawn, expired).
  - The gate, for each Review Focus #1 case: refused, then allowed once fixed. Phases in order; ticks locked; no double tick.
  - Emergency:
    - emergency consent only for an Emergency case;
    - it covers surgical and anaesthesia consent;
    - blood is still required unless the reason is life-threatening;
    - `skipPreop` only for Emergency, by a surgeon or anaesthetist.
  - Consent use and cancelling:
    - at sign out complete, the consents are marked used;
    - cancel `Patient declined` withdraws the linked unused consents;
    - cancel after sign in is refused.
  - `caseStatus` labels follow the precedence through a full flow.
  - Discharge makes the label `Not done — discharged` and writes are refused.
  - The audit strings are exact.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `Add theatre cases, lists, pre-op and the WHO checklist with a consent gate`.

### Task 3: Operation note, addenda and recovery

**Files:**
- Create: `hospital/src/domain/surgery-note.js`, `hospital/tests/surgery-note.test.js`
- Modify: `hospital/src/domain/theatre.js` (the status labels for abandoned and done; consent use for abandoned)

**Interfaces:**
- **Produces:**
  - Note: `recordOperationNote(db, actor, caseId, input)` takes
    ```
    { assistant, anaesthetistId, times: { intoTheatre, anaesthesiaStart, knifeToSkin, closure, outOfTheatre },
      operationPerformed: <operation id>|'Abandoned before start', findings, details, implants, specimens: boolean,
      specimenText, bloodLoss, complications: [..], complicationOther, postOp,
      additional: { choice, items: [..], secondDoctorId, procedureText, findingText } }
    ```
  - Addenda: `addNoteAddendum(db, actor, caseId, text)` and `recordDiscussedAfterSurgery(db, actor, caseId, text)` (only when the choice was `Not done`).
  - Recovery:
    - `arriveRecovery(db, actor, caseId, at)`;
    - `scoreAldrete(db, actor, caseId, { activity, respiration, circulation, consciousness, saturation })` returns the total;
    - `overrideRecovery(db, actor, caseId, reason, other)`;
    - `dischargeRecovery(db, actor, caseId, destination: 'unit'|'icu')`.
  - Flags: `caseFlags(db, c, now)` returns `{ consentAfterSurgery: boolean, icuTransferNeeded: boolean }`. `icuTransferNeeded` clears once the patient's current unit is `icu`.
- **Rules:**
  - Note: it is written after time out, once only; further writes are refused with `Operation note already recorded — add an addendum`.
  - Recovery arrival: after sign out.
  - Recovery discharge: needs the note and Aldrete ≥ 9, or an override.
  - Abandoned before start: the label is `Done — abandoned` after recovery discharge, and the surgical consent stays unused (the Task 2 sign-out "mark used" respects it).

- [ ] **Step 1: Write failing tests:**
  - Note:
    - the time order and the 24 h limit;
    - a write before time out is refused;
    - a second write is refused;
    - an addendum keeps the original.
  - The additional-procedure rules (Review Focus #2):
    - a different operation with `None` is refused;
    - covered with a matching item (e.g. booked `lap_chole`, performed `laparotomy`, item `Conversion to open operation` → refused because the item doesn't name "Laparotomy"; item text `Laparotomy` → allowed);
    - life-threatening needs another doctor;
    - `Not done` sets `consentAfterSurgery` until it is discussed;
    - an emergency consent's `additional` list works.
  - Recovery:
    - an Aldrete total of 8 refuses discharge, and 9 allows it;
    - override by an anaesthetist only;
    - the ICU destination sets the flag, which clears after transfer to ICU;
    - abandoned before start gives the label and consent usage above.
  - The audit is exact, including the choice suffix.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `Add the write-once operation note with consent statements, and recovery`.

### Task 4: Surgery chart tab, consent forms by kind, header chips

**Files:**
- Create: `hospital/src/ui/surgery.js`
- Modify:
  - `hospital/src/ui/consent.js`: `consentForm` takes `kind`; `emergencyConsentForm` gets a case variant with the additional list.
  - `hospital/src/ui/chart.js`: a `surgery` tab and header chips.
  - `hospital/styles.css`
  - `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- **Consumes:** Tasks 1–3, `signaturePad`, `signatureSvg`, `inputValue`, `runAction`.
- **Produces:**
  - `surgeryChipList(db, patient, now)` returns `[{text, cls}]`:
    - `Theatre today: <op> · <label lowercased>`, or `Theatre <dd Mon>: …` for a future date (the next open case only);
    - `In theatre` (signed in and not yet out of recovery);
    - `Consent needed after surgery`;
    - `ICU transfer needed`.
  - `surgeryChips(...)` returns the elements.

Details the brief fixes:
- **Case cards,** newest first. Each shows the status label, the readiness chips and the next actions for the user's role:
  - **Consent:** Take, Link or Emergency consent for each required slot. Surgical consent is taken by a surgeon, anaesthesia by an anaesthetist, blood by any doctor role.
  - **Pre-op form:** nurse or theatre nurse, with Yes/N/A per item and the fasting times.
  - **WHO checklist:** three phase blocks; checkboxes are disabled with `Consent or pre-op incomplete — sign in locked` when the gate is closed.
  - **Operation note form:** surgeon. The additional section shows the pickers that the choice needs.
  - **Recovery:** theatre nurse. Arrival, an Aldrete form with radio options, Discharge with a destination.
  - **Override:** anaesthetist.
  - **Cancel:** surgeon, with a reason and a confirm.
  - **Addendum:** surgeon.
- **Book operation:** a surgeon-only form with every booking field. Theatre and date default to today and OR 1; the anaesthetist select lists anaesthetists.
- **Discharged patients:** read-only.
- **Signatures:** the surgical consent form shows the editable "Additional procedures that may be needed" list (one per line). Changing it clears the signatures.

- [ ] **Step 1: Write the smoke step** `theatre case end to end`:
  1. S7001 books `Inguinal hernia repair`, side Right, General anaesthesia, on a seeded ward patient.
  2. S7001 takes surgical consent (signatures drawn).
  3. As T8101: the sign-in boxes are disabled.
  4. As A8001: take anaesthesia consent.
  5. As N2001: complete pre-op.
  6. As T8101: tick sign in, time out and sign out.
  7. As S7001: record the operation note with `Covered by consent: Mesh repair`.
  8. As T8101: arrive in recovery, score Aldrete 10, discharge back to the unit.
  9. The card shows `Done`, and the header has no theatre chip.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit** `Add the Surgery chart tab with consent, pre-op, WHO checklist, operation note and recovery`.

### Task 5: Theatres page, board chips, handover, seed, README

**Files:**
- Create: `hospital/src/ui/theatre.js`
- Modify:
  - `hospital/src/ui/app.js` and `routes.js`: a `Theatres` nav link and the route `#/theatres` and `#/theatres/<YYYY-MM-DD>`.
  - `hospital/src/ui/board.js`: Alerts chips.
  - `hospital/src/domain/handover.js` and `hospital/src/ui/handover.js`.
  - `hospital/src/seed.js`, `hospital/README.md`.
  - `hospital/tests/handover.test.js`, `hospital/tests/seed.test.js`, `hospital/tests/e2e/smoke.mjs`.

**Interfaces:**
- **Consumes:** `casesOn`, `listStartTimes`, `caseStatus`, `caseFlags`, `surgeryChipList`, `reorderCase`, `squiggle`.

Details the brief fixes:
- **Theatres page:**
  - A header with the date and Previous day / Today / Next day.
  - Summary: `<n> cases · <n> consent pending · <n> in theatre · <n> cancelled`, where in theatre means signed in and not yet discharged from recovery.
  - One column per theatre. Each row shows:
    - its position and estimated start;
    - the patient name, linking to `#/patient/<id>/surgery`;
    - operation and side;
    - an urgency chip (red for Emergency);
    - the surgeon's name;
    - the status label;
    - readiness chips (`Surgical ✓`/`✗`, `Anaesthesia ✓`/`✗`/`—`, `Blood ✓`/`✗`/`—`, `Pre-op ✓`/`✗`).
  - Surgeons see ▲▼. Cancelled rows are struck through, at the end.
  - On phones the columns stack, with data-labels.
- **Board Alerts chips** (every unit): `Theatre today`, `In theatre`, `Consent needed after surgery`, `ICU transfer needed`. The existing `Consent pending` also counts a case with a missing or invalid required consent booked for today or tomorrow.
- **Handover block:**
  - operations today and tomorrow (operation, status);
  - done this shift (operation, complications or `None`, plus the additional choice when it isn't None, or `abandoned`).
  - The block is omitted when empty.
- **Seed** (through domain functions, using the seed clock), covering every spec sample item:
  - Today: one Done, one In recovery, one Operation in progress, one Ready for theatre, one Consent pending (no anaesthesia consent), and one Cancelled (`Theatre time ran out`).
  - An emergency laparotomy from an ER patient, with an emergency consent co-signed by `ana-1` and the note `Covered by consent: Bowel resection`.
  - One completed case with `Not done — needs consent after waking`.
  - Tomorrow: two booked cases.

  Keep the seeded ICU patient the procedure smoke step relies on untouched. Report the seed timing.
- **README:** an "Operating theatre" section covering:
  - the flow;
  - consent before and in the operating room;
  - the new accounts;
  - that the patient keeps their bed while in theatre;
  - that scheduling is a simple list.

- [ ] **Step 1: Write failing tests:**
  - `handover shows theatre cases today/tomorrow and done this shift`.
  - `seed has theatre data`, at 07:00, 19:00 and 00:05.
  - Smoke step `theatres page lists cases in order with summary and readiness`:
    - the summary text;
    - start times;
    - a surgeon reorders a case and the order changes;
    - a nurse sees no ▲▼;
    - Next day shows tomorrow's two cases;
    - the board shows `In theatre` and `Theatre today` chips.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit** `Add the Theatres page, theatre chips, handover and sample data`.

### Task 6: Histopathology domain (specimens, frozen section, requests, reports)

**Files:**
- Create:
  - `hospital/src/data/histology.js` (the spec's lists, verbatim)
  - `hospital/src/domain/histology.js`
  - `hospital/tests/histology.test.js`
- Modify:
  - `hospital/src/roles.js`: role `pathologist`; account `pat-1` H4101 Dr. Mira Osk; permissions `logSpecimen`, `receiveSpecimen`, `reportHistology`, `reviewHistology` as in the spec.
  - `hospital/src/db.js`: add `histology` and `specimens` arrays, and bump the version to 6.
  - `hospital/src/domain/theatre.js`: the sign-out item `Specimens labelled`; send routine specimens at sign-out complete.
  - `hospital/src/domain/surgery-note.js`: the note's specimens are filled in from the log.
  - `hospital/src/domain/procedures.js`: procedure records can log specimens.

**Interfaces:**
- **Specimen record:**
  ```
  { id, requestId, label, letter, site, description, container, pots, frozen: boolean, takenAt, loggedBy,
    labelledAt|null, sentAt|null, received: null|{ at, by, problem, resolved: null|{ at, by } },
    frozenResult: null|{ category, text, at, by, surgeonTold } }
  ```
- **Request record:**
  ```
  { id, patientId, source: { kind: 'case'|'procedure', id }, clinicalDetails, createdAt, report: null|{ macro, micro, diagnosis, comment, urgent, at, by },
    addenda: [..], reviewed: null|{ at, by } }
  ```
- **Produces:**
  - Logging:
    - `logSpecimen(db, actor, { kind, id }, { site, description, container, pots, frozen, takenAt })`. For a case, this is allowed between time out complete and sign-out complete. For a procedure, between time-out complete and done, plus up to 2 h after done.
    - `confirmLabelled(db, actor, specimenId)`;
    - `setClinicalDetails(db, actor, requestId, text)`, allowed until anything is sent.
  - Lab and pathologist:
    - `receiveSpecimen(db, actor, specimenId, { at, problem })`;
    - `resolveSpecimenProblem(db, actor, specimenId)` (doctor roles);
    - `recordFrozenResult(db, actor, specimenId, { category, text, surgeonTold })`. `surgeonTold` must be the case surgeon or a surgeon on the case; for a procedure, the operator.
    - `reportHistology(db, actor, requestId, { macro, micro, diagnosis, comment, urgent })`. Allowed only when every non-frozen specimen is received. Written once.
    - `addHistologyAddendum(db, actor, requestId, text)`.
  - Team: `reviewHistology(db, actor, requestId)`.
  - Status and lists:
    - `histologyStatus(db, req, now)` returns `{ label, chips: [..] }`. Labels: `Not sent`, `Sent`, `Received`, `Reported`, `Reviewed`. The chip texts are exactly those in the spec. `Frozen section overdue` applies after 20 min.
    - `histologyQueue(db)` returns `{ frozen: [...], toReceive: [...], toReport: [...] }`.
    - `histologyFor(db, patientId)`.
- **Label numbers:** `H-<yy>-<NNNN>-<A..>`. NNNN is a per-year counter kept in state (`st.histologySeq`).
- **Frozen sections** are sent at logging. Routine specimens are sent at case sign-out complete, or at procedure done (or when logged after done).
- **WHO sign out** `specimens` item: refused until every logged specimen on the case has `labelledAt`.

- [ ] **Step 1: Write failing tests:**
  - Logging:
    - log windows (before time out refused; after sign out refused);
    - label format and letters A, B…;
    - a frozen section is sent immediately;
    - the sign-out `specimens` tick is refused until labelled;
    - sign out sends the routine specimens;
    - the operation note lists the labels.
  - Lab and pathologist:
    - receive by lab only; a problem shows `Specimen problem` until resolved;
    - the frozen result by the pathologist only; `surgeonTold` is validated; overdue after 20 min;
    - report refused until all received; written once; the addendum keeps the original; `urgent` gives the `Urgent histology` chip until reviewed;
    - review by doctor roles only.
  - The queue groups and order.
  - A procedure (`bone_marrow`) can log a specimen and the request flows the same way.
  - The audit strings are exact. Discharged patients are read-only for the team; the lab and pathologist can still receive and report specimens of discharged patients.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `Add histopathology specimens, frozen sections, requests and reports`.

### Task 7: Histopathology queue, specimen UI, chips, handover, seed, README

**Files:**
- Modify:
  - `hospital/src/ui/queues.js` or a new `hospital/src/ui/histology.js`: the Histopathology queue.
  - `hospital/src/ui/app.js`: `QUEUE_BY_ROLE` gets `pathologist` → histopathology; `lab` sees a Histopathology link next to Lab.
  - `hospital/src/ui/surgery.js` and `hospital/src/ui/procedures.js`: the Specimens block.
  - The chart results area, `hospital/src/ui/board.js`, `hospital/src/ui/theatre.js`, and handover in domain and UI.
  - `hospital/src/seed.js`, `hospital/README.md`, `hospital/tests/e2e/smoke.mjs`.

**Specimens block:**
- the log table (label, site, container, pots, frozen, status);
- **Log specimen**: theatre nurse or surgeon; doctor roles on a procedure;
- **Confirm labelled** for each specimen;
- **Print label**: a small printable page `#/specimen/<id>/label` with the label number, patient name, MRN, date of birth (or `Not recorded`), site and date;
- the frozen-section result, shown prominently;
- the report when it arrives, with **Reviewed** for doctor roles;
- **Resolve** for specimen problems.

**Queue:**
- frozen sections in red, with minutes since sent and the result form (pathologist);
- **Receive** (lab tech), with the time and a problem select;
- **Report** form (pathologist): macro, micro, diagnosis, comment, an urgent tick, and a confirm.

**Chips, handover and seed:**
- Chips and handover lines as in the spec.
- Seed: every spec sample item, built through domain functions and timed. Keep earlier smoke steps' patients intact.
- README: a Histopathology section covering both specimen kinds, the roles and the new H4101 account.

- [ ] **Step 1: Write the smoke steps:**
  - **`frozen section during an operation`:** on the seeded in-progress case, T8101 logs a lymph-node frozen section. As H4101: it is at the top of the queue in red; record `Margins clear`, with surgeon told S7001. Back on the case card: the result shows.
  - **`routine specimen to report and review`:** log an appendix on a case and confirm it labelled; sign out; as L4001, receive it; as H4101, report it urgent; as S7001, the chip `Urgent histology` shows, then press Reviewed and it clears.
  - **Label page:** shows the label number.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit** `Add the histopathology queue, specimen logging and labels, chips, handover and sample data`.
