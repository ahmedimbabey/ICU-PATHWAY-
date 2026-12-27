# Hospital Procedures and Consent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add bedside procedure records to the hospital prototype:
- planned → time-out → done or abandoned;
- consent captured with on-screen signatures (patient or consenter, witness, interpreter, doctor), plus emergency two-doctor consent;
- a domain-enforced consent gate;
- device events started from completed procedures;
- a Procedures chart tab, board chips, handover lines and sample data.

**Architecture:**
- **Data and state:** `src/data/procedures.js` holds the catalogue and lists. New state arrays `consents` and `procedures` (version 4).
- **Domain:** `src/domain/consent.js` (sign, withdraw, validity) and `src/domain/procedures.js` (plan, link, time-out, done, abandon, the gate). Validity is worked out on read; every write goes through `db.commit` with `assertCan`.
- **UI:** `src/ui/signature.js` (the canvas pad and SVG display), `src/ui/procedures.js` (the tab, forms and the print page).

**Tech Stack:** plain ES modules, no build, no dependencies; `node --test`; Playwright smoke (`hospital/tests/e2e/smoke.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-28-hospital-procedures-consent-design.md` (binding).

## Global Constraints

- **Scope:** only `hospital/` and `docs/` change. The root pathways app is never modified.
- **Tests:** `cd hospital && npm test`. Smoke: `node hospital/tests/e2e/smoke.mjs` from the repo root.
- **Writes:** every write goes through `db.commit` with `assertCan` and `guardActive`. Validation runs before the commit.
- **Storage:** add `consents` and `procedures` to `emptyState()` and bump `version` to 4.
- **Catalogue:** the 12 procedures exactly as in the spec table (consent requirement, `createsEvent`, sides). Each entry also has placeholder `risks`, `benefits` and `alternatives` (arrays of short strings). Device sites come from `DEVICES` in `src/data/bundles.js`.
- **Lists (verbatim):**

  | List | Values |
  |---|---|
  | Consent types | `Patient`, `Parent / guardian`, `Substitute decision-maker`, `Emergency — consent not possible` |
  | Emergency reasons | `Life-threatening emergency`, `Patient lacks capacity and no decision-maker available`, `Other` |
  | Withdraw reasons | `Patient withdrew`, `Procedure no longer indicated`, `Entered in error` |
  | Urgency | `Elective`, `Urgent`, `Emergency` |
  | Abandon reasons | `Patient declined`, `Unable to complete`, `No longer indicated`, `Patient deteriorated`, `Entered in error` |
  | Complications | `None`, `Bleeding`, `Pneumothorax`, `Arterial puncture`, `Infection`, `Failed attempt`, `Malposition`, `Vasovagal`, `Other` |
  | Sides | `Left`, `Right`, `Bilateral` |

  Time-out checklist, the 7 items verbatim:
  1. `Correct patient (2 identifiers)`
  2. `Procedure and side confirmed`
  3. `Consent confirmed`
  4. `Allergies checked`
  5. `Anticoagulation / bleeding risk reviewed`
  6. `Equipment and imaging ready`
  7. `Team introduced`

  `CONSENT_VALID_DAYS = 30`.
- **Signature format:** `{ w, h, paths: [string] }`, where each path matches `/^M[0-9 .LM-]+$/` (moveto and lineto only, numbers with at most one decimal). `JSON.stringify(sig).length ≤ 8192`. A signature needs at least one path containing an `L`. The domain validates every signature.
- **Consent validity:** a consent is valid while all of these hold:
  - not withdrawn;
  - not used;
  - `now < signedAt + 30 days`;
  - the patient is not discharged;
  - `signedAt` is at or after the patient's `admittedAt`.

  An emergency consent does not expire before its procedure is done.
- **The gate:** for a procedure whose catalogue consent is `written` or `verbal`, entering `timeout` needs a linked consent that is valid now, for the same procedure id and side.
  - Emergency consent is recordable only for a procedure with urgency `Emergency`, and only through that procedure.
  - `done` re-checks validity, with emergency consent exempt from expiry.
  - Non-emergency: `startAt ≥ timeoutAt`. Emergency: `startAt` may be earlier than both time-out and consent, but both must exist before `done`.
  - Start is at most 24 h back. End is ≥ start and ≤ now.
  - Device in place: yes or no. Only yes plus `createsEvent` starts the event (`startEvent` with that site, `insertedAt` = end time, in the same commit). If that event is already active, the procedure still completes and `deviceNote: 'already recorded'` is stored.
- **Permissions** (in `src/roles.js`):

  | Permission | Roles |
  |---|---|
  | `consent` | doctor |
  | `procedure` | doctor |
  | `timeout` | nurse, doctor |
- **Staff:** add a second doctor `D1002` (password `demo1234`, role doctor) to the staff seed.
- **Audit:** fixed strings and list values only, never names, signatures or free text:
  - `Consent signed: Central venous catheter (Patient)`
  - `Consent withdrawn: Patient withdrew`
  - `Procedure planned: Chest drain`
  - `Procedure time-out complete: Chest drain`
  - `Procedure done: Chest drain (Pneumothorax)` (complications comma-joined; `None` when none)
  - `Procedure abandoned: Patient declined`
- **Bundles tab:** the existing start-event action is relabelled `Record device already in place`. Its behaviour is unchanged.
- **Commit trailer:** every commit message ends with exactly these two lines and no other Co-Authored-By line:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01CfArBQsdCopEqFFCaspNgU`

## Review Focus

1. **No path around the gate:**
   - Time-out without consent.
   - A consent for a different procedure, side or admission.
   - A consent withdrawn, expired or already used.
   - An emergency consent on a non-emergency procedure.
   - A consent withdrawn between time-out and done.

   Tested in Task 2.
2. **Malicious or oversized signature data**: script in path strings, wrong commands, more than 8 KB, empty strokes. All refused in the domain, never rendered with `innerHTML`. Tested in Tasks 1 and 3.
3. **A failed insertion**: `Failed attempt` and device not in place start no event. An event that is already active still lets the procedure complete. Tested in Task 2.
4. **Discharge and readmission**: discharge invalidates every consent. Planned procedures become read-only (discharge leaves them as they are; they show as `not done — discharged`). Tested in Tasks 1 and 2.
5. **Signing on touch devices**: drawing must not scroll the page, Clear works, and a pad redrawn with nothing typed loses nothing. Tested in Task 3 (smoke with mouse events, plus `touch-action: none` asserted).

---

### Task 1: Procedure data, consent domain, permissions, second doctor

**Files:**
- Create: `hospital/src/data/procedures.js`, `hospital/src/domain/consent.js`, `hospital/tests/consent.test.js`
- Modify:
  - `hospital/src/db.js` (arrays; version 4);
  - `hospital/src/roles.js`;
  - the staff seed (`hospital/src/domain/staff.js` or wherever the demo staff live): D1002.
- Test: `hospital/tests/roles.test.js`, `hospital/tests/db.test.js`, the staff tests

**Interfaces:**
- **Produces, `data/procedures.js`:** `PROCEDURES` (keyed by id), `procedureInfo(id)`, `CONSENT_TYPES`, `EMERGENCY_REASONS`, `WITHDRAW_REASONS`, `URGENCY`, `ABANDON_REASONS`, `COMPLICATIONS`, `SIDES`, `TIMEOUT_CHECKLIST` (`[{ id, label }]`), `CONSENT_VALID_DAYS`.
- **Produces, `domain/consent.js`:**
  - `cleanSignature(sig)`: returns a validated copy, or throws `Invalid signature`.
  - `signConsent(db, actor, patientId, input)`: returns the consent. It refuses the emergency type; that path is Task 2's `recordEmergencyConsent`. `input`:
    ```
    { procedureId, side|null, risks, benefits, alternatives, type, capacity: boolean,
      decisionMaker: { name, relationship }|null, interpreter: { name, language, signature }|null,
      unableToSign: boolean, consenter: { name, signature }|null, witness: { name, staffId|null, signature }|null,
      doctorSignature }
    ```
  - `withdrawConsent(db, actor, consentId, reason)`.
  - `consentValid(db, consent, now)`: returns a boolean.
  - `consentState(db, consent, now)`: returns `'valid'|'withdrawn'|'expired'|'used'|'discharged'`.
  - `consentsFor(db, patientId)`.
  - The internal `useConsent(st, consentId, procedureId, at)` is exported for Task 2.
- **Consent record:**
  ```
  { id, patientId, procedureId, side, type, capacity, risks, benefits, alternatives, decisionMaker, interpreter,
    unableToSign, consenter, witness, doctor: { id, name, signature }, secondDoctor: null|{ id, name, signature },
    emergencyReason: null|string, emergencyOther: null|string, signedAt, withdrawn: null|{ at, by, reason },
    usedBy: null|procedureId, usedAt: null }
  ```
- **Required signatures:**

  | Situation | Consenter | Witness | Interpreter |
  |---|---|---|---|
  | Written consent | required, unless `unableToSign` | required | required when used |
  | Verbal consent | none | optional | required when used |
  | `unableToSign` | none | required | required when used |

  Other rules:
  - The type `Patient` requires `capacity` to be true.
  - `Substitute decision-maker` requires `decisionMaker.name` and `decisionMaker.relationship`.
  - When the procedure has sides, `side` must be one of `SIDES`. Otherwise it must be null.

- [ ] **Step 1: Write failing tests** (`consent.test.js`):
  - `cleanSignature`:
    - refuses a `<script>` path, an `A`/`C` command, more than 8192 chars, an empty paths list, and a path with no `L`;
    - accepts `{w:300,h:120,paths:['M10 10 L20 20']}`.
  - `signConsent written: requires consenter+witness+doctor signatures`:
    - `unableToSign` swaps in the witness;
    - verbal needs only the doctor;
    - interpreter is required when used;
    - type `Patient` without capacity is refused;
    - a decision-maker needs a name and relationship;
    - side is validated;
    - the audit is exact.
  - `emergency type refused in signConsent`.
  - Validity:
    - valid at +29 d 23 h, expired at +30 d;
    - withdrawn;
    - used;
    - the patient discharged;
    - a consent from before the current `admittedAt` is invalid;
    - the withdraw audit is exact;
    - a nurse is refused.

  In `roles.test.js`: the three permissions.

  In `db.test.js`: version 3 reseeds.

  Staff: D1002 signs in with `demo1234` as a doctor.
- [ ] **Step 2: Run** `cd hospital && npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `Add procedure catalogue, signed consent records and a second demo doctor`.

### Task 2: Procedure records and the consent gate

**Files:**
- Create: `hospital/src/domain/procedures.js`, `hospital/tests/procedures.test.js`

**Interfaces:**
- **Consumes:** `consentValid`, `consentState`, `useConsent`, `cleanSignature`, `PROCEDURES`, `startEvent` (`domain/bundles.js`; if it opens its own commit, factor out an in-commit helper and call that from both paths), `DEVICES`.
- **Procedure record:**
  ```
  { id, patientId, procedureId, side, site, indication, urgency, status, plannedAt, plannedBy, consentId|null,
    timeout: null|{ at, by, ticks: { <itemId>: { at, by } } }, done: null|{ operatorId, assistant, startAt, endAt,
    attempts, complications: [..], complicationOther, specimens: boolean, specimenText, technique, deviceInPlace,
    deviceNote, eventId, recordedBy, recordedAt }, abandoned: null|{ at, by, reason } }
  ```
- **Produces:**
  - `planProcedure(db, actor, patientId, { procedureId, side, site, indication, urgency })`.
  - `linkConsent(db, actor, procId, consentId)`: the consent must be valid and match the patient, procedure and side.
  - `recordEmergencyConsent(db, actor, procId, { reason, other, doctorSignature, secondDoctorId, secondDoctorSignature })`: urgency must be `Emergency`; `secondDoctorId` must be another doctor-role staff member. Creates the consent with type `Emergency — consent not possible` and links it.
  - `tickTimeout(db, actor, procId, itemId, bool)`: permission `timeout`. Refused unless the gate passes (see Global Constraints). Completing all 7 items sets status `timeout` and writes the time-out audit.
  - `recordDone(db, actor, procId, input)`.
  - `abandonProcedure(db, actor, procId, reason)`.
  - `procedureStatus(db, proc, now)`: returns `{ status, needsConsent, consentState|null, gateOpen, label }`. `label` is one of `Consent pending`, `Ready for time-out`, `Time-out done`, `Done`, `Abandoned`, `Not done — discharged`.
  - `proceduresFor(db, patientId)`.

- [ ] **Step 1: Write failing tests** (`procedures.test.js`):
  - Gate refusals:
    - no consent;
    - consent for another procedure, side or patient;
    - withdrawn, expired or used consent;
    - a consent from before the admission.
  - `consent 'none' procedure goes straight to time-out`.
  - `emergency consent only for Emergency urgency; second doctor must be another doctor; elective refused`.
  - `done re-checks consent: withdrawn after time-out → done refused`.
  - `non-emergency start before time-out refused; emergency start may predate both`.
  - Time limits: start more than 24 h back refused; end before start refused; future refused.
  - Device:
    - CVC done with the device in place starts a `central_line` event with that site, `insertedAt` = end time, the consent marked used, one commit, and the exact audit;
    - `Failed attempt` with the device not in place starts no event;
    - an already-active event completes with `deviceNote 'already recorded'`.
  - `abandon audit exact; nurse cannot plan/done but can tick time-out`.
  - `discharge: planned shows 'Not done — discharged', writes refused`.
- [ ] **Step 2: Run** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `Add procedure records with time-out and a domain-enforced consent gate`.

### Task 3: Signature pad, consent form and printable consent

**Files:**
- Create:
  - `hospital/src/ui/signature.js`;
  - `hospital/src/ui/consent.js` (the consent form, the emergency consent form, the consent view and the print page at route `#/consent/<id>/print`);
  - `hospital/tests/signature.test.js` (pure helpers).
- Modify:
  - `hospital/src/ui/app.js` and/or `routes.js` (print route);
  - `hospital/styles.css` (pad and print styles, with `@media print` hiding the app chrome);
  - `hospital/tests/e2e/smoke.mjs`.

**Interfaces:**
- **Produces, `ui/signature.js`:**
  - `signaturePad({ label }) → { el, value(): sig|null, clear() }`. A canvas with pointer events and `touch-action:none`, with Clear and Done buttons.
  - `thinPoints(points, minDist)` and `toPaths(strokes, { w, h })`. These produce the format in Global Constraints, with numbers rounded to 1 decimal. Both are pure and tested.
  - `signatureSvg(sig) → SVGElement`, built with `createElementNS` and `setAttribute('d', …)`, never `innerHTML`.
- **Produces, `ui/consent.js`:**
  - `consentForm(ctx, patient, { procedureId, side, onSaved })`;
  - `emergencyConsentForm(ctx, proc, { onSaved })`;
  - `consentView(ctx, consent)`;
  - `consentPrintView(ctx, root, consentId)`.
- **Consent form:**
  - Fields in the spec's order.
  - Risks, benefits and alternatives are prefilled textareas (one item per line).
  - The signature pads shown depend on the type, `unableToSign` and the interpreter (the Task 1 table).
  - The doctor pad is labelled with the signed-in doctor's name.
  - Cancel is available.
  - Errors are shown through the existing error mechanism.

- [ ] **Step 1: Write failing tests:**
  - `signature.test.js`:
    - `thinPoints` drops points closer than `minDist`;
    - `toPaths` output passes `cleanSignature`;
    - a long scribble stays under 8192 or is reported as too long.
  - Smoke step `doctor takes written consent with on-screen signatures`:
    - D1001 opens a ward patient and starts a consent for `Chest drain`, side Right, type Patient, capacity yes;
    - draws on the consenter, witness and doctor pads with `page.mouse` (down, move, up);
    - saves;
    - the consent view shows 3 signature SVGs;
    - the print page renders the procedure name and 3 SVGs;
    - the pad's computed `touch-action` is `none`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit** `Add the signature pad, consent forms and printable consent page`.

### Task 4: Procedures tab, header chips, Bundles relabel

**Files:**
- Create: `hospital/src/ui/procedures.js`
- Modify:
  - `hospital/src/ui/chart.js`: a `procedures` entry in `TABS`, and header chips.
  - `hospital/src/ui/chart-bundles.js`: the label `Record device already in place`.
  - `hospital/styles.css`, `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- **Consumes:**
  - all of Tasks 1–3;
  - `procedureStatus`, `consentState`;
  - `inputValue` for every date/time/number input;
  - `runAction` / `showError`.
- **Produces:** `procedureChips(db, patient, now) → elements` (for the header and Task 5).
  - `Procedure planned: <name> · consent pending`, shown when a planned procedure needs consent and has none valid.
  - `Consent valid: <name>`, shown for each valid unused consent.

Details the brief fixes:
- **Tab layout:**
  - Active procedures (planned or time-out) at the top, each a card with its status label and the next action for the user's role:
    - **Take consent** / **Link consent** / **Emergency consent** (doctor);
    - **Time-out** checklist (nurse or doctor; checkboxes, enabled only when the gate is open, with a message otherwise);
    - **Record done** (doctor; a form with the operator select of doctor-role staff, assistant text, start and end datetime, attempts, complication checkboxes with an Other text, specimens yes/no with text, technique textarea, and a Device in place yes/no shown only for `createsEvent` and defaulting no when `Failed attempt` is ticked);
    - **Abandon** (doctor; reason select, with a confirm).
  - Then completed and abandoned procedures, with a summary line each.
  - Then Consents: each with its state, **View**, **Print**, and **Withdraw** (doctor, valid only; reason select plus confirm).
  - A **Plan procedure** button (doctor): catalogue select, side and site selects when relevant (site from `DEVICES` for `createsEvent`), indication text, urgency.
- **Header:** `procedureChips` in the patient header for active patients.
- **Discharged patients:** read-only. No buttons.

- [ ] **Step 1: Write the smoke step** `procedure gate end to end`:
  - D1001 plans a `Central venous catheter`, side Right, site `R IJ`.
  - The time-out checkboxes are disabled, with a `Consent pending` message.
  - Take consent (draw signatures), and link it.
  - Sign in as N2001 and tick all 7 time-out items.
  - Sign in as D1001 and record done with the device in place.
  - The Bundles tab shows `CVC R IJ d0` (or the existing device label for day 0), and the procedure card shows `Done`.
  - Second part: a consent withdrawn before the time-out makes the checkboxes disabled again.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit** `Add the Procedures tab with the consent gate, time-out and done forms`.

### Task 5: Board chips, handover, seed, README

**Files:**
- Modify:
  - `hospital/src/ui/board.js`: the Alerts chips `Consent pending` and `Emergency procedure` on every unit.
  - `hospital/src/domain/handover.js`, `hospital/src/ui/handover.js`: a procedures block.
  - `hospital/src/seed.js`, `hospital/README.md`
  - `hospital/tests/handover.test.js`, `hospital/tests/seed.test.js`, `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- **Consumes:** `proceduresFor`, `procedureStatus`, `consentsFor`, `consentState`, `procedureChips`, `toPaths` (for generated seed signatures; or a small domain-side generator if the seed must not import UI: put a pure `squiggle(seed)` in `src/data/procedures.js` or `src/domain/consent.js`).

Details the brief fixes:
- **Board chips:**
  - `Consent pending`: any planned procedure that needs consent and has none valid.
  - `Emergency procedure`: an Emergency-urgency procedure done in the last 24 h.
  - Both go in the existing Alerts column, on every board. No new columns.
- **Handover procedures block:**
  - procedures done this shift (name, time, complications or `None`);
  - planned procedures with their status label.
  - It is omitted when both lists are empty.
- **Seed** (built through the domain functions with the seed clock):
  - a completed CVC with its event (on an ICU patient without an existing CVC, or replacing that patient's seeded CVC event, so no duplicate);
  - a completed chest drain with `Pneumothorax`;
  - a planned lumbar puncture, consent pending;
  - a planned procedure with valid consent and time-out not done;
  - an abandoned procedure;
  - an emergency intubation with emergency consent, co-signed by D1002;
  - one withdrawn consent;
  - one expired consent (signed more than 30 days ago on a long-stay patient, or remove it if no seeded patient has been in long enough, and say so in the report).

  Seed signatures are generated squiggles. The seed must stay fast; report its timing.
- **README:** a "Procedures and consent" section covering:
  - the flow;
  - the gate;
  - emergency consent;
  - `Record device already in place`;
  - that signatures are drawings, not legally verified e-signatures;
  - the D1002 account.

- [ ] **Step 1: Write failing tests:**
  - `handover shows procedures done this shift and planned`.
  - `seed has procedure data`, asserting each seed item.
  - Smoke step `boards show consent pending and emergency procedure chips`.
- [ ] **Step 2: Run** `npm test` and the smoke test. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the smoke test. Expected: all PASS.
- [ ] **Step 5: Commit** `Show procedures on boards and handover; add procedure and consent sample data`.
