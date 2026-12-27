# Hospital prototype — Procedures and consent: design

Status: the user chose on-screen signatures (option B). The rest of the proposed design was presented alongside that choice. Prototype, sample data only.

## Intent

This is the fourth piece after the ICU, the ER and the Ward. It covers bedside procedures, and the consent they need, recorded properly on the patient's chart.

Today lines and tubes are recorded as "events" with only a site and an insertion time. Nothing records:
- the procedure itself: who did it, why, how it went, and complications;
- whether the patient agreed to it.

The operating theatre and charging come later and will build on these procedure and consent records.

Success: a doctor can plan a procedure and take consent on a tablet, with the patient, witness and doctor each signing on the screen. The doctor runs the safety time-out, then records the procedure. Nobody can start a procedure that needs consent until valid consent is recorded, or an emergency exception is documented.

## Goals

1. **Procedure catalogue**: an editable list. Each entry sets its consent requirement (`written`, `verbal` or `none`) and, optionally, the line or tube event it creates.
2. **Consent records with on-screen signatures**:
   - **Who signs:** the patient (or another consenter), a witness, an interpreter when one is used, and the consenting doctor.
   - **What is recorded:** the procedure, risks, benefits, alternatives and the consent type.
   - **After signing:** consent expires after a set time and can be withdrawn.
3. **Procedure record** with three steps:
   - planned;
   - **time-out**, with a checklist;
   - **done**: operator, assistant, start and end times, site and side, complications from a list, specimens sent, and notes.
4. **The consent gate**: a procedure that needs consent can't be started without valid consent. In an emergency, two doctors sign and a reason comes from a list.
5. **Link to lines:** finishing a procedure that creates a line or tube starts the matching event, so the day counts and bundles begin.
6. **Visible:**
   - the patient header shows planned procedures and pending consent;
   - the boards show a consent-pending chip;
   - handover lists procedures done this shift and those planned.

## Non-goals

- **Theatre procedures and theatre lists.** That is the next sector, which reuses consent.
- **Charges** for procedures, supplies and equipment, which come later.
- **Legally verified e-signatures.** These are drawings saved in the browser: no identity verification, timestamping authority or tamper-proofing. The README says so plainly.
- **Translated consent forms, and patient education leaflets.**

## Anti-goals

- **Signatures or free text in the audit.** The audit holds the procedure name, the status and fixed list values only.
- **A procedure that needs consent being started without consent** through any path, the UI or the domain.
- **Consent that looks valid when it is not:**
  - expired, withdrawn, or for a different procedure;
  - for this patient's earlier admission, or for a discharged patient.
- **Saved data growing without bound.** Signatures must be small: stroke paths, not large images.
- **Changing the root pathways app.** Only `hospital/` and `docs/` change.
- **Breaking existing features:**
  - the ER, ICU and Ward sections;
  - NEWS2;
  - bundles;
  - drafts;
  - handover.

## Constraints (inherited)

- Plain ES modules, with no build step and no dependencies. Tests use `node --test` and the Playwright smoke test.
- Every write goes through `db.commit` with a permission check in the domain. Discharged patients are read-only.
- New state arrays go in `emptyState()`, and the storage version is bumped so old saved data reseeds once.

## Approaches considered (consent capture)

- **A: Record that paper consent was signed**, with an optional scan. It is quick, but the user wants a paperless flow.
- **B: Sign on the screen** (chosen by the user). The patient, witness, interpreter and doctor sign with a finger or stylus on a tablet. Each signature is saved as simplified stroke paths (SVG path data, about 1–4 KB each), not as an image, so the browser's storage stays small. It is shown as an SVG drawing on the consent record and on a printable consent page.

## Design

All lists live in one data file, `src/data/procedures.js`, so the user can edit them.

### Procedure catalogue

Each catalogue entry is `{ id, name, consent: 'written'|'verbal'|'none', createsEvent?: <event type>, sides?: true, risks: [..], benefits: [..], alternatives: [..] }`.

The risks, benefits and alternatives are default text that the doctor can edit for each consent. Placeholder entries for the user to fill in are below.

| Procedure | Consent | Creates event | Side |
|---|---|---|---|
| Central venous catheter | written | central_line | yes |
| Arterial line | written | arterial_line | yes |
| Urinary catheter | verbal | urinary_catheter | — |
| Nasogastric / orogastric tube | verbal | feeding_tube | — |
| Endotracheal intubation | written | intubated | — |
| Lumbar puncture | written | — | — |
| Chest drain | written | — | yes |
| Paracentesis | written | — | — |
| Thoracentesis | written | — | yes |
| Bone marrow biopsy | written | — | yes |
| Blood transfusion | written | — | — |
| Peripheral IV cannula | none | — | — |

The **Sites** list for a procedure that creates an event comes from the existing device sites in `DEVICES`.

### Consent

**Who records it:** permission `consent`, doctors only.

**The consent form, in order:**
1. **Procedure** from the catalogue. Its risks, benefits and alternatives are pre-filled and can be edited. The side (left, right or bilateral) is chosen when the procedure has sides.
2. **Consent type:**
   - `Patient`;
   - `Parent / guardian`;
   - `Substitute decision-maker` (name and relationship are required);
   - `Emergency — consent not possible`.
3. **Capacity:** "Patient has capacity to consent", yes or no. If the answer is no, the type must not be `Patient`.
4. **Interpreter used** (yes or no). If yes, the interpreter's name and language are required.
5. **Signatures,** each on a signature pad with Clear and Done buttons, plus a printed name:
   - The consenter, unless the type is Emergency.
   - The witness, required for written consent. The witness can be any person: a printed name, an optional link to a staff member, and their signature.
   - The interpreter, when one was used.
   - The consenting doctor: the signed-in doctor. Their name is filled in and they draw their signature.
   - For emergency consent: the signed-in doctor, plus a **second doctor** chosen from the staff list who also signs. A reason is chosen from a list: `Life-threatening emergency`, `Patient lacks capacity and no decision-maker available`, `Other` (text).
6. **Verbal consent** (when the catalogue says `verbal`): no consenter signature is needed. The doctor signs, and a witness is optional.
7. **Patient unable to sign** (a tick box, for physical inability with capacity): the witness signature becomes required, and the record shows "Unable to sign: verbal consent witnessed".

**Saving and validity:**
- Saving needs every required signature to have at least one stroke.
- A signed consent is **valid** for 30 days (a placeholder in the data file) for that patient's current admission.
- A consent stops being valid when:
  - it is withdrawn;
  - the 30 days run out;
  - the patient is discharged;
  - it is used by a completed procedure. A consent covers one procedure; a second identical procedure needs new consent.
- **Withdrawing:** a doctor records it with a reason from a list: `Patient withdrew`, `Procedure no longer indicated`, `Entered in error`. Signed text is never edited. To change the details, withdraw the consent and take a new one.

**Audit:** `Consent signed: Central venous catheter (Patient)`, `Consent withdrawn: Patient withdrew`. No names, signatures or free text.

**Printable view:**
- Each consent has a **Print** link to a clean page.
- The page shows the patient details, procedure, risks, benefits and alternatives, the consent type, the names, the signature drawings and the times.
- The browser's print function prints it.

### Procedure record

**Permission `procedure`:** doctors only. Nurses can view every procedure, and they can record the time-out checklist ticks (permission `timeout`: nurse and doctor).

**Statuses:**

| Status | What happens |
|---|---|
| `planned` | A doctor plans it from the catalogue: indication, urgency (`Elective`, `Urgent`, `Emergency`), and side and site when relevant. |
| `consented` | Shown when valid consent is linked, or when the catalogue says consent is `none`. |
| `timeout` | The checklist is complete. |
| `done` | The doctor records the outcome. |
| `abandoned` | A doctor records a reason (`Patient declined`, `Unable to complete`, `No longer indicated`, `Patient deteriorated`, `Entered in error`). |

**Linking consent:**
- When a valid consent for the same procedure and side exists, the doctor picks it.
- A new consent can be taken from the procedure itself.
- An emergency consent can be recorded at this point, or later if the urgency is `Emergency` (see below).

**Time-out checklist** (in the data file):
- Correct patient (2 identifiers)
- Procedure and side confirmed
- Consent confirmed
- Allergies checked
- Anticoagulation / bleeding risk reviewed
- Equipment and imaging ready
- Team introduced

Every item must be ticked to complete the time-out. The time-out records who ticked it and when.

**The consent gate:**
- A procedure whose catalogue consent is `written` or `verbal` cannot enter `timeout` without a linked valid consent.
- **Exception:** the urgency is `Emergency` and the doctor records an **emergency consent** (the two-doctor signatures) at that moment.
- The domain enforces this, so the UI hiding the button is not the only guard.
- **Emergency consent is only for emergency procedures** (the controller's call): the type `Emergency — consent not possible` can only be recorded from a procedure planned with urgency `Emergency`, and the domain checks this both when saving the consent and at the gate. To change the urgency, abandon the procedure and plan it again.
- **Consent must stay valid until the procedure is done** (the controller's call). Recording `done` checks the linked consent again: if it has been withdrawn or has expired since the time-out, `done` is refused. Emergency consent is the exception and does not expire before `done`.
- **Recording a device directly stays outside the gate** (the controller's call): staff can still record a line or tube from the chart Bundles tab with no consent, for example when a patient arrives with a line already in place. The Bundles tab labels this `Record device already in place`, and the README says so. A procedure the team performs goes through the Procedures tab.

**Recording it done:**
- Operator (the signed-in doctor, or another doctor), optional assistant, and start and end times. The start can be up to 24 h back, the end no earlier than the start and not in the future.
- **Start time** (the controller's call): for a non-emergency procedure, the start must be at or after the time-out was completed. An emergency procedure may have a start time before its time-out and consent, because they are often recorded afterwards. It still needs both before it can be recorded as `done`.
- Site and side, technique notes (free text), number of attempts.
- Complications, chosen from a list: `None`, `Bleeding`, `Pneumothorax`, `Arterial puncture`, `Infection`, `Failed attempt`, `Malposition`, `Vasovagal`, `Other`.
- Specimens sent (yes or no, with a free-text description).
- **Device in place** (yes or no), shown when the catalogue entry creates an event (the controller's call). It defaults to yes, and switches to no when `Failed attempt` is ticked; staff can change it either way. The event starts only if the answer is yes.
- On saving:
  - the consent is marked used;
  - if the catalogue entry has `createsEvent` and the device is in place, the matching event starts in the same commit (`startEvent` with that site, inserted at the procedure's end time), so device days and bundles begin. If that event type is already active, the procedure still completes and a note says the device was already recorded.

**Audit:**
- `Procedure planned: Chest drain`
- `Procedure time-out complete: Chest drain`
- `Procedure done: Chest drain (Pneumothorax)`
- `Procedure abandoned: Patient declined`

### On the chart

**A new `Procedures` tab:**
- planned and active procedures at the top, each with its status and the next action;
- then completed ones;
- the patient's consents, valid and past, each with **View**, **Print** and **Withdraw**.

**Header chips:**
- `Procedure planned: Chest drain · consent pending`;
- `Consent valid: Central venous catheter`.

### Boards and handover

- **Boards:** every unit's board gets an Alerts chip, `Consent pending`, for a planned procedure that needs consent and has none valid yet. Every board also gets an `Emergency procedure` chip for an emergency procedure done in the last 24 h. No new columns.
- **Handover:**
  - procedures done this shift, with any complications;
  - procedures planned, with consent status.

### Signature pad

- It is a `<canvas>` that captures pointer events (mouse, finger or stylus), at least 300 × 120 px, with Clear and Done buttons.
- Strokes are simplified (point thinning) and stored as SVG path data, capped at 8 KB per signature. Over the cap, the user is asked to clear and sign again.
- It is shown as an inline SVG, scaled to fit.
- It must work on a phone and a tablet. The page must not scroll while drawing (`touch-action: none`).

### Sample data

- **6–8 procedures across units, covering:**
  - a completed central line with its event and bundles;
  - a completed chest drain with a complication;
  - a planned lumbar puncture with consent pending;
  - a planned procedure with valid consent and time-out not yet done;
  - an abandoned procedure;
  - one emergency intubation with an emergency consent.
- **Consents:** one withdrawn consent and one expired consent.
- **Sample signatures:** generated squiggles, not anyone's real signature.
- **A second doctor:** the sample staff gain a second doctor account, D1002, so emergency consent can be co-signed (the controller's call). The co-signer picks their name from the staff list and signs on the screen, with no password.
- **Existing data:** the existing seeded central lines and catheters stay as events. Those not linked to procedures are treated as recorded before this feature.

### Permissions

| Permission | Roles |
|---|---|
| `consent` | doctor |
| `procedure` | doctor |
| `timeout` | nurse, doctor |

## Left to the builder

- **File split:** suggested split is `data/procedures.js`, `domain/consent.js`, `domain/procedures.js`, `ui/signature.js`, `ui/procedures.js`, plus edits to the chart, boards, handover, seed and README.
- **Point-thinning method:** the builder chooses it.
- **Print page layout:** the builder chooses it.
- **Tests and smoke steps:** the exact breakdown is the builder's choice, provided the smoke test covers all of these:
  - drawing a signature on the canvas with mouse events, then saving;
  - the gate refusing the time-out without consent;
  - consent, then time-out, then done, starting the line event;
  - withdrawing a consent blocking the time-out of a procedure linked to it.
