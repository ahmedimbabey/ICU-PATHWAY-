# Hospital prototype — ICU section: design

Status: approved approach (B, 24-hour ICU chart). Prototype, sample data only.

## Intent

The hospital prototype (`hospital/`) treats the ER, Medical Ward and ICU alike. The user is building each hospital sector out in turn, starting with the ICU. The ICU is where staff need the most specific tools. The aim is that an ICU nurse or doctor can work the way an ICU actually works:
- one 24-hour observation sheet per patient;
- the ventilator, drips, lines and tubes, and fluid balance visible at a glance on the unit board;
- the same information carried into the shift handover.

Success means an ICU nurse opening a patient sees the day on one sheet, the way the paper ICU chart works. Their colleague at the board can tell who is ventilated, on what drips, with which lines and how many days in, and what the fluid balance is, without opening each chart.

## Goals

1. **ICU chart tab:** a 24-hour grid running 07:00–07:00, with one column per hour. Rows cover vitals, RASS, ventilator settings, each running infusion, fluids in, fluids out, hourly totals and a running balance.
2. **Fluid balance:** record intake and output in mL against an hour, by category. The app works out totals and a running balance for the 24-hour day.
3. **Ventilator settings:** record the mode and the settings at a time. Only while the patient has an active "Intubated / ventilated" event.
4. **Drips (continuous infusions):** a medicine ordered with frequency `continuous` carries a rate in mL/h. Nurses and doctors record rate changes, and every change is kept. Infusion volume counts toward intake automatically.
5. **RASS:** a new optional vitals field, from −5 to +4.
6. **Lines and tubes:**
   - The existing device events get an optional insertion site.
   - Two new device types: arterial line and feeding tube.
   - Days in place are shown, with a "review" flag once a set number of days is reached.
7. **ICU board:** ICU-only columns for ventilation, drips, lines and tubes, RASS and today's balance.
8. **Handover:** ICU cards carry the same ICU summary.
9. **Sample data:** ICU patients get realistic sample data for the last 24 hours.

## Non-goals

- **Bundle content.** The ICU bundles (VAP, CLABSI, DVT, stress ulcer, CAUTI) keep their placeholder items. The user will write the real steps later in `src/data/bundles.js`. They already start from the device events and count toward compliance.
- **ER and Ward sector work.** Those come next, as separate designs.
- **Drug calculations.** No dose-per-kg, concentration or infusion pump maths. The rate is entered in mL/h as given.
- **Devices.** No ventilator alarms, device integration or automatic data capture.
- **Other users.** No respiratory therapist role. Nurses and doctors record ventilator settings.

## Anti-goals

- Anything that makes a number look current when it is not. Every value shown outside the grid (board, handover) carries its time, matching the NEWS2 rule already in the app.
- Free text from ICU entries in the audit summary (existing rule: audit summaries are fixed strings or field names only).
- Changing the root pathways app. Only `hospital/` and `docs/` change.
- Breaking the existing vitals tab, NEWS2, bundles, handover or drafts.

## Constraints (inherited)

- **Stack:** plain ES modules, no build step, no dependencies. Tests use `node --test`, plus the Playwright smoke test `hospital/tests/e2e/smoke.mjs`.
- **State:** all changes go through `db.commit(actor, action, patientId, summary, mutate)`.
- **New state arrays** go in `emptyState()` and `isValid`, so saved data from an older build is reseeded.
- **Shifts and days:** shifts are Day 07–19 and Night 19–07, in local time. The ICU "day" is 07:00 to 07:00 the next morning, also in local time.
- **Access:** every write is permission-checked in the domain, and the UI hides what a role cannot do.
- **Inactive patients:** discharged patients are read-only (`guardActive`).

## Approaches considered

- **A — Add ICU forms to the existing chart tabs** (fluids, ventilator and drips scattered across Vitals and Medications). Least new UI. But the day is split across tabs, with no single view of the night. Rejected.
- **B — A new "ICU chart" tab laid out as the 24-hour paper ICU sheet.** Chosen by the user. It matches how ICU staff work and shows totals and trends at a glance. The cost is more UI work, and the grid needs sideways scrolling on a phone.

## Design

### Where it appears

- **When the tab shows:** the patient chart gets an **ICU chart** tab whenever the patient's current stay is in the ICU. It also shows when the patient has any ICU chart data (fluids, ventilator settings or rate changes). In that case the tab is read-only unless the patient is currently in the ICU.
- **Days:** the tab opens on the current ICU day, with ‹ Previous day / Next day › controls. Next day stops at the current day.
- **Day heading:** each day is labelled, for example "ICU day 26 Dec 07:00 – 27 Dec 07:00".

### The grid

Columns are 07, 08, … 06: 24 hour columns, then a **Totals** column. A value belongs to the hour column it was recorded in. For example, 07:40 goes in column 07.

Row groups, top to bottom:

1. **Vitals:** HR, BP (SBP/DBP), RR, SpO₂, Temp, GCS and RASS.
   - Taken from vitals sets recorded in that hour. If an hour has more than one set, the latest value per field is shown.
   - Out-of-range values use the existing H/L flag styling. RASS has no range flag.
   - NEWS2 is not repeated in the grid.
2. **Ventilator:** shown only if the patient was ventilated at any point in that day.
   - One cell per hour, showing the settings in force at the end of that hour, compactly. For example: `SIMV 40% P8 Vt450 f14`. A cell is marked when the settings changed in that hour.
   - Hours when the patient was not ventilated are blank.
3. **Infusions:** one row per continuous-infusion order that ran at any time in the day, labelled with the drug and concentration text from the order.
   - The cell shows the rate in mL/h in force at the end of that hour. A cell is marked when the rate changed in that hour.
   - Blank before the infusion started and after it stopped.
4. **Intake:** one row per category, plus a computed **Infusions** row.
   - Categories: IV fluids, Enteral feed, Oral, Blood products, Other in.
   - The Infusions row is the volume run by all continuous infusions in that hour, worked out from the rate changes (see below).
5. **Output:** categories Urine, Drain, NG / gastric, Stool, Other out.
6. **Totals per hour:** total in, total out, and the running balance since 07:00.

The Totals column holds the 24-hour sum for each intake and output row and for total in and out. Its balance cell shows the 24-hour balance with a sign, for example `+730 mL`.

**Phone layout:** the row labels stay fixed while the hour columns scroll sideways. On load, the grid scrolls to the current hour when it is showing the current day.

### Recording

Clicking an hour cell, or an **Add entry** button, opens a small form under the grid for that hour. The hour selector defaults to the clicked or current hour. The form has three kinds of entry:

- **Fluid:**
  - Fields: in or out, category, and amount in mL (a whole number from 1 to 5000), for the chosen hour.
  - Several entries can share one hour and category. The cell shows their sum.
- **Ventilator:**
  - Fields: mode (AC/VC, AC/PC, SIMV, PSV, CPAP, Other), FiO₂ %, PEEP (cmH₂O), Vt (mL), set rate, and pressure support (optional).
  - Each entry is recorded at a time, defaulting to now.
  - Refused unless an "Intubated / ventilated" event is active.
  - Settings stay in force until the next entry or until the event ends.
- **Rate change:**
  - Fields: choose a running continuous infusion, then the new rate in mL/h. A rate of 0 means paused.
  - Recorded at a time, defaulting to now.
- **Hourly observations** (added after the user noted that ICU vitals and urine output are recorded hourly):
  - This is the form's first and default kind.
  - Fields for one hour: HR, SBP, DBP, RR, SpO₂, Temp, GCS, RASS, On oxygen, and Urine (mL).
  - Saved in one step: the vitals as a vitals set timed at that hour (the current time if it is the current hour, otherwise the hour's start), and the urine as a fluid output entry for that hour.
  - At least one field is required.
  - The vitals also appear in the Vitals tab and NEWS2 as usual.
- **Missing hours:**
  - The grid marks each finished hour of the viewed day (its end has passed) where the patient was in the ICU at the hour's start but has no vitals set, or no urine entry. Voided entries do not count.
  - Shown as a small "missing" marker in that hour's vitals or urine cell. The current hour is never marked.
- **Vitals tab:** it keeps working as before and gains a RASS field. The grid also links to it.
- **Urine in the ICU** (controller's call): urine is recorded once, as a fluid output entry in the grid. While a patient is in the ICU, the Vitals form hides the UO (mL/h) field. Earlier UO values still show in the Vitals tab but are not counted in the balance. Outside the ICU, UO stays as it is today.

The form's time cannot be in the future, and cannot be outside the day being viewed.

**Correcting mistakes and late entries** (builder-check decisions, controller's call):
- **How far back:** entries may be made for the current ICU day and the previous one. Older days are read-only.
- **Entered in error:**
  - Any fluid, ventilator or rate entry can be marked **Entered in error** by a nurse or doctor, from the list of entries for the selected hour. Rate entries are corrected from the infusion's rate history.
  - Nothing is deleted. The entry stays visible, struck through, with who voided it and when.
  - Voided entries are left out of every total, volume calculation, current-settings lookup, board and handover.
  - Shape: `voidedAt`, `voidedBy` on the entry. Audit summary: `Entry marked entered in error: <kind>`.
- **Correcting a wrong rate:** void it. The previous rate then applies again from that time.

### Continuous infusions

- **Ordering:** a doctor orders a medicine as usual. A **Continuous infusion** checkbox sets frequency to `continuous` and requires a starting rate (mL/h).
  - The dose field holds concentration text, for example "Noradrenaline 8 mg in 50 mL".
  - Pharmacist verification works as it does today.
- **When it starts:** the infusion counts as running from verification. Its first rate entry is the ordered rate, recorded at the verification time. A rejected order never runs.
- **When it stops:** discontinuing the order stops it at that time. A rate of 0 pauses it without stopping.
- **Outside the ICU** (controller's call): continuous infusions can be ordered and run in any unit. Noradrenaline is often started in the ER. Rate changes and pauses can therefore also be recorded from the infusion's section in the Medications tab, in any unit. The ICU grid is just one more place to record them. Transfers do not stop an infusion.
- **Doses:** continuous orders are not given as doses. The medication record shows them in their own section, with the current rate, last change time and full rate history. The "Give dose" action is not offered for them.
- **Volume:**
  - The intake volume in an hour is the rate in force × the minutes it applied in that hour ÷ 60, summed over changes.
  - Each hour's total is rounded to the nearest whole mL.
  - Only time up to now counts, so the current hour fills in as it goes.

### Lines and tubes

- **Device types:** the existing events become the device list. Two are added:

  | Type | Status | Review after (days) |
  |---|---|---|
  | `intubated` | existing | 7 |
  | `central_line` | existing | 7 |
  | `urinary_catheter` | existing | 3 |
  | `arterial_line` | new, label "Arterial line" | 7 |
  | `feeding_tube` | new, label "Feeding tube (NG/OG)" | 14 |

  Each type gets a short board label (ETT, CVC, Art, IDC, NGT) and a `reviewAfterDays` value in `src/data/bundles.js`. The numbers above are placeholder defaults the user can change.
- **Insertion time** (controller's call): starting a device event can take an earlier insertion time, up to 14 days back and never in the future. This covers a line placed in theatre or charted late. Day counts and review flags use the insertion time. Bundles still start when the event is recorded, so a late entry is not instantly overdue.
- **Insertion site:** starting an event can take an optional site from a fixed list per type. For example, central line: R IJ, L IJ, R subclavian, L subclavian, R femoral, L femoral. The site is never free text, so it can appear in the audit summary.
- **Days in place:** the day count starts at 1 on the insertion date, counting calendar days in local time. For example, inserted yesterday afternoon = day 2.
  - Shown as `CVC R IJ d3` wherever devices are listed: chart header, board and handover.
  - Once the day count reaches `reviewAfterDays`, the device gets a "review" flag (amber chip text, e.g. `CVC d8 · review`). This is a reminder only; nothing is forced.
- **Effect on other units:** device events stay available in all units, as today. The new types start no bundles, unless the user adds bundles that use them.

### ICU board

On the ICU board (`#/unit/icu`) only, these columns are added after NEWS2:

- **Vent:** the current settings, compact (e.g. `SIMV 40% P8`), with the time they were recorded. `—` if not ventilated.
- **Drips:** each running infusion as `Noradrenaline 8 mL/h`, one per line. Paused infusions show `paused`.
- **Lines:** device chips with day counts and the review flag.
- **RASS:** the latest RASS with its time, or `—` if none.
- **Balance:** the running balance of the current ICU day so far, e.g. `+420 mL since 07:00`.

The ER and Ward boards are unchanged. On a phone, the board's existing small-screen layout must still work with the extra columns.

### Handover

Handover cards for ICU patients add an **ICU** block containing:
- ventilator settings with their time;
- running drips with their rates;
- lines and tubes with day counts and review flags;
- the latest RASS with its time;
- balance figures that depend on the view.

On the current-shift view, the balance shows "Balance this ICU day so far". On the previous-shift view, it shows the balance for the shift that ended. Print shows all of it.

### Permissions

| Action | Roles |
|---|---|
| Record or delete fluids (`fluids`) | nurse, doctor |
| Record ventilator settings (`ventilator`) | nurse, doctor |
| Record rate changes (`titrate`) | nurse, doctor |
| Order continuous infusions | doctor, via the existing `order` permission |
| View the ICU chart | everyone who can open a chart, as today |
| RASS | uses the existing `vitals` permission |

### Data

**New state arrays** (added to `emptyState()` and `isValid`):

- `fluids`: `{id, patientId, hour /* ISO of the hour start */, dir: 'in'|'out', category, ml, at, by}`.
- `ventSettings`: `{id, patientId, at, by, mode, fio2, peep, vt, rate, ps|null}`.
- `infusionRates`: `{id, patientId, orderId, at, by, rate}`.

**Changes to existing data:**

- A medication order gains `continuous: true` and `startRate`.
- Vitals sets gain an optional `rass` field.
- Events gain an optional `site`.

**Audit summaries:**

| Action | Summary |
|---|---|
| Fluid recorded | `Fluid recorded: in, IV fluids, 250 mL` |
| Fluid deleted | `Fluid entry deleted: out, Urine, 80 mL` |
| Ventilator settings | `Ventilator settings recorded` |
| Rate change | `Infusion rate changed: <drug name from order>` |
| Device site | `Event started: Central line (R IJ)` |

Category and site values come from fixed lists. The drug name comes from the doctor's order, as it already does in other medication audit entries.

**Discharge:** discharge already makes the patient read-only. Today's discharge cancels only orders that are `ordered`, `requested` or `pending`. So discharge must also discontinue every running continuous infusion, in the same commit, at the discharge time. Its volume stops there.

### Sample data

ICU sample patients get:
- vitals with RASS every 1–2 hours over the last 24 hours;
- fluids that add up to plausible balances, a mix of positive and negative;
- at least two ventilated patients with ventilator settings that change across the day;
- at least two running infusions, one titrated several times;
- device events with sites, including one past its review day.

Seeded times are relative to now, as the seed already does. Ward and ER patients stay as they are, apart from the RASS field.

## Left to the builder

- **Code layout:**
  - File split for the domain (suggested: `domain/fluids.js`, `domain/ventilator.js`, `domain/infusions.js`, `domain/icu.js` for grid assembly).
  - UI (suggested: `ui/chart-icu.js`).
  - Where helpers live.
- **Grid detail:**
  - Exact compact cell formats beyond the examples given.
  - The marker style for a change within an hour.
  - Styling, within the app's existing visual language.
- **Editing grid cells:** how an existing entry is reached from a cell to delete it. A small list under the form for the selected hour is fine.
- **Tests and smoke steps:** the exact test breakdown and smoke steps, provided the smoke test covers:
  - recording a fluid entry and seeing the totals change;
  - a rate change appearing in the grid and on the board;
  - the ICU columns appearing on the ICU board only.
