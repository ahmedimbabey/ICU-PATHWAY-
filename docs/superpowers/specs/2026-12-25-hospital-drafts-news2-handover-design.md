# Hospital prototype: draft notes, NEWS2, shift handover — short design

**Status:** approved by the user on 2026-12-25. They asked for draft notes and said "ok go on" to the NEWS2 and handover suggestions, picking **NEWS2** as the score. These are three small additions to the hospital prototype (`hospital/`), built in this order. Base spec: `2026-12-20-hospital-system-prototype-design.md`.

## 1. Draft notes

**Intent.** A doctor or nurse can save a note half-written and come back later to sign it. A signed note stays final, as it is today; changes after signing still go in as an addendum.

- The note form gets a **Save draft** button next to **Sign note**.
- **Drafts are private.** Only the author sees a draft, in a **My drafts** box at the top of that notes tab. Each draft shows:
  - its type;
  - the first line of its text;
  - when it was last saved;
  - **Continue** (load it into the form for editing), **Sign** and **Delete**.
- **Saving again** while continuing a draft updates that draft and does not create a second one.
- **Signing a draft** creates a normal signed note timed at the moment of signing, and removes the draft.
- **Drafts are not part of the record.** They never appear in the chart's note list, the timeline, the discharge summary or the handover.
- **Discharge** discards any drafts for that patient.
- **The audit** logs save, sign and delete, but never the draft's text.
- **Permissions** are the same as writing that kind of note: doctor notes for doctors, nursing notes for nurses.

## 2. NEWS2 early warning score

**Intent.** Staff see at a glance who is getting worse, using the score they are trained on. The scoring follows the Royal College of Physicians NEWS2 chart, using SpO₂ Scale 1.

**Scoring:**

| Parameter | 3 | 2 | 1 | 0 | 1 | 2 | 3 |
|---|---|---|---|---|---|---|---|
| Resp. rate /min | ≤8 | | 9–11 | 12–20 | | 21–24 | ≥25 |
| SpO₂ (Scale 1) % | ≤91 | 92–93 | 94–95 | ≥96 | | | |
| Air or oxygen | | Oxygen | | Air | | | |
| Systolic BP | ≤90 | 91–100 | 101–110 | 111–219 | | | ≥220 |
| Pulse /min | ≤40 | | 41–50 | 51–90 | 91–110 | 111–130 | ≥131 |
| Consciousness | | | | Alert | | | New confusion/V/P/U = 3 |
| Temperature °C | ≤35.0 | | 35.1–36.0 | 36.1–38.0 | 38.1–39.0 | ≥39.1 | |

**Recording oxygen and consciousness:**
- The vitals form gets an **On oxygen** checkbox, stored with each vitals set. Unticked means air.
- Consciousness is taken from GCS: 15 counts as Alert (0), and below 15 counts as not alert (3). This is the builder's call; the app records GCS, not ACVPU.

**When a score is shown:**
- A score is produced only for a vitals set that has all of RR, SpO₂, SBP, HR, temperature and GCS. Otherwise it shows "—", with the note "Incomplete set". NEWS2 is not valid on a partial set.

**Risk bands and response** (text shown to staff):

| Band | When | Colour | Response |
|---|---|---|---|
| Low | 0–4, no single 3 | green | "Continue routine monitoring (at least every 4–12 hours)." |
| Low–medium | any single parameter scores 3 (total ≤4) | amber | "Urgent ward-based review: registered nurse to inform the medical team." |
| Medium | 5–6 | amber | "Urgent review by a clinician skilled in acute illness; monitor at least hourly." |
| High | ≥7 | red | "Emergency assessment by the critical care team; continuous monitoring." |

**Where it shows:**
- The unit board gets a **NEWS2** column showing the latest score, coloured by band.
- The patient header shows the latest score, its band, the response text, and the arrow ↑ ↓ → against the previous complete set.
- The vitals tab gets a NEWS2 column per set.
- Medium and high bands appear as an alert chip on the board.

**Sample data:** the seed vitals already exist. A few ICU and ER patients are set on oxygen, so the sample shows at least one high-band and one amber patient.

## 3. Shift handover

**Intent.** At the end of a shift, the outgoing nurse or doctor hands over every patient in their unit from one page, without opening each chart.

- A **Handover** link in the top bar for doctors and nurses goes to `#/handover/<unit>`. It has unit tabs for ER, Ward and ICU and covers the **current shift** (Day 07–19 or Night 19–07).
- **One card per active patient**, in bed order, showing:
  - bed, name, age/sex, diagnosis, allergies;
  - latest NEWS2 with its band and trend;
  - the latest vitals flagged abnormal;
  - abnormal lab values;
  - doses given, held or refused this shift;
  - pending orders and consults;
  - bundle items due or overdue;
  - the latest signed nursing and doctor note this shift (first line);
  - the patient's **Concerns / plan** line for this shift.
- **Concerns / plan:**
  - Doctors and nurses can save one line of free text per patient per shift.
  - Saving again replaces it, and the newest version shows who saved it and when.
  - Saves are audited.
  - It belongs to that shift only, so the next shift starts empty.
- **Print** opens the browser's print dialog. A print stylesheet hides the top bar, buttons and forms and keeps each card on one page.

## Non-goals

- No draft sharing or co-signing.
- No NEWS2 Scale 2 (hypercapnic patients), no ACVPU field, no automatic escalation messages.
- No handover sign-off or acknowledgement by the incoming staff.

## Approaches

For each feature the alternatives were weighed and one was clearly better:
- **Drafts private or shared?** Private. A shared unsigned note would read as part of the record.
- **NEWS2 or a local score?** NEWS2, the user's choice.
- **Handover generated from the chart, or a separate form?** Generated from the chart, plus one free-text line, so nothing has to be typed twice.

## Builder's calls (stated to the user)

- **GCS for consciousness:** GCS 15 counts as Alert; below 15 counts as not alert.
- **Incomplete sets:** they score "—".
- **Old saved data:** saved data from the current build has no drafts or handover lines. Like the last update, it is replaced with fresh demo data on first load.
