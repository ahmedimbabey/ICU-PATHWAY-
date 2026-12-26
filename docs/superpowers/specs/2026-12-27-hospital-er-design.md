# Hospital prototype — ER section: design

Status: approved by the user (CTAS triage plus the proposed ER design). Prototype, sample data only.

## Intent

The second hospital sector, after the ICU. Today the ER behaves like any other unit: a patient is admitted straight to a bed, with no triage, no waiting room, no chief complaint and no timing.

The aim is that ER staff can work the way an emergency department actually runs:
- **Triage:** a nurse triages each arrival with CTAS.
- **One live board:** waiting and bedded patients are tracked together, ordered by urgency.
- **Delays visible:** waiting past the CTAS target, long stays in the ER, and admitted patients still waiting for a bed (boarding) all stand out.
- **Sepsis:** suspected sepsis is caught at triage.

Success: at a glance, the charge nurse or ER doctor can see who is waiting, how urgent they are, who is overdue to be seen, and who has been in the department too long.

## Goals

1. **Triage and registration**:
   - A nurse registers an arrival, with or without a bed, and assigns a CTAS level.
   - The arrival lands in **Waiting** when no bed is given.
2. **CTAS levels and targets.** Times are the time-to-physician targets.

   | Level | Name | Colour | Target |
   |---|---|---|---|
   | 1 | Resuscitation | blue | immediate (0 min) |
   | 2 | Emergent | red | 15 min |
   | 3 | Urgent | yellow | 30 min |
   | 4 | Less urgent | green | 60 min |
   | 5 | Non-urgent | white | 120 min |

3. **Re-triage**:
   - The CTAS level can be changed later.
   - Each change is kept, with who changed it and when.
4. **ER tracking board**:
   - The ER board lists waiting and bedded ER patients together.
   - Sort order: not-yet-seen first, by CTAS level then arrival time; then seen patients by arrival time.
5. **Key times:**
   - Arrival.
   - Triage.
   - **Seen by doctor**: a doctor marks it, and becomes the attending if there is none yet.
   - **Disposition decision**: one of discharge home, admit to Ward, or admit to ICU.
   - **Left the ER**: the patient moved to the Ward or ICU, or was discharged.
6. **Delay flags on the board:**
   - Waiting to be seen, relative to the CTAS target: amber from 75 % of the target, red once past it. CTAS 1 is red until seen.
   - Total time in the ER: amber from 4 h, red from 6 h. These are placeholder thresholds in one data file.
   - **Boarding** (admitted, still in the ER): shows "Awaiting Ward bed" or "Awaiting ICU bed", with the time since the decision.
7. **Sepsis screen.**
   - Triage has a **Suspected infection** tick box.
   - The screen is positive when infection is suspected and either qSOFA ≥ 2 or NEWS2 ≥ 5.
   - qSOFA scores 1 point each for RR ≥ 22, SBP ≤ 100, and GCS < 15.
   - A positive screen shows a red banner on the patient and a chip on the board, with a **Start sepsis pathway** button. That button starts the existing `sepsis` event, and with it the sepsis hour-1 bundle.
   - Nothing starts automatically.
8. **Handover:** ER cards show the CTAS level, time in the ER, whether the patient has been seen, the disposition, boarding status, and any positive sepsis screen.
9. **Sample data:** the ER has waiting and bedded patients across all CTAS levels, including at least:
   - one overdue to be seen;
   - one boarding;
   - one with a positive sepsis screen.

## Non-goals

- Stroke and chest pain bundle content: still placeholders for the user.
- Full CTAS decision support (complaint-specific modifiers). The nurse picks the level.
- Ambulance pre-alerts, waiting-room display screens, and patient-facing anything.
- ER billing or coding.

## Anti-goals

- A triage level, wait time or flag that looks current when it is not. Board times update whenever the page is re-rendered.
- Free text (chief complaint "Other" text, notes) in audit summaries.
- Changing the root pathways app. Only `hospital/` and `docs/` change.
- Breaking the ICU, Ward, NEWS2, bundles, drafts or handover features.

## Constraints (inherited)

- Plain ES modules, no build, no dependencies. Tests use `node --test` plus the Playwright smoke test.
- Every write goes through `db.commit` and is permission-checked in the domain.
- New state arrays are added to `emptyState()`, so old saved data reseeds.
- Discharged patients are read-only.

## Approaches considered

- **A: A separate "ER visits" record alongside patients.** A clean split, but the chart, NEWS2, bundles and handover all key on patients and stays. Everything would need to learn about visits. Rejected.
- **B: Treat triage as a patient registration into the ER, with ER fields on the patient and its stay** (chosen as the controller's call; the user chose the design, not the internals). Waiting is an ER stay with no bed. Everything that already works for patients works for ER arrivals from the first minute: chart, vitals, NEWS2, orders and bundles.

## Design

### Data

- **Patient:** gains an optional `er` object:
  ```
  { arrivedAt, arrivalMode: 'Walk-in'|'Ambulance'|'Referral'|'Other',
    complaint: <fixed list value>, complaintOther: string|null,
    triages: [{ at, by, level }],            // first = triage; last = current level
    suspectedInfection: boolean,
    seenAt|null, seenBy|null,
    decision: { kind: 'home'|'ward'|'icu', at, by } | null,
    leftAt|null }
  ```
  The `er` object stays on the patient after they leave the ER, as a record of the visit.
- **Waiting:** an ER stay has `bed: null` while the patient waits.
  - Assigning a bed is a same-unit transfer, which already works, from `null` to `ERn`.
  - Bed-free checks ignore `null`.
- **Data file:** CTAS levels, targets, colours, the length-of-stay thresholds (4 h and 6 h) and the complaint list live in one file, `src/data/er.js`.
- `er` also gains `outcome: 'lwbs' | null` and `unidentified: boolean`.
- **Complaint list** (editable): Chest pain, Shortness of breath, Abdominal pain, Fever, Headache, Weakness / stroke symptoms, Trauma / injury, Altered consciousness, Syncope, Back pain, Vomiting / diarrhoea, Allergic reaction, Bleeding, Psychiatric / behavioural, Other.

### Registering an arrival (triage)

- **Who:** a new **Triage** button on the ER board, for nurses and doctors (permission `triage`). Admins keep using Admit.
- **The form:**
  - Required: name, sex, date of birth, arrival mode, chief complaint (Other requires text), and CTAS level.
  - **Arrival time** (the controller's call): editable and prefilled with now. It may not be in the future or more than 12 hours back. Every ER clock counts from arrival, not from triage: time to be seen, the delay flags and time in the ER.
  - **Unidentified patient** (the controller's call): a tick box for arrivals who can't give their details, such as an unconscious CTAS 1 patient.
    - Name becomes `Unknown patient <n>`, and sex may be `Unknown`.
    - Date of birth becomes optional, and age shows as `?` wherever it is displayed.
    - The ER panel gets an **Update identity** action (doctor, admin; audit `Identity updated`, with no names in the summary) to set the real name, sex and date of birth later.
  - Optional: allergies, and a bed (empty means Waiting).
  - Optional first vitals (the usual vitals fields), saved as a vitals set at the triage time.
  - A **Suspected infection** tick box.
- **On save, in one commit:**
  - Creates the patient with `diagnosis` set to the chief complaint as a working diagnosis and `attending` null. Both can be edited later.
  - Records the stay, the triage and the vitals.
  - Starts the ER admission bundles exactly as admit does.
- **Audit:** `Triaged: CTAS 2, <complaint list value>`. "Other" text is never included.
- **Existing Admit path:** Admit still works for the ER. Such a patient has no `er` record, shows "Not triaged", and can be triaged from the chart.

### On the patient chart (ER patients)

The chart header gains an **ER** line containing:
- the CTAS chip, e.g. `CTAS 2 · Emergent`;
- arrival time and time in the ER;
- `Not seen · 12 min of 15`, or `Seen 09:42 by Dr …`;
- the disposition, or boarding status.

An **ER** panel on the overview has these actions:

| Action | Who | Rules |
|---|---|---|
| **Re-triage** (change level) | triage permission | Audit: `Re-triaged: CTAS 3 → 2` |
| **Seen by doctor** | doctors only | Once only. Sets `attending` if empty. |
| **Decision** | doctors | Discharge home, Admit to Ward, or Admit to ICU. Can be changed until the patient leaves. A decision on a patient not yet marked seen also records them as seen by that doctor (the controller's call). |
| **Assign bed** | nurse, doctor, admin | Choose a free ER bed for a waiting patient. |
| **Start sepsis pathway** | nurse, doctor | Shown when the screen is positive and no sepsis event is active. |
| **Left without being seen** | nurse, doctor | The controller's call. Only before "Seen by doctor". Ends the stay without a discharge summary, in one commit: sets `er.leftAt` and `er.outcome = 'lwbs'`, plus `dischargedAt`, and cancels open orders, bundles and events as discharge does. The patient moves to the Discharged list, labelled "Left without being seen". Audit: `Left without being seen`. |

**Leaving the ER:**
- A transfer to the Ward or ICU, or a discharge, sets `er.leftAt` in the same commit.
- A discharge needs a "home" decision or none. A "home" decision then shows a **Discharge** shortcut to the existing discharge form.

### Sepsis screen

- **Input:** the screen uses the latest complete-enough vitals set (RR, SBP and GCS for qSOFA) and the latest NEWS2.
- **When it is worked out:** on read, so it is always current. It is shown while the patient is in the ER.
- **Result:** `positive` / `negative` / `incomplete` / `not valid for age`.
  - It is "incomplete" when infection is suspected but the needed vitals are missing.
  - Under 16 years it shows `Screen not valid for age`, only when infection is suspected (the controller's call). qSOFA and NEWS2 are adult tools.
  - With an unknown age (no date of birth), the adult screen runs as normal and its line adds `(age unknown)` (the controller's call, revised after the final review). The sickest unidentified arrivals must not have their screen hidden.
- **Suspected infection:**
  - Can be ticked or unticked later from the ER panel.
  - Audited as `Suspected infection: yes` / `no`.

### ER board

Columns:
- CTAS chip (colour plus number and name, so colour is never the only signal).
- Bed, or `Waiting`.
- Name.
- Complaint.
- Arrived, with time since, e.g. `09:10 · 52 min`.
- Seen: `✓ 09:25` or `Not seen 22/30 min`, with amber/red.
- Time in ER, with amber/red.
- NEWS2.
- Disposition / boarding, e.g. `Awaiting ICU bed · 1 h 10`.
- Alerts, including a `Sepsis screen +` chip.

Other board elements:
- A summary line above the table: `Waiting 3 · Not seen 4 · Boarding 1 · Longest stay 5 h 40`.
- The board still uses the existing phone layout.

### Handover

The ER card adds:
- the CTAS level;
- time in ER;
- seen or not seen;
- the disposition or boarding status;
- the sepsis screen when positive.

### Permissions

| Permission | Roles |
|---|---|
| `triage` (new) | nurse, doctor |
| `seen` (new) | doctor |
| `erDecision` (new) | doctor |
| Assign bed | new `erBed` permission (nurse, doctor, admin), through its own domain function `assignErBed`, because `transferPatient` requires `transfer`, which nurses lack |
| Start sepsis pathway | existing `bundleEvent` |

### Sample data

- At least 6 ER patients, covering CTAS 1–5.
- Waiting:
  - 2 patients waiting without a bed;
  - 1 not seen past target.
- Seen and decided:
  - 1 seen and decided home;
  - 1 boarding for ICU for over an hour.
- 1 with suspected infection and a positive screen.
- The existing seeded ER patients get `er` records that fit their story.
- Times are relative to now.

## Left to the builder

- **Files:** suggested file split: `domain/er.js`, `data/er.js`, `ui/er.js`, plus edits to the board, chart, handover and seed.
- **CTAS chip colours:** exact colours, provided text contrast passes. The white level needs a border.
- **Board refresh:** the board re-renders on navigation, as it does today. No timer is required.
- **Tests and smoke steps:** the exact breakdown, provided the smoke test covers:
  - triaging a waiting patient who appears on the board in the right order;
  - marking them seen;
  - a decision that leads to boarding.
