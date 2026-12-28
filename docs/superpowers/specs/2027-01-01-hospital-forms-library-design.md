# Forms library — design

Status: approved in conversation (scoring option (a), "points per answer", and the suggested design).

## Why

A real hospital runs on hundreds of forms: screening tools, scores, orders, consents, reports,
requests. The prototype has a fixed set of screens, and every new form so far has needed new
code. The forms library lets admin build a form out of simple fields, and lets staff fill any
form on any patient's chart, so new forms (and the bundle details the user plans to add later)
need no programmer.

## Goals

- Admin designs forms on a Forms page: name, category, who may fill it, and an ordered list of
  fields.
- A form can carry a score: choices carry points, the form shows the total and a band.
- Publishing freezes a version. A filled form always shows the version it was filled on.
- On each chart, a Forms tab: search, favourites, fill, save as draft, sign, addenda, print.
- Six sample forms built with the same tool, marked as samples.

## Non-goals

- Formulas or calculated fields (BMI, ratios). Only points added up.
- Conditional fields (show B only if A is "Yes").
- Forms feeding other parts of the app: a signed form does not create orders, vitals, flags,
  charges or bundle ticks.
- Replacing the existing built-in screens (consent, anaesthesia record, risk assessments,
  bundles). They stay as they are.
- Copying another product's forms, names or look. The sample forms are written from public,
  general clinical knowledge.

## Anti-goals

- A filled form whose questions change after it was signed.
- Answers, form text typed by staff, or signatures in the audit log.
- Someone else's draft being visible or signable.
- A form design that can be saved in a state that breaks the chart (bad field types, choice
  fields with no options, overlapping bands).

## Approaches

- (a) Points per answer — **picked**. Each choice option (and yes/no) carries whole-number
  points; the total picks a band. Covers the score forms in the user's photos (sepsis screen,
  VTE risk, coma scale) and admin only types numbers.
- (b) No scoring. Simpler, but score forms would need adding up by hand.
- (c) Formulas. Too complex for admin and easy to get wrong; left out.

## Data

Storage version goes from 9 to **10**; older saved data reseeds (as before).

New lists in the state:

- `formDefs`: one per form.
  `{ id, name, category, roles: [roleId], sample: bool, retired: bool, versions: [Version], design: Design|null, createdAt }`
  - `Design` (the working copy admin edits; `null` when there is none):
    `{ name, category, roles, fields: [Field], bands: [Band], savedAt }`
  - `Version` (frozen): `{ n, name, category, roles, fields, bands, publishedAt, by: staffId }`.
    `n` counts from 1.
  - A form is **offered** when it has at least one version and is not retired. The latest
    version is the one offered.
- `formEntries`: one per filled form.
  `{ id, patientId, formId, version, status: 'draft'|'signed', answers: { [fieldId]: value }, score, band, author: { id, name, role }, createdAt, updatedAt, signedAt, addenda: [{ id, text, by: { id, name, role }, at }] }`
  - `score` is `null` for a form without points, and also while any field that carries points
    is unanswered (shown as "Score incomplete"), so a half-done screen never reads as Low.
    `band` is `null` whenever `score` is, or when the total is below every band.
  - Signing records the signed-in staff member and the time, as notes do. A drawn signature
    exists only where the form has a `signature` field; it is stored in `answers`. (Builder
    check — my call.)
- `formFavourites`: `{ [staffId]: [formId] }`.

### Field

`{ id, type, label, required, help, unit, min, max, step, options: [{ id, label, points }], yesPoints, noPoints }`
(only the keys a type uses).

| type | Answer stored | Rules |
|---|---|---|
| `heading` | none | Section title. Never required. |
| `text` | string, up to 200 characters | |
| `longtext` | string, up to 2000 characters | |
| `number` | number | `min`, `max`, `step` optional; `unit` optional text up to 12 characters |
| `yesno` | `true`/`false` | `yesPoints`, `noPoints` optional |
| `choice` | one option id | 2–20 options |
| `multi` | array of option ids | 2–20 options; points of every ticked option are added |
| `datetime` | ISO time, minute precision | not in the future |
| `signature` | a drawn signature | stored with the same checks as consent signatures (`cleanSignature`) |

Limits: form name 1–80 characters; field label 1–120; help text up to 200; option label 1–80;
up to 60 fields per form; points are whole numbers from −10 to 20; up to 6 bands.
Field and option ids are made by the app and never change between versions, so an answer
always finds its field.

### Bands

`{ from, label, level }`: `from` is the lowest total in the band, `label` up to 40 characters,
`level` one of `low | medium | high` (sets the colour). Bands are sorted by `from`; the band of a
total is the one with the highest `from` not above it. A total below the first band has no band.
Bands are only allowed when at least one field carries points.

### Categories

Fixed list: Assessment, Score, Order, Consent, Report, Request, Monitoring, Other.

## Who

- New permission `manageForms: ['admin']`: create, edit, publish, retire and restore forms.
- Filling: the roles listed on the form's latest version. A new form starts with Doctor and
  Nurse ticked. Any role from the role list may be ticked, admin and finance included.
- Reading signed forms: anyone who can open the chart.
- Drafts: only their author sees or signs them.
- Addenda: anyone allowed to fill that form.

## Forms page (admin) — `#/forms` and `#/forms/:id`

- Nav link "Forms" for admin.
- List: name, category, latest version, status (Draft only / Published / Changes not
  published / Retired), Sample tag, number of signed uses. Search box. "New form" button.
- Editor `#/forms/:id`:
  - Name, category, roles (checkboxes).
  - The field list in order, each with Move up / Move down / Remove, and its settings.
  - "Add field" by type.
  - Options editor for choice and multi: label and points, add, remove, reorder.
  - Bands editor (shown once a field carries points).
  - A live preview of the form as staff will see it, with the running total.
  - **Save design** stores the working copy. It checks structure (types, limits, ids) but not
    completeness, so half-built forms can be saved.
  - **Publish** checks completeness and stores a new version:
    - at least one field that is not a heading;
    - every choice and multi has 2–20 options with distinct labels;
    - min ≤ max for numbers;
    - band `from` values distinct;
    - at least one role.
    After publishing, the working copy is cleared.
  - **Discard changes** throws the working copy away (asks first).
  - **Retire** stops the form being offered; **Restore** offers it again. Signed forms stay
    readable either way.
  - Editing a published form starts a working copy from the latest version.
- Unsaved edits on the editor page are kept in the page until Save design; leaving the page
  without saving asks first.

## Forms tab on the chart — `#/patient/:id/forms`

- **Fill a form**: a search box (matches name and category) and the list of offered forms the
  signed-in role may fill. Favourites first, starred; a star toggles a favourite.
  Grouped by category.
- **Filling**: the form opens in place, built from the latest version.
  - **Save draft** keeps it private, with no completeness checks; answers given must still be
    valid (ranges, option ids, lengths).
  - **Sign** checks required fields, then stores the entry as signed with the score and band
    worked out by the app (never taken from the page).
  - **Cancel** closes the form without saving.
- **Drafts**: "Your drafts" lists your own drafts on this patient. Open one to carry on, or
  delete it (asks first). A draft stays on its version.
  - If a newer version has been published since, it shows "A newer version of this form
    exists. Signing keeps the version you started." It can still be signed.
  - A draft of a retired form can be deleted but not signed.
- **Filled forms**: every signed form on this patient, newest first: name, version, date and
  time, author, score and band (coloured by level). Filter by category.
  Opening one shows all answers, the signature, and addenda, with **Add addendum** (up to 1000
  characters) and **Print**.
- Corrections are by addendum only; a signed form never changes.
- Discharged patients: the tab still lists and prints signed forms; filling, saving drafts,
  signing and addenda are refused ("Patient is discharged"), as for notes. Discharge deletes the
  patient's form drafts in the same step, as it does note drafts. (Builder check — my call.)
- On a phone the form fields stack one per row.

## Print — `#/form/:entryId/print`

Hospital name line, patient name, MRN and date of birth, form name and version, every field
with its answer (headings as section titles; unanswered fields shown as "—"), score and band,
author and signed time (drawn signatures appear as their fields' answers), then addenda. Only signed forms print; a draft's
print link shows "Not signed".

## Audit

Fixed summaries only. Form names are typed by admin, so they do not go in. The category, from
the fixed list, does:

- `Form created`, `Form design saved`, `Form published`, `Form changes discarded`,
  `Form retired`, `Form restored`
- `Form favourites changed`
- `Form draft saved (<category>)`, `Form draft deleted (<category>)`,
  `Form signed (<category>)`, `Form addendum (<category>)`

Patient form events carry the patient id, as all patient events do. Answers, typed text,
signatures, scores and bands never go in the audit.

## Sample forms

Seeded as published version 1, marked Sample, filled by Doctor and Nurse unless noted. Every
field that carries points in a sample is required. Each one
has a help line at the top: "Sample form — check against your hospital's policy before use."

1. **Sepsis screening** (Score): three yes/no fields, 1 point each:
   - respiratory rate 22 or more;
   - new confusion or altered mental state;
   - systolic blood pressure 100 or less.

   Plus "Suspected source of infection" (choice) and a note. Bands: 0 Low (low),
   2 High risk — escalate (high).
2. **VTE risk assessment** (Score). Yes/no risk factors, with points:
   - active cancer 3;
   - previous VTE 3;
   - reduced mobility 3;
   - known thrombophilia 3;
   - recent trauma or surgery 2;
   - age 70 or over 1;
   - heart or respiratory failure 1;
   - acute MI or stroke 1;
   - acute infection or rheumatological disorder 1;
   - obesity 1;
   - hormonal treatment 1.

   Then a bleeding-risk yes/no and a "Prophylaxis plan" choice. Bands: 0 Low (low),
   4 High (high).
3. **Glasgow Coma Scale** (Score): Eye 1–4, Verbal 1–5, Motor 1–6 as choices carrying those
   points, plus the time assessed. Bands: 3 Severe (high), 9 Moderate (medium), 13 Mild (low).
4. **Do not attempt resuscitation order** (Order), Doctor only:
   - decision (choice);
   - reason (long text);
   - discussed with patient (yes/no);
   - discussed with family (yes/no);
   - review date;
   - doctor's signature (required).
5. **Blood transfusion monitoring** (Monitoring), Nurse only:
   - unit number (text);
   - time started;
   - temperature, pulse, BP systolic (numbers with units and ranges);
   - reaction seen (yes/no);
   - action taken (long text).
6. **Death notification** (Report), Doctor only:
   - time of death;
   - certified by (text);
   - next of kin informed (yes/no);
   - coroner or police referral (yes/no);
   - signature (required).

Seed uses: a signed sepsis screen and a signed VTE assessment on two current ward or ICU
patients, a signed coma scale on an ICU patient, and one draft by Dr. Aldous Quill (D1001).
One sample form also has an unpublished working copy, so the "Changes not published" status
shows.

## Docs

The README gets a "Forms library" section: how admin builds and publishes a form, how staff
fill one, versions, drafts, and the sample forms. The smoke test gets a step:
1. Admin publishes a small form.
2. A doctor fills and signs it on a patient.
3. The signed form shows its score and band.

## Left to the builder

- Layout of the editor and the tab, within the app's existing style and `actionForm` pattern.
- Exact help text and empty-state wording.
- How the preview and editor keep unsaved state (module-level working copy is fine).
- Seed choice of which patients get which forms.
