# Hospital prototype — Operating theatre: design

Status: the user approved the proposed design ("ok your suggestion"): a simple theatre list plus a record for each operation. They also asked that consent be handled both before the operating room and inside it. Prototype, sample data only.

## Intent

This is the fifth section, after the ICU, ER, Ward and Procedures & consent. It covers a surgical case from booking to the patient's return from recovery, and the consent it needs at each point:
- **Before the operating room:** surgical, anaesthesia and blood consent, checked on the ward by the pre-op checklist.
- **At sign in:** consent is checked again before anaesthesia starts.
- **During the operation:** if something unexpected comes up, the operation note records whether the extra procedure was covered by the consent, was done as a life-threatening emergency, or was not done until consent can be taken.

Later sectors (supplies, equipment, charges) will build on these case records.

Success: a surgeon books a case and takes consent on a tablet, the anaesthetist takes anaesthesia consent, and a ward nurse completes the pre-op checklist. The theatre team then works through the WHO surgical safety checklist, and no case passes sign in without valid consent (or a documented emergency). The surgeon writes the operation note, and a recovery nurse discharges the patient back to the ward or ICU. The Theatres page shows the day's list for each theatre with each case's status.

## Goals

1. **Operation catalogue**: an editable list. Each entry sets whether it has sides, default consent text, possible additional procedures, whether blood is likely, and an estimated length.
2. **Theatre list**: a Theatres page with a list per theatre and date, cases in order, and the status and readiness of each case. Surgeons can reorder cases on a list.
3. **Case record** with these steps:
   1. booked;
   2. pre-op checked;
   3. sign in;
   4. time out;
   5. sign out;
   6. in recovery;
   7. discharged from recovery.

   A case can be cancelled with a reason from a list.
4. **Consent before the operating room**, reusing the existing consent records, tablet signatures and print page:
   - surgical consent from the surgeon, which also lists the possible additional procedures;
   - anaesthesia consent from the anaesthetist;
   - blood consent, which is the existing transfusion consent, when blood is likely.
5. **The sign-in gate**: sign in is refused unless the pre-op checklist is complete and every required consent is valid. In an emergency, two doctors sign instead.
6. **Consent during the operation**: the operation note records how any unplanned additional procedure was covered.
7. **Operation note** and **recovery** with an Aldrete score.
8. **New roles**: surgeon, anaesthetist and theatre nurse, with sample accounts.
9. **Visible**:
   - the Theatres page;
   - a Surgery tab on the chart;
   - header and board chips;
   - handover lines.

## Non-goals

- **Full scheduling:** session planning, staff rosters, moving cases between days automatically, utilisation reports.
- **Supplies, implants inventory, equipment tracking and charges.** These come later. Implants are free text in the operation note for now.
- **A theatre or recovery bed unit.** The patient keeps their ward, ICU or ER bed while in theatre. The case status shows where they are.
- **Anaesthetic chart.** No intra-operative drug or vitals charting beyond recovery observations.
- **Legally verified e-signatures**, as with Procedures & consent.

## Anti-goals

- **A case reaching sign in without valid consent**, through any path, in the domain or the UI. Valid consent means:
  - surgical consent for the same operation and side;
  - anaesthesia consent unless the anaesthetic is local;
  - blood consent when blood is likely;
  - or a documented two-doctor emergency consent.
- **Consent that looks valid when it is not** (expired, withdrawn, for a different operation or side, already used, or for a discharged patient).
- **An unplanned additional procedure recorded with no statement of how it was consented.**
- **Signatures, names or free text in the audit.**
- **Breaking existing sections:** ER, ICU, Ward, Procedures & consent, NEWS2, bundles, drafts and handover.
- **Changing the root pathways app.** Only `hospital/` and `docs/` change.

## Constraints (inherited)

- **Code and tests:** plain ES modules, no build, no dependencies; `node --test` and the Playwright smoke test.
- **Writes:** every write goes through `db.commit` with a permission check in the domain. Discharged patients are read-only.
- **Storage:** new state arrays go in `emptyState()`. The version is bumped so old saved data reseeds once. The cross-tab revision check applies as it does now.
- **Lists and placeholders** live in one data file the user can edit (`src/data/theatre.js`).

## Approaches considered

- **A: Theatre list plus case records (chosen).** A Theatres page lists cases per theatre and date, in an order the surgeon can change. Each case carries consent, checklists, the operation note and recovery. Fits a prototype and gives the team the day's view.
- **B: Case records only.** Cheaper, but there is no shared view of the day, so it misses why theatres need a board.
- **C: Full scheduling** (sessions, rosters, utilisation). Much bigger; out of scope for a prototype.

## Design

### Roles and accounts

New roles:

| Role id | Label |
|---|---|
| `surgeon` | Surgeon |
| `anaesthetist` | Anaesthetist |
| `theatre_nurse` | Theatre nurse |

Sample accounts, with password `demo1234` like the others:

| Login | Name | Role |
|---|---|---|
| S7001 | Dr. Orrin Vance | surgeon |
| S7002 | Dr. Petra Sollis | surgeon |
| A8001 | Dr. Linus Carrow | anaesthetist |
| T8101 | Nurse Wren Hollow | theatre_nurse |

Surgeons and anaesthetists are doctors. They also get these existing doctor permissions, so they can write notes, place orders, chart vitals, take procedure and transfusion consent, and co-sign emergency consent: `doctorNote`, `order`, `vitals`, `consent`, `procedure`. Every check that today requires "doctor-role staff" also accepts surgeon and anaesthetist. That covers the second doctor on an emergency consent and the procedure operator.

### Theatres and the operation catalogue

- **`THEATRES`**: `[{ id: 'or1', name: 'OR 1' }, { id: 'or2', name: 'OR 2' }]`, which the user can edit.
- **`OPERATIONS`**, placeholders for the user to fill in. Each entry is `{ id, name, sides, bloodLikely, minutes, risks: [..], benefits: [..], alternatives: [..], additional: [..] }`, where `additional` holds the default possible additional procedures. Entries:

| Operation | Sides | Blood likely | Est. minutes | Possible additional (default) |
|---|---|---|---|---|
| Laparoscopic appendicectomy | — | no | 60 | Conversion to open operation |
| Laparoscopic cholecystectomy | — | no | 90 | Conversion to open operation; Intra-operative cholangiogram |
| Inguinal hernia repair | yes | no | 60 | Mesh repair; Bowel resection if strangulated |
| Hip hemiarthroplasty | yes | yes | 120 | Cemented stem; Wire fixation of fracture |
| Laparotomy | — | yes | 150 | Bowel resection; Stoma formation |
| Knee arthroscopy | yes | no | 45 | Meniscal repair or trimming |
| Wound debridement | yes | no | 45 | Further debridement; Vacuum dressing |
| Open reduction and internal fixation | yes | yes | 120 | Bone graft |
| Tracheostomy | — | no | 45 | — |
| Below-knee amputation | yes | yes | 120 | Above-knee amputation |

- **`ANAESTHESIA_TYPES`**: `General`, `Spinal`, `Epidural`, `Regional block`, `Sedation`, `Local`. `Local` needs no anaesthesia consent and no anaesthetist.
- **`CASE_URGENCY`**: `Elective`, `Urgent`, `Emergency`.

### Booking a case

**Who:** a surgeon (permission `bookCase`).

**What they enter:**
- patient: an active admission in any unit;
- operation from the catalogue;
- side (Left, Right or Bilateral) when the operation has sides;
- urgency;
- theatre and date (today up to +60 days);
- anaesthesia type;
- blood likely: defaults from the catalogue and can be changed;
- estimated minutes: default from the catalogue;
- indication (free text);
- operating surgeon (any surgeon) and anaesthetist (any anaesthetist; optional for Local).

**Order on the list:** a new case goes to the end of that theatre and date. An Emergency case goes to the top.

**Changing the list:** a surgeon can move a case up or down within its list, or move it to another theatre or date. Moving it to a different date sends it to the end of that list. Neither is allowed once the case has passed sign in.

**Audit:** `Case booked: <operation>`, `Case moved`, `Case reordered`.

### Consent before the operating room

The existing consent records, signing form, signature rules, 30-day validity, withdrawal and print page are reused. A consent record gains a `kind`:

| Kind | Notes |
|---|---|
| `procedure` | Existing bedside procedure consent. Existing records count as this. |
| `surgical` | `procedureId` is the operation id. It also stores `additional: [..]`, the possible additional procedures discussed, prefilled from the catalogue and editable. Signed by a surgeon. |
| `anaesthesia` | It stores `anaesthesiaType` and editable default risks from the data file, one list per type. Signed by an anaesthetist. There is no side. |

Blood consent is the existing `transfusion` procedure consent. It has kind `procedure` and procedure id `transfusion`, and any doctor-role staff member can sign it.

- **Permissions:** `consent` covers procedure and transfusion consent. `surgicalConsent` (surgeon) and `anaesthesiaConsent` (anaesthetist) cover the new kinds.
- **The signing form** is the same form, with:
  - for surgical consent, an "Additional procedures that may be needed" list;
  - for anaesthesia consent, the anaesthesia type in place of the procedure picker.
- **Linking:** each case links its consents, one per required kind. "Take consent" and "Link consent" behave as they do for procedures.

  Valid for linking means:
  - **Surgical:** same patient, same operation and side, valid, not used.
  - **Anaesthesia:** same patient, same anaesthesia type, valid, not used.
  - **Blood:** same patient, a valid unused transfusion consent.

  Linking a different consent after sign in is refused.
- **Required consents for a case:**
  - surgical, always;
  - anaesthesia, unless the type is Local;
  - blood, when blood likely is ticked.
- **Emergency:** for an Emergency-urgency case, a two-doctor emergency consent can replace the surgical consent and, when anaesthesia is needed, the anaesthesia consent too. The doctors are the signed-in surgeon or anaesthetist plus a second doctor-role staff member, and the reasons come from the existing list. The domain allows emergency consent only on an Emergency case.
  - **Additional procedures on an emergency consent** (the controller's call): the emergency consent form also has the "Additional procedures that may be needed" list, prefilled from the catalogue and editable, and both doctors sign for it.
  - **Blood under emergency consent** (the controller's call): any listed emergency reason replaces the surgical and anaesthesia consent. Only `Life-threatening emergency` also covers blood. With any other reason, a valid transfusion consent is still required when blood is likely.
- **Consents are marked used** when the case reaches sign out. A case cancelled with `Patient declined` or `Entered in error` withdraws its linked unused consents, as abandoning a procedure does.

### Pre-op checklist (on the ward, before the patient goes to theatre)

**Who:** nurse or theatre nurse (permission `preop`).

Each item is answered `Yes` or `N/A`. An item marked † may not be `N/A` when its condition holds.

| Item | Rule |
|---|---|
| Identity band correct | always Yes |
| Allergies checked and recorded | always Yes |
| Fasting confirmed | always Yes. Also records the time of last food and last clear fluid (each ≤ now). |
| Consent forms present | † Yes. Ticking it is refused unless every required consent is linked and valid. |
| Operation site marked | † Yes when the operation has sides |
| Jewellery, make-up and prostheses removed | |
| Pregnancy test done | N/A allowed |
| Group and save / blood available | † Yes when blood likely |
| Pre-op medicines given or withheld as instructed | |

The checklist is complete when every item is answered. Audit: `Pre-op checklist complete: <operation>`.

### WHO surgical safety checklist (in the operating room)

The three phases must be done in order. A phase is complete when all its items are ticked.

**Who ticks:** permission `whoChecklist` (theatre nurse, surgeon, anaesthetist). Each tick records who ticked it and when.

**Sign in** (before induction of anaesthesia):
1. Patient has confirmed identity, site, procedure and consent
2. Site marked or not applicable
3. Anaesthesia machine and medication check complete
4. Pulse oximeter on patient and functioning
5. Known allergy reviewed
6. Difficult airway or aspiration risk assessed
7. Risk of more than 500 ml blood loss assessed

**Time out** (before skin incision):
1. All team members introduced by name and role
2. Patient, site and procedure confirmed
3. Antibiotic prophylaxis given within the last 60 minutes, or not applicable
4. Anticipated critical events reviewed
5. Essential imaging displayed, or not applicable

**Sign out** (before the patient leaves the operating room):
1. Name of procedure recorded
2. Instrument, sponge and needle counts correct
3. Specimens labelled
4. Equipment problems addressed
5. Key concerns for recovery reviewed

**The sign-in gate** (enforced in the domain): ticking any sign-in item is refused unless:
- the case is not cancelled;
- the patient is active;
- the pre-op checklist is complete;
- every required consent is linked and valid at that moment, or the emergency consent is linked for an Emergency case.

The last sign-in tick re-checks all of these. Once sign in is complete, a later withdrawal does not undo it, because the patient is already under anaesthesia. The record still shows the withdrawal.

For an Emergency case, the pre-op checklist can be recorded as `Skipped — emergency`, with reason `Life-threatening emergency`, by the surgeon or anaesthetist.

**Audit:** `Sign in complete: <operation>`, `Time out complete: <operation>`, `Sign out complete: <operation>`.

### Operation note (permission `operationNote`, surgeons)

The note can be written any time after time out. It must exist before the case can be discharged from recovery.

**Fields:**
- **Team:** operating surgeon, assistant (free text), anaesthetist.
- **Times:** into theatre, anaesthesia start, knife to skin, closure, out of theatre. Each is ≤ now and the times are in order. Into theatre may be at most 24 h back.
- **Operation performed:** defaults to the booked operation. The surgeon can choose a different catalogue operation, or record `Abandoned before start`.
- **Clinical record:**
  - findings (free text);
  - procedure details (free text);
  - implants (free text);
  - specimens (yes or no, with text);
  - estimated blood loss in ml (integer ≥ 0).
- **Complications:** chosen from `None`, `Bleeding`, `Organ injury`, `Anaesthetic problem`, `Unplanned return to theatre`, `Other`.
- **Post-op instructions** (free text).
- **Additional procedure during the operation:**

  | Choice | What else is recorded |
  |---|---|
  | `None` | — |
  | `Covered by consent` | One or more items picked from the linked surgical consent's `additional` list. |
  | `Life-threatening — done without consent` | A second doctor-role staff member who agreed, and the procedure done (text). |
  | `Not done — needs consent after waking` | The finding (text). The case gets the chip `Consent needed after surgery` until a surgeon records the follow-up as discussed. |

  The domain refuses `Covered by consent` when the item isn't on the linked consent's list (surgical or emergency), and when that list is empty.
- **A different operation from the one consented** (the controller's call):
  - If "Operation performed" is a different catalogue operation from the booked one, `None` is refused.
  - `Covered by consent` is allowed only when an item on the consented list names it, for example conversion to open.
  - Otherwise the choice must be `Life-threatening — done without consent`, with the second doctor.
  - The side can never differ from the booked side.
- **`Abandoned before start`** (the controller's call): the patient has had anaesthesia, so sign out and recovery still happen.
  - The anaesthesia consent is marked used. The surgical consent stays unused, so it can serve a rebooking.
  - The status label is `Done — abandoned`, and handover lists it as abandoned, not as an operation done.
- **The note is written once** (the controller's call), like signed consent. Corrections go in as addenda that record who added them and when; there are no edits.
  - The "consent after waking" follow-up is an addendum, `Discussed with patient after surgery`, which clears the chip.
  - Audit: `Operation note addendum: <operation>`.

**Audit:** `Operation note recorded: <operation>`, with the additional choice appended in brackets when it isn't None.

### Recovery (permission `recovery`, theatre nurse)

- **Arrival:** arrival in recovery is allowed once sign out is complete. It records the time.
- **Aldrete score:** activity, respiration, circulation, consciousness and oxygen saturation, each scored 0–2 with the standard wording held in the data file. It can be scored several times; the latest score counts.
- **Discharge from recovery** needs:
  - an operation note;
  - a latest Aldrete score of at least 9, or an anaesthetist override with a reason from a list (`Transfer to ICU`, `Other`).

  The destination is `Back to <current unit>` or `ICU — transfer needed`. This doesn't transfer the patient; for ICU, the chip `ICU transfer needed` shows until a doctor transfers them. The case status becomes `Done`.
- **Audit:** `Arrived in recovery`, `Aldrete <score>`, `Discharged from recovery`.

### Cancelling

**Who:** a surgeon (permission `bookCase`), any time before sign in.

**Reasons:** `Patient unfit`, `No consent`, `Patient declined`, `Theatre time ran out`, `Equipment unavailable`, `Entered in error`.

**Discharge:** if the patient is discharged, their open cases show `Not done — discharged` and become read-only.

### Statuses and labels

One `caseStatus(db, c, now)` returns the label every view uses, in this order of precedence:
- `Cancelled`
- `Not done — discharged`
- `Done — abandoned`
- `Done`
- `In recovery`
- `Sign out done`
- `Operation in progress` (after time out)
- `Signed in`
- `Ready for theatre` (pre-op complete and consents valid)
- `Consent pending`
- `Pre-op pending`

It also returns readiness flags for each required consent: `ok`, `missing`, or `invalid`.

### Where it shows

**Theatres page** (main navigation, every signed-in role can view):
- A date picker (default today, with Previous and Next day buttons), then one column per theatre.
- Each case row shows:
  - its position and estimated start time (08:00 plus the sum of the earlier cases' minutes);
  - the patient, with a link to the chart;
  - the operation and side;
  - the urgency, shown red for Emergency;
  - the surgeon;
  - the status label;
  - readiness chips (`Surgical ✓/✗`, `Anaesthesia ✓/✗/—`, `Blood ✓/✗/—`, `Pre-op ✓/✗`).
- Surgeons see ▲ ▼ to reorder.
- At the top, a summary: `<n> cases · <n> consent pending · <n> in theatre · <n> cancelled`.

**Surgery tab on the chart:**
- One card per case, newest first, with the next action for the user's role:
  - Take or link consent;
  - Emergency consent;
  - Pre-op checklist;
  - the WHO checklist phases;
  - Operation note;
  - Recovery;
  - Cancel.
- A **Book operation** button for surgeons.

**Header chips:**
- `Theatre today: <operation> · <status label lowercased>`, or `Theatre <dd Mon>: …` for a future date;
- `In theatre`;
- `Consent needed after surgery`;
- `ICU transfer needed`.

**Unit boards** (ER, ICU, Ward), in the Alerts column: `Theatre today`, `In theatre`, `Consent needed after surgery`, `ICU transfer needed`. The existing `Consent pending` chip also counts cases that are missing a consent and are booked within the next 24 h.

**Handover** (unit cards):
- operations today and tomorrow, with status;
- operations done this shift, with complications and any additional-procedure choice.

### Sample data

- **Today in OR 1 and OR 2**, about 6 cases across the stages:
  - one Done with its operation note and recovery discharge;
  - one In recovery;
  - one Operation in progress;
  - one Ready for theatre;
  - one Consent pending (no anaesthesia consent yet);
  - one Cancelled (`Theatre time ran out`).
- **One emergency laparotomy from the ER**, with a two-doctor emergency consent. Its operation note records `Covered by consent: Bowel resection`.
- **One completed case** recording `Not done — needs consent after waking`.
- **Tomorrow:** two booked cases.

Patients are taken from the existing ward, ICU and ER sample patients where that fits, or added. Signatures use `squiggle`. The seed must stay fast.

### Permissions (new)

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

Existing permissions widened to include surgeon and anaesthetist: `doctorNote`, `order`, `vitals`, `consent`, `procedure`. The "doctor-role" checks also accept them.

## Left to the builder

- **File split.** Suggested: `data/theatre.js`, `domain/theatre.js` (cases, checklists, gate, note, recovery), consent-kind changes in `domain/consent.js`, `ui/theatre.js` (Theatres page), `ui/surgery.js` (chart tab and forms), plus edits to roles, chart, boards, handover, routes, seed and README.
- **Form layouts and wording**, other than the fixed strings above.
- **Test breakdown.** Smoke must cover:
  - book → surgical and anaesthesia consent on the tablet → pre-op → sign in refused before consent, allowed after → time out → sign out → operation note → recovery → discharge;
  - the Theatres page order and summary;
  - the additional-procedure rule.

## Addition: histopathology (user request)

The user asked for histopathology samples. They chose a **separate pathologist role**, and asked whether samples are taken during the operation. They are, in two ways, and both are covered here. The same flow also serves bedside procedures that send tissue, such as a bone marrow biopsy.

### Two kinds of specimen

1. **Routine specimen** (most specimens): tissue taken during the operation and sent for the full report.
   - The **theatre nurse logs it when it is taken**, between time out and sign out.
   - The log records the time, the site from a list, a description, the container (`Formalin`, `Fresh`, `Other`) and the number of pots.
   - Each specimen gets a label number: `H-<yy>-<4-digit seq>-<letter>`, where the letter is A, B, C… within one request.
   - The label can be printed from the case card.
2. **Frozen section** (urgent, while the patient is still asleep): a specimen marked `Frozen section — patient in theatre`. Its result can change what the surgeon does next, for example clearing margins or deciding whether to remove lymph nodes.
   - **Sending:** it goes to the top of the queue in red, with a timer from sent.
   - **Rapid result:** the pathologist records one of `Benign`, `Malignant`, `Margins clear`, `Margins involved`, `Inadequate sample`, `Deferred to final report`, plus optional text.
   - **Telling the surgeon:** the pathologist records the result time and the surgeon told, chosen from the case's surgeons.
   - **On the case card:** the result shows in the operating room straight away.
   - **Afterwards:** the same tissue continues to the full report.
   - **Target:** a placeholder of 20 minutes from sent to result. The queue and case card show `Frozen section overdue` after that.

### Request and steps

- **One request per case,** or one per procedure record.
  - **Created:** when the first specimen is logged.
  - **Clinical details:** prefilled from the indication and the operation, editable until sent.
  - **Sent:** at sign out, all routine specimens are sent. A frozen section is sent as soon as it is logged.
- **WHO sign-out item "Specimens labelled":** it can be ticked only when every logged specimen has been confirmed as labelled (a tick per specimen) or when no specimens were logged.
- **Operation note:** the `specimens` field fills itself from the log and lists the label numbers.
- **Each specimen's steps:**

  | Step | Who |
  |---|---|
  | `Sent` | theatre staff |
  | `Received in lab` | lab technician, permission `receiveSpecimen` |
  | `Reported` | pathologist, permission `reportHistology` |

  - **On receipt:** the lab technician records the time received and any problem: `None`, `Unlabelled`, `Leaking`, `Wrong container`, `No request form`.
  - **If there is a problem:** a specimen received with a problem other than `None` shows `Specimen problem` to the team until a surgeon records `Resolved`.
- **Report** (one per request, written once with dated addenda, like the operation note):
  - macroscopic description, microscopic description, diagnosis and comment;
  - an **Urgent / unexpected finding** tick.
- **Review:** the surgeon (any surgeon, or the requesting doctor for a procedure) marks the report `Reviewed`. Until then the chips show.

### Who

**New role:** `pathologist` (label `Pathologist`). It is a doctor-type role for reading the chart, but it is not added to `DOCTOR_ROLES`: pathologists don't write clinical notes, orders or consent.

**Sample account:** `pat-1` H4101, Dr. Mira Osk, password `demo1234`.

**Permissions:**

| Permission | Roles |
|---|---|
| `logSpecimen` | theatre_nurse, surgeon (for bedside procedures: doctor roles) |
| `receiveSpecimen` | lab |
| `reportHistology` | pathologist |
| `reviewHistology` | doctor roles |

### Where it shows

- **Histopathology queue** (`#/queue/histopathology`), for the lab and pathologist roles:
  - frozen sections waiting, at the top, in red, with minutes since sent;
  - then specimens to receive;
  - then requests to report, oldest first.

  The pathologist's start page is this queue.
- **Chart:**
  - the Surgery tab card has a Specimens block (the log, labels, frozen-section result, status);
  - the procedure card does the same;
  - reports appear in the chart's results area with the other results.
- **Chips** in the header and on unit boards:
  - `Histology pending`;
  - `Frozen section pending` (red);
  - `Histology reported — review`;
  - `Urgent histology` (red, until reviewed);
  - `Specimen problem`.
- **Theatres page:** a `Frozen section pending` chip on the case row.
- **Handover:** histology pending, reported awaiting review, and urgent findings.
- **Audit**, fixed strings only:
  - `Specimen logged: <site>`, `Frozen section sent: <site>`, `Frozen section result: <category>`;
  - `Specimens sent`, `Specimen received`, `Specimen problem: <problem>`, `Specimen problem resolved`;
  - `Histology reported`, `Histology reported (urgent)`, `Histology addendum`, `Histology reviewed`.

### Sample data

- an appendix from today's completed appendicectomy, reported and reviewed;
- a gallbladder from yesterday, received but not yet reported;
- a skin lesion just sent from a debridement;
- a lymph-node frozen section from the operation in progress, waiting for its rapid result;
- an urgent unexpected finding, reported and waiting for review;
- one specimen received `Leaking`.

### Lists (placeholders in `src/data/histology.js`)

- `SPECIMEN_SITES`: `Appendix`, `Gallbladder`, `Bowel`, `Hernia sac`, `Skin lesion`, `Soft tissue`, `Lymph node`, `Bone`, `Bone marrow`, `Amputated limb`, `Other`.
- `CONTAINERS`: `Formalin`, `Fresh`, `Other`.
- `FROZEN_RESULTS`: `Benign`, `Malignant`, `Margins clear`, `Margins involved`, `Inadequate sample`, `Deferred to final report`.
- `RECEIPT_PROBLEMS`: `None`, `Unlabelled`, `Leaking`, `Wrong container`, `No request form`.
- `FROZEN_TARGET_MIN`: 20.
