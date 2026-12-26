# Hospital prototype — Ward section: design

Status: approved by the user ("ok go on with ur suggestions"). Prototype, sample data only.

## Intent

The third hospital sector, after the ICU and the ER. On a ward each nurse cares for many patients over several days. The hard parts are:
- keeping track of what is due;
- spotting the patient who is getting worse, and making sure someone responds;
- getting people home on time.

Today the Ward board has bed, name, diagnosis, NEWS2 and alerts. The falls, pressure injury and VTE bundles are placeholders, and nothing on the board says what is due.

Success: at a glance, the nurse in charge can see whose obs are due or overdue, who has an unanswered escalation, who is at high risk of falls or pressure injury, and who is going home today.

## Goals

1. **Obs schedule from NEWS2.**
   - Each ward patient gets a next-obs-due time, worked out from the latest complete vitals set and its NEWS2.
   - A doctor can override the frequency.
   - The board flags obs that are due soon or overdue.
2. **Escalation tracking.**
   - A NEWS2 that triggers (5+, or 3 in a single parameter) opens an escalation.
   - The nurse records **Doctor informed** (who and when), and the doctor records **Reviewed**.
   - Open escalations, and slow responses, are visible.
3. **Scored risk assessments.** These are:
   - Morse Fall Scale;
   - Braden pressure injury scale;
   - Padua VTE risk score;
   - MUST nutrition screen.

   Each has its own form, a total and a risk level, and is re-done on a schedule. The current risk level shows on the board.
4. **Discharge planning:**
   - an expected discharge date (EDD);
   - a discharge checklist;
   - a "medically fit for discharge" flag;
   - a board column showing Today / Tomorrow / date / Overdue.
5. **Ward board, handover and sample data** updated to show all of the above.

## Non-goals

- A ward round jobs list. It overlaps with orders; possibly later.
- Bed management across wards and bed requests. Boarding is already handled from the ER side.
- Nurse–patient allocation and staffing.
- Changing the existing bundle contents. The falls, pressure and VTE bundles stay as placeholders the user fills in later.

## Anti-goals

- An obs-due time or escalation status that looks current when it is not. Everything is worked out from saved data at render time.
- Free text in audit summaries. The name of the doctor informed and any notes stay in the record, not the audit.
- Changing the root pathways app. Only `hospital/` and `docs/` change.
- Breaking the ER, ICU, NEWS2, bundles, drafts or handover features.

## Constraints (inherited)

- Plain ES modules, no build, no dependencies. `node --test` plus the Playwright smoke test.
- Every write goes through `db.commit` with a permission check in the domain. Discharged patients are read-only.
- New state arrays go in `emptyState()`.
- The storage version is bumped so old saved data reseeds once, as for the ER.

## Approaches considered

- **A: Ward data on the patient record**, like `er`. It is simple, but risk assessments and escalations are repeated, time-stamped records. Keeping them on the patient makes history and audit awkward.
- **B: New state arrays: `riskAssessments`, `escalations`, `obsOverrides`, plus `discharge` planning on the patient** (chosen as the controller's call). This matches how vitals, fluids and vent settings are stored. History comes for free, and everything else is worked out on read.

## Design

All placeholder thresholds and lists live in one data file, `src/data/ward.js`, so the user can edit them.

### 1. Obs schedule

**Minimum frequency from the latest complete vitals set** (RCP NEWS2 guidance):

| NEWS2 | Interval | Label |
|---|---|---|
| 0 | 12 h | 12-hourly |
| 1–4 | 4 h | 4-hourly |
| 3 in a single parameter (total ≤ 4) | 1 h | Hourly |
| 5–6 | 1 h | Hourly |
| 7 or more | 15 min | Continuous |

**Next due** is the time of the latest complete set plus the interval.
- If there is no complete set since the patient arrived on the ward, obs are due on arrival.
- A partial set does not reset the clock.

**Doctor override** (permission `obsFrequency`: doctor):
- The doctor sets an interval (15 min, 30 min, 1 h, 2 h, 4 h, 6 h, 8 h or 12 h) for a duration (4 h, 8 h, 12 h, 24 h, or until cancelled), with an optional reason from a fixed list: Post-procedure, Clinical concern, End of life care, Stable — reduce frequency, Other.
- While the override is active it replaces the NEWS2 interval. The chart shows `Hourly (Dr Haddad, until 18:00)`.
- An override can be cancelled. Overrides end on transfer off the ward or on discharge.
- **Deterioration ends a relaxed override** (the controller's call): a complete set that opens an escalation, or raises its level, ends any active override whose interval is longer than the NEWS2 interval. More frequent overrides stay. Audit: `Obs frequency override ended: deterioration`, recorded by the system when the vitals are saved.
- Audit: `Obs frequency: Hourly for 8 h` / `Obs frequency override cancelled`.

**Flags:**
- amber when due within 30 min;
- red once overdue;
- the board shows `Due 14:00`, `Due in 20 min` or `Overdue 45 min`.

### 2. Escalation

**Opening an escalation:**
- A complete vitals set on the ward with NEWS2 ≥ 5, or a 3 in a single parameter, opens an escalation.
- It is worked out on read from the vitals and the escalation records, not stored when the vitals are saved.
- An escalation has a level: `urgent` (5–6, or a single 3) or `emergency` (7+).

**One escalation at a time.** While an escalation is open, later triggering sets belong to it. The level rises if the score rises.

**Two steps, each recorded in the `escalations` array:**
1. **Doctor informed** (nurse or doctor, permission `escalate`):
   - The name of the doctor informed is chosen from staff with the doctor role, or "Other" with free text (kept in the record only).
   - The time defaults to now and can be up to 2 h back.
2. **Reviewed** (doctor, permission `escalationReview`):
   - A time, plus an outcome from a fixed list: Plan changed, Continue current plan, Refer to critical care, Treatment escalation plan / limits agreed.
   - "Reviewed" closes the escalation.

**Response targets** (placeholders):

| Level | Informed within | Reviewed within |
|---|---|---|
| Urgent | 30 min | 60 min |
| Emergency | 15 min | 30 min |

When a step is late it shows red, e.g. `Not informed · 40 min`.

The controller's calls on timing:
- **Where the clocks start:** both targets count from the time of the triggering vitals set (its charted time, not when it was typed in).
- **A rise to emergency:** when an open escalation rises from urgent to emergency, an earlier "Doctor informed" no longer counts. The doctor must be informed again, and the emergency clocks start at the first 7+ set.
- **Review without "informed":** a doctor may record **Reviewed** with no "Doctor informed" recorded. That closes the escalation, and the record shows informed as `not recorded`.

**After review:**
- A new escalation opens only when a later complete set triggers and either its level is higher than the reviewed level, or more than 12 h have passed since the review.
- Otherwise the chart shows `Reviewed 10:20 — continue current plan` and the board shows no open escalation.

**Audit:** `Escalation: doctor informed`, `Escalation reviewed: Continue current plan`.

### 3. Risk assessments

Each assessment is a form of fixed choices with points, saved as a record: `{ id, patientId, tool, at, by, answers, total, level }`. Permission `riskAssessment`: nurse and doctor.

| Tool | Items (points) | Levels | Redo every |
|---|---|---|---|
| **Morse Fall Scale** | History of falling (0/25); Secondary diagnosis (0/15); Ambulatory aid: none, bed rest or nurse assist (0), crutches, cane or walker (15), furniture (30); IV or heparin lock (0/20); Gait: normal, bed rest or immobile (0), weak (10), impaired (20); Mental status: oriented to own ability (0), overestimates or forgets limitations (15) | 0–24 Low, 25–44 Moderate, ≥45 High | 24 h |
| **Braden** | Sensory perception 1–4; Moisture 1–4; Activity 1–4; Mobility 1–4; Nutrition 1–4; Friction & shear 1–3 (each option labelled) | ≥19 No risk, 15–18 Mild, 13–14 Moderate, 10–12 High, ≤9 Very high | 24 h |
| **Padua** | Active cancer 3; Previous VTE 3; Reduced mobility 3; Known thrombophilia 3; Recent trauma or surgery (≤1 month) 2; Age ≥70 1; Heart or respiratory failure 1; Acute MI or ischaemic stroke 1; Acute infection or rheumatological disorder 1; Obesity (BMI ≥30) 1; Ongoing hormonal treatment 1 | <4 Low, ≥4 High | 72 h |
| **MUST** | BMI: >20 (0), 18.5–20 (1), <18.5 (2); Unplanned weight loss in 3–6 months: <5 % (0), 5–10 % (1), >10 % (2); Acutely ill with no intake >5 days (0/2) | 0 Low, 1 Medium, ≥2 High | 7 days |

**When assessments are due:**
- Each tool is first due within 24 h of arriving on the ward, then at its redo interval after the last assessment.
- An assessment is "due" from the moment the interval passes. It is overdue 2 h after that.
- **First assessment** (the controller's call): from arrival on the ward, the chart shows `due by <arrival + 24 h>`. The `Risk due` chip and the summary count appear only at 24 h, and the assessment is overdue 2 h later.
- Arriving on the ward from another unit makes every tool due again within 24 h of arrival.

**Display:**
- Board: chips for Morse and Braden only, e.g. `Falls High`, `Braden 12 High`, plus a single `Risk due` chip if any tool is due or overdue.
- Chart: all four tools with the last score, level, date, and when the next one is due. Each tool has a history list.

**Audit:** `Risk assessment: Morse 50 High` (the tool, total and level only).

**Other units:** the tools are also allowed for ER and ICU patients from the chart, but they only show on the ward board and handover.

### 4. Discharge planning

**On the patient record:**
```
p.dischargePlan = { edd, medicallyFit, fitAt, fitBy, checks: { <itemId>: { at, by } } }
```
It is created on first use.

**Who does what:**

| Action | Permission | Roles |
|---|---|---|
| Set or change the EDD | `edd` | doctor |
| Mark or unmark **Medically fit for discharge** | `edd` | doctor |
| Tick or untick a checklist item | `dischargeChecklist` | nurse, doctor |

**Rules:**
- The EDD must be today or later when it is set, and no more than 60 days ahead.
- An EDD that has passed shows as `Overdue N d`.
- Checklist items, in an editable list: Medicines reconciled, Discharge prescription ready, Follow-up arranged, Transport arranged, Patient and family education, Equipment / home support arranged.

**Board column "Discharge":**
- `Today`, `Tomorrow`, a date `Fri 2 Jan`, `Overdue 2 d`, or `—`;
- plus `Fit` when the patient is medically fit;
- and `4/6` checklist progress when an EDD is set.

**Leaving the ward** (the controller's call): the discharge plan is cleared when the patient leaves the ward (EDD, Fit, checklist ticks), and any open escalation ends with the ward stay. A patient coming back starts afresh. History stays in the records and the audit.

**Discharging:** the existing discharge still works without the checklist. A checklist that isn't complete shows a warning in the discharge form (`2 checklist items not done`) but does not block.

**Audit:** `EDD set: 2027-01-02`, `Medically fit for discharge`, `Discharge checklist: Transport arranged`.

### Ward board

New columns:
- Obs due (flagged);
- Escalation (`Urgent · not informed 40 min` / `Informed · not reviewed` / `—`);
- Risk (chips);
- Discharge.

Existing columns stay.

**Sort:**
1. Open emergency escalations first.
2. Then open urgent escalations.
3. Then overdue obs.
4. Then by bed.

The ward board keeps its bed order when nothing is flagged.

**Summary line:** `Obs overdue 2 · Escalations open 1 · Risk due 3 · Home today 3`.

The ER and ICU boards don't change.

### Handover

Ward cards add:
- obs frequency and next due;
- the open escalation and its status, or the last review outcome in this shift;
- risk levels (all four);
- the discharge plan (EDD, Fit, checklist progress).

### Sample data

At least 8 ward patients, including:
- 2 with obs overdue;
- 1 with an open urgent escalation, informed but not reviewed;
- 1 with a reviewed escalation;
- 1 with a doctor's obs override;
- 1 at high falls risk and 1 at high Braden risk;
- 1 with a risk assessment overdue;
- 2 going home today (one fit, with the checklist complete; one with the checklist incomplete);
- 1 with an overdue EDD.

The ex-ER patient who moved to the ward keeps their story.

## Left to the builder

- **Files:** the suggested split is `data/ward.js`, `domain/obs.js`, `domain/escalation.js`, `domain/risk.js`, `domain/discharge-plan.js`, `ui/ward.js`, plus edits to the board, chart, handover, seed and README.
- **Layout:** the exact layout of the Ward panel and risk forms. It must be usable on a phone.
- **Tests and smoke steps:** the exact breakdown, provided the smoke test covers:
  - overdue obs on the board;
  - recording a triggering vitals set that opens an escalation, then Doctor informed, then Reviewed;
  - a Morse assessment changing the board chip;
  - setting an EDD of today.
