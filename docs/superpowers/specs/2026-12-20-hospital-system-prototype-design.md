# Hospital System Prototype — Design

Date: 2026-12-20
Status: awaiting approval

## Intent and why

A clickable prototype of a hospital record system that follows a patient from
admission to discharge, across the ER, the wards and the ICU, and shows every
staff role doing its part. It exists to show how the system should work, to
colleagues and decision-makers, before anything real is built. It uses
made-up patients only.

## Goals

- One patient record from admission to discharge, with transfers between units
  (ER → ICU → ward).
- Every main role can log in (by picking a role) and do its own work:
  doctor, nurse, pharmacist, lab, radiology, consultant, admin/registration.
- Clinical content in the chart: demographics, allergies, problems, doctor notes,
  nursing notes, vitals, labs, radiology, consultations, medications.
- Orders flow between departments: an order created in the chart lands in the
  right department's queue, and the result comes back to the chart.
- Care bundles per unit (ER, ward, ICU), ticked per shift, with overdue alerts
  and a compliance view.
- Shareable by link, usable on phone and desktop.

## Non-goals

- Real patients, real logins, security, privacy-law compliance, backups.
- Several people working on the same data from different devices at once.
- Billing, scheduling of outpatient clinics, HR/rostering, inventory.
- Integration with lab machines, PACS image viewing, HL7/FHIR interfaces.
- Working offline.
- Final bundle content: the user will write the bundle items later.

## Anti-goals (would make it a failure even if it works)

- Anyone mistaking it for a system safe to use on real patients. A permanent
  "Prototype — sample data only, not for clinical use" banner is always visible.
- Breaking or changing the existing ICU Pathways app.
- Bundle or clinical content presented as approved when it is not: every bundle
  is marked **draft** until the user's team signs it off, as the pathways are.

## Constraints

- Lives in this repository, in its own folder `hospital/`, published on the same
  GitHub Pages site as the pathways app. No build step, no server: plain HTML,
  CSS and JavaScript modules, the same style as the existing app.
- No third-party runtime libraries are required; charts are drawn with inline SVG.
- The existing service worker (`sw.js`) is scoped to the site root and passes
  requests it has not cached through to the network, so `hospital/` works
  online without changes to it. The hospital app registers no service worker.

## Approaches considered

1. **Browser-only prototype (chosen).** All data in the browser's local storage,
   seeded with sample patients; a role switcher lets one person act out the whole
   flow on one device. Easy to share by link; no hosting cost. Trade-off: data is
   per device, so two people cannot see each other's entries.
2. **Small server with a database.** True multi-user, but needs hosting and set-up
   work that a demo does not need.
3. **Production-style stack** (separate frontend, API, database). Closest to a real
   system, several times the work; wrong size for a prototype.

The user handed the technical choice to Claude; option 1 was chosen. All data
access goes through one storage module with a small interface, so a server can
replace local storage later without rewriting screens.

## The design as the user meets it

### Entry and roles
- Opening `hospital/` shows a role picker: Doctor, Nurse, Pharmacist, Lab,
  Radiology, Consultant, Admin. Each role has one sample staff name.
- The current role and name show in the top bar; the user can switch at any time.
- A "Reset demo data" button restores the sample patients.

### Unit board (home)
- Tabs for ER, Ward(s), ICU. Each shows a table of the patients currently in that
  unit: bed, name, age/sex, MRN, diagnosis, day of stay, attending, and alert
  chips: abnormal labs, overdue bundle items, pending orders, allergies.
- Admin sees a "+ Admit patient" button (registration form: demographics, unit,
  bed, admitting diagnosis, attending, allergies).

### Patient chart
Header: name, age/sex, MRN, unit and bed, day of stay, allergies (red), code status.
Tabs:
- **Overview**: problems, latest vitals, active meds, pending orders, bundle status.
- **Doctor notes**: admission note, daily progress notes (SOAP), procedure notes.
- **Nursing notes**: shift notes and assessments.
  Notes are signed with author, role and time. A signed note cannot be edited;
  it can only be corrected with an addendum attached to it.
- **Vitals**: entry form (HR, BP, RR, SpO₂, temp, GCS, pain, urine output) and a
  time chart plus table. Out-of-range values are highlighted.
- **Labs**: results grouped by date with reference ranges and H/L flags; trend
  of one test on tap.
- **Radiology**: studies with status and the written report (no images).
- **Consultations**: request (specialty, question, urgency) and the consultant's reply note.
- **Medications (MAR)**: active orders; nurse records each dose given, held or refused.
- **Orders**: the doctor creates lab, imaging, consult and medication orders.
- **Bundles**: active bundles for this patient with per-shift checklists.
- **Timeline**: everything that has happened to the patient, newest first.

### Department queues
- **Pharmacy**: new medication orders. The pharmacist sees an allergy match
  warning (simple name/class match against the patient's allergy list) and
  verifies or rejects with a reason. Only verified meds appear on the MAR.
- **Lab**: pending lab orders; enter results with values → result appears in chart.
- **Radiology**: pending imaging orders; enter report → appears in chart.
- **Consultant**: pending consult requests for their specialty; write reply.

### Movement and discharge
- Doctor (or admin) can transfer a patient to another unit/bed; the transfer
  goes on the timeline and the unit's bundles change to the new unit's set.
- Doctor writes a discharge summary, prefilled from the chart (diagnosis,
  key results, procedures, discharge meds, follow-up), then discharges. The
  patient leaves the board and stays viewable under "Discharged".

### Care bundles
- Each bundle is data, not code: an id, name, unit(s), trigger, frequency
  (per shift / daily / once), and a list of check items. Status: draft.
- Triggers: on admission to a unit, or on an event recorded in the chart
  (e.g. "central line inserted", "intubated", "urinary catheter", "sepsis flagged").
  A doctor or nurse can also start a bundle by hand.
- Nurse ticks items each shift; each tick records who and when. An item not done
  in its window shows as overdue on the board and in the chart.
- **Compliance view**: percent of bundle items done on time, by unit and by
  bundle, for the last 7 days of sample data.
- Starting bundles (names and placeholder items only, all draft; the user will
  supply final content): ER — sepsis hour-1, stroke, chest pain; ICU — VAP
  prevention, central line (CLABSI), DVT prophylaxis, stress ulcer prophylaxis;
  Ward — falls, pressure injury, catheter (CAUTI), VTE assessment.
- Where a bundle matches an ICU pathway (e.g. sepsis → septic shock pathway),
  it links to that pathway in the existing app (`../#/p/<id>`).

### Audit
- Every create, sign, verify, result, tick, transfer and discharge is written to
  an append-only audit log (who, role, when, what, which patient). Admin can view it.

### Sample data
- About 10–12 fictional patients spread over ER, ward and ICU, with a few days
  of vitals, labs, notes, orders and bundle ticks, so every screen has something
  to show on first open.

## Decided by the user

- Prototype with sample data, not for real patients.
- Scope: admission to discharge; patient data, doctor and nursing notes, vitals,
  labs, radiology, consultations, pharmacy, all staff roles; care bundles for
  ward, ICU and ER.
- Bundle details will be written by the user later.

## Claude's calls (user can override)

- Browser-only, in `hospital/` of this repo, no build step, no libraries.
- Role picker instead of passwords.
- Signed notes are immutable; corrections by addendum.
- Pharmacist verification required before a medication reaches the MAR.
- Shifts are 12 h (07:00–19:00, 19:00–07:00) for bundle windows.
- Units in sample data: ER, Medical Ward, ICU.
- Hash-based routes like the existing app (e.g. `#/unit/icu`, `#/patient/<id>/labs`).

## Left to the builder

- Exact file and module layout inside `hospital/`; storage schema and seed format.
- Styling details, reusing the look of `styles.css` where it fits.
- Normal ranges used for flags (standard adult ranges; marked as sample).
- Test approach: unit tests for the storage, orders flow, bundle-due logic and
  audit, runnable with Node's built-in test runner; a browser smoke check.
