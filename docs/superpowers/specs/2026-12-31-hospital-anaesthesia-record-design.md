# Anaesthesia record — design

Part of the browser-only hospital prototype in `hospital/`. Sample data only.

## Why

The operating theatre records the booked anaesthesia type, the anaesthesia consent, the WHO checklist, the
"anaesthesia start" time in the operation note and the recovery override, but not the anaesthetic itself. An
anaesthetist needs one record per operation: the pre-op assessment, what was done at induction, a chart of
vitals, drugs, fluids and losses during the operation, and how the patient was handed to recovery. Everyone who
reads the chart can read it; only anaesthetists write it.

## Goals

- One anaesthesia record per theatre case, shown in an **Anaesthesia** block on the case card (the chart's
  Surgery tab, `src/ui/surgery.js`), editable by anaesthetists only.
- Pre-op assessment, induction and airway, an intra-operative chart, end of anaesthetic with handover, addenda.
- A printable record page.
- Sample records in the seed.

## Non-goals

- Drugs and fluids on the anaesthesia record are **not** medicine orders or doses: they do not appear on the
  medicines chart, do not go through pharmacy, take no stock and are not charged. The bill keeps the existing
  per-case anaesthesia fee (user decision: "Only on the anaesthesia record").
- No device feeds; every value is typed in.
- No enforced 5-minute rhythm: the chart shows a gap reminder only.
- Nothing here blocks the existing theatre flow (sign in, sign out, recovery arrival and discharge). Missing
  parts show as flags.

## Anti-goals

- Free text (notes, handover, addenda), doses and values never go in the audit. Audit summaries are fixed
  strings.
- No change to the root pathways app (`index.html`, `sw.js`, `src/`, `pathways/`, `styles.css` at the repo root).
  Only `hospital/` and `docs/` change.

## Approaches

1. **Only on the anaesthesia record (chosen by the user).** Drugs and fluids are entries with a drug from a
   fixed list, dose, unit, route and time. Fast to record, matches theatre practice; no pharmacy, stock or
   billing impact.
2. **Also as medicine doses.** Each drug becomes an order and a dose, on the medicines chart and the bill.
   More complete, but every drug would need an order and pharmacist verification, which does not fit theatre.

## Data

- New state key `anaesthetics: []`; storage version 9 (older saved data is replaced by fresh sample data, as
  before).
- One record per case, created by its first write:
  `{ id, caseId, patientId, assessment, induction, entries: [], end, addenda: [] }`.
- Fixed lists and ranges live in a new `src/data/anaesthesia.js`, marked as placeholders that can be edited.

## Who and when

- New permission `anaesthesiaRecord`: anaesthetist only. Any anaesthetist may write on any case (cover); each
  part and entry stores `by = {id, name, role}` and `at`.
- Admin and everyone else read only. Clinical roles see it; finance sees it like the rest of the chart.
- No record for **Local** anaesthesia: the block says "No anaesthetic record for local anaesthesia". If the
  type changes to or from Local later, what was recorded stays and is shown.
- Writes need the patient admitted and the case not cancelled (the existing `openCase` rule). A cancelled or
  discharged case's record stays readable.
- Refusals use the existing `Not permitted: <role> cannot <action>` message.

## Pre-op assessment

Fields:
- ASA grade 1–6, with an **E** (emergency) flag. E is ticked by default for an Emergency case and can be changed.
- Mallampati 1–4.
- Mouth opening: `3 fingers or more` / `Less than 3 fingers`.
- Neck movement: `Full` / `Reduced` / `Fixed`.
- Dentition: `Normal` / `Loose teeth` / `Dentures` / `Crowns or caps` / `No teeth`.
- Weight in kg, 1–400, one decimal; height in cm, 30–250, optional. BMI is shown when both are present.
- Allergies: shown from the patient record, not re-entered ("No known allergies" when empty).
- Fasting: last food and last fluid shown from the nurse's pre-op checklist, or "Not recorded".
- Conditions: any of `Hypertension`, `Ischaemic heart disease`, `Heart failure`, `Asthma or COPD`,
  `Obstructive sleep apnoea`, `Diabetes`, `Renal impairment`, `Liver disease`, `Reflux`, `Anticoagulated`,
  `Pregnancy`, `Previous anaesthetic problem`, `Family history of anaesthetic problem`, plus an optional note up
  to 500 characters.
- Planned anaesthesia: the booked type, shown (changed only by rebooking, as today).
- Airway plan: one or more of `Face mask`, `Laryngeal mask`, `Endotracheal tube`, `Rapid sequence induction`,
  `Awake fibreoptic intubation`, or `Not applicable` alone (my call: techniques go with devices, so several may
  be chosen).
- Risks discussed: tick boxes from the anaesthesia type's existing risk list (`ANAESTHESIA_RISKS`).

Rules:
- **Save** keeps it as "In progress" (anyone may see it, any anaesthetist may change it). **Complete** needs ASA,
  Mallampati, mouth opening, neck movement, dentition, weight and airway plan. Editing a Complete assessment,
  **Save** stores it as In progress; Complete must be chosen again (in that form Complete is the default, so
  Enter keeps it Complete).
- A Complete assessment can be changed until induction is recorded; then it is locked and corrections are
  addenda. An assessment that is not Complete (or missing) stays editable until the end is signed, so an
  emergency induced before assessment can still be assessed (my call). Induction does not require it.
- While the patient is admitted and the case is not cancelled, a case without a Complete assessment shows the
  flag **Anaesthetic assessment not complete** on the case card until the end is signed; it does not block
  sign in.

## Induction and airway

- Recorded once, after WHO sign in is complete. Time to the minute: not before the minute sign in was
  completed, not in the future.
- Airway (every type except Local): device `None`, `Face mask`, `Laryngeal mask`, `Endotracheal tube`,
  `Tracheostomy`. Size 1–10 in steps of 0.5, required for laryngeal mask, tube and tracheostomy. For a tube:
  laryngoscopy grade 1–4 or `Not applicable` (fibreoptic) and attempts 1–5, both required, unless
  **Airway already in place** is ticked (patient arrives intubated or with a tracheostomy), which drops grade
  and attempts (my call).
- Regional (Spinal, Epidural and Regional block, required for those types): site from a list (Spinal and
  Epidural: `L1–2`, `L2–3`, `L3–4`, `L4–5`, `T-level (thoracic)`; Regional block: `Interscalene`,
  `Supraclavicular`, `Axillary`, `Femoral`, `Sciatic`, `Popliteal`, `TAP`, `Other`), needle gauge 16–27,
  needle type `Pencil-point`, `Cutting`, `Tuohy`, `Short-bevel`, and side `Left` / `Right` / `Both` /
  `Not applicable` (default from the case's side).
- After it is recorded it cannot be changed; corrections are addenda.

## Intra-operative chart

Entries can be added from the completion of WHO sign in until the end is signed, each with a time to the
minute (default now): not before the sign-in minute, not in the future. They may be entered late, in any
order; the chart sorts by time.

Time boxes (induction, entries, end) show the time the form was drawn. A box left as it is records the time of
saving, not of drawing, and says so under it ("Leave as is to record the time you save"); a time typed into it is
kept.

Kinds:
- **Vitals**: heart rate 20–250, systolic 40–300, diastolic 20–200 and below systolic, SpO₂ 50–100 %,
  end-tidal CO₂ 0–15 kPa (one decimal), temperature 30–43 °C (one decimal). At least one value.
- **Drug**: drug from a list, each with a default unit and route (`Propofol` mg IV, `Thiopental` mg IV,
  `Ketamine` mg IV, `Etomidate` mg IV, `Midazolam` mg IV, `Fentanyl` mcg IV, `Remifentanil` mcg IV,
  `Morphine` mg IV, `Rocuronium` mg IV, `Atracurium` mg IV, `Suxamethonium` mg IV, `Sugammadex` mg IV,
  `Neostigmine` mg IV, `Glycopyrronium` mcg IV, `Ephedrine` mg IV, `Phenylephrine` mcg IV, `Metaraminol` mg IV,
  `Atropine` mcg IV, `Adrenaline` mcg IV, `Ondansetron` mg IV, `Dexamethasone` mg IV, `Paracetamol` g IV,
  `Cefazolin` g IV, `Tranexamic acid` g IV, `Bupivacaine 0.5%` mL Spinal, `Levobupivacaine 0.25%` mL Infiltration,
  `Sevoflurane` % Inhaled, `Desflurane` % Inhaled), dose above 0 and at most 10,000 (two decimals), unit and
  route changeable (`mg`, `mcg`, `g`, `mL`, `units`, `%`; `IV`, `IM`, `Inhaled`, `Spinal`, `Epidural`,
  `Infiltration`, `Perineural`). A drug matching an allergy (the existing pharmacy `allergyMatch`) is refused
  with `Allergy: <allergy> — tick "Given despite allergy" to record it`, unless that box is ticked; the entry
  then shows the warning.
- **Fluid or blood**: from `Hartmann's`, `Sodium chloride 0.9%`, `Glucose 5%`, `Gelatin`, `Albumin 4.5%`,
  `Packed red cells`, `Fresh frozen plasma`, `Platelets`, `Cryoprecipitate`; volume 1–5,000 mL.
- **Losses**: blood loss and urine, each 0–20,000 mL, at least one above 0. The amount since the last entry,
  not a running total.
- **Ventilator**: mode `Spontaneous`, `Volume control`, `Pressure control`, `Pressure support`; FiO₂ 21–100 %;
  tidal volume 50–1,500 mL; rate 4–40; PEEP 0–20. Mode required; the rest optional, but Volume control needs
  tidal volume and rate.
- **Event**: `Position change`, `Tourniquet on`, `Tourniquet off`, `Hypotension treated`, `Bradycardia treated`,
  `Desaturation`, `Bronchospasm`, `Anaphylaxis suspected`, `Cardiac arrest`, `Other`, with a note up to 200
  characters (required for Other).

Mistakes: the person who added an entry can strike it out within 2 hours of adding it (the existing
`assertReversible` rule), also after the end is signed; it stays visible, struck through, with "Entered in
error", and leaves the totals and the graph.

Shown in the block:
- Under **Chart** (folded away once the anaesthetic has ended): a graph over time of heart rate, blood pressure
  (systolic and diastolic), SpO₂ and end-tidal CO₂, one small line chart each (the existing `lineChart`), and
  totals: fluids in (crystalloid, colloid, blood products), blood loss, urine.
- The entries in time order, one line each (time · kind · details · by): the latest 10, with **Show all <n>
  entries**. The print page lists them all.
- While the anaesthetic is open, **No vitals for over 5 minutes** shows when the later of induction and the
  latest vitals entry is more than 5 minutes ago (vitals charted before induction do not count after it). A
  reminder only.

On a phone the block stays short: the assessment form is open only until there is an assessment, then behind
**Edit assessment**; the end and addendum forms are behind **End anaesthetic** and **Add addendum**, each with
Cancel. The entry form stays open while the anaesthetic is open.

## End of anaesthetic

- Needs induction. Time to the minute, not before induction or the latest entry, not in the future.
- Airway at the end: `Extubated awake`, `Extubated deep`, `Laryngeal mask removed`, `Remains intubated`,
  `Not applicable`.
- Patient state: `Awake`, `Drowsy but rousable`, `Sedated`, `Intubated and ventilated`.
- Handed over to: a theatre nurse from the staff list (required).
- Recovery instructions: any of `Oxygen`, `Analgesia as charted`, `PCA`, `Antiemetic as needed`,
  `Blood glucose checks`, `Observe regional block`, `Call anaesthetist if Aldrete below 9`, plus a note up to
  1,000 characters, and a handover note up to 1,000 characters.
- Signed once; then the record is closed: only addenda can be added (any anaesthetist, text up to 1,000
  characters, each with author and time), and a mistaken entry can still be struck out by its author within 2
  hours.
- After WHO sign out, a non-Local case whose anaesthetic is not ended (including one with no record yet) shows
  **Anaesthetic record open** on the case card and the theatre list, until the end is signed. Neither flag shows
  on a cancelled case or for a discharged patient, since nothing can be written then (my call). It does not block recovery arrival or discharge.

## Printable record

`#/anaesthetic/:caseId`: patient, operation, theatre, date, anaesthetist, the assessment, induction, the
graph, the entry table, totals, end and addenda, with a Print button, in the style of the existing consent
print page. Open to every role that can read charts. An unknown case shows "Record not found".

## Audit

Fixed summaries only:
`Anaesthetic assessment saved`, `Anaesthetic assessment completed`, `Induction recorded`,
`Anaesthetic chart: vitals`, `Anaesthetic chart: drug given`, `Anaesthetic chart: fluid given`,
`Anaesthetic chart: losses`, `Anaesthetic chart: ventilator settings`, `Anaesthetic chart: event`,
`Anaesthetic entry struck out`, `Anaesthetic ended`, `Anaesthetic addendum`.
No drug names, doses, values or notes.

## Seed and docs

- A finished case gets a full record (complete assessment, induction with a tube, about an hour of vitals every
  5 minutes, induction drugs, fluids, losses, ventilator settings, an end and handover). A case in theatre now,
  if the seed has one, gets an assessment, induction and a few entries, open. Every other signed-out case that
  is not under Local gets a short finished record (complete assessment, induction, 3–4 vitals, end), so the
  Theatres list does not show it as open for good. Times are relative to `db.now()`; the seed builds at 07:00,
  19:00 and 00:05.
- README: an Anaesthesia record section in the theatre part.
- Smoke: log in as A8001, open a case's Anaesthesia block, add a vitals entry, see it in the table, open the
  print page.

## Left to the builder

File split (a domain file such as `src/domain/anaesthesia.js` and a UI file), names of functions, exact layout
of the block, which seeded cases get records, and test layout — following the existing patterns.
