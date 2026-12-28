# Hospital Forms Library Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin builds forms from simple fields (with optional points and score bands) and publishes frozen versions; staff fill, draft, sign, amend and print them on any patient's chart from a new Forms tab.

**Architecture:**
- Pure field logic lives in `hospital/src/domain/form-fields.js`: design checks, answer checks and scoring.
- `hospital/src/domain/forms.js` holds admin form designs and versions.
- `hospital/src/domain/form-entries.js` holds filled forms. All writes go through `db.commit` into three new state keys.
- The UI is:
  - a shared form renderer plus the chart tab and print page in `hospital/src/ui/forms.js`;
  - admin pages in `hospital/src/ui/forms-admin.js`.
- Sample forms are definitions in `hospital/src/data/sample-forms.js`, created at seed through the same domain functions.

**Tech Stack:**
- Plain ES modules, no build and no dependencies.
- Tests: `node --test` (`cd hospital && npm test`).
- Smoke test with Playwright: `node hospital/tests/e2e/smoke.mjs`, run from the repo root.

**Spec:** `docs/superpowers/specs/2027-01-01-hospital-forms-library-design.md`

## Global Constraints

**Scope**
- Only `hospital/` and `docs/` change. The root pathways app is never touched: the repo-root `index.html`, `sw.js`, `src/`, `pathways/` and `styles.css`.
- A signed form never creates orders, vitals, flags, charges or bundle ticks. Existing screens are unchanged except for:
  - the chart's tab table;
  - the nav;
  - `endVisit` (discharge deletes form drafts);
  - routes;
  - the seed.

**Storage**
- Storage version is **10**. The new state keys are `formDefs: []`, `formEntries: []` and `formFavourites: {}`. Older saved data reseeds.

**Who may do what**
- Permission `manageForms: ['admin']`. Refusals come from `assertCan` as `Not permitted: <role> cannot <action>`.
- Filling a form is refused unless the role is in the version's `roles`. The message is `Not permitted: <role> cannot fill this form`.

**Fixed lists and limits**
- `FORM_CATEGORIES`: `Assessment, Score, Order, Consent, Report, Request, Monitoring, Other`.
- `FIELD_TYPES`: `heading, text, longtext, number, yesno, choice, multi, datetime, signature`.
- `BAND_LEVELS`: `low, medium, high`.
- `FORM_LIMITS`:
  ```
  { name: 80, label: 120, help: 200, optionLabel: 80, unit: 12, text: 200, longtext: 2000,
    addendum: 1000, bandLabel: 40, fields: 60, minOptions: 2, maxOptions: 20,
    minPoints: -10, maxPoints: 20, bands: 6 }
  ```
- `DEFAULT_FILL_ROLES = ['doctor', 'nurse']`.
- `SAMPLE_NOTE = "Sample form — check against your hospital's policy before use."`

**Ids**
- Field ids (`f1`, `f2`, …) and option ids (`o1`, `o2`, …) are assigned by the domain when a field or option is first saved without one. Each is unique within its form or field and never reused or changed.
- Form ids are `db.id('form')`, entry ids `db.id('fe')` and addendum ids `db.id('fa')`.

**Audit**
- Audit summaries are fixed strings only. Patient form events carry the patient id.
  - `Form created`
  - `Form design saved`
  - `Form published`
  - `Form changes discarded`
  - `Form retired`
  - `Form restored`
  - `Form favourites changed`
  - `Form draft saved (<category>)`
  - `Form draft deleted (<category>)`
  - `Form signed (<category>)`
  - `Form addendum (<category>)`
- Form names, labels, answers, typed text, signatures, scores and bands never go in the audit.

**Answers and scoring**
- Stored answers by type:
  - text and longtext: string;
  - number: Number;
  - yesno: boolean;
  - choice: option id;
  - multi: array of option ids;
  - datetime: ISO string, to the minute;
  - signature: the object `cleanSignature` returns (from `src/domain/consent.js`).
  - headings take no answer.
- Score and band are always worked out by the app from the stored answers, never taken from input.
  - `score` is `null` when the version has no field carrying points.
  - It is also `null` while any **yesno or choice** field carrying points is unanswered.
  - A multi field counts as answered. Ticking nothing is a valid answer worth 0.
  - `band` is `null` when the score is null or the total is below every band's `from`.
- Who may see what:
  - Drafts are visible only to their author, and someone else's draft is reported exactly as `Form not found`.
  - Signed entries never change. Corrections are addenda only.
- Discharged patient: fill, draft save, sign and addendum are refused with `Patient is discharged`, via `guardActive`. Discharge (`endVisit`) deletes that patient's form drafts.
- Validation and `assertCan` run before `db.commit`. Every write goes through `db.commit`.

## Review Focus

1. **A new version published while a draft is open.** The draft keeps its version and signs on it. The chart lists the entry with its own version's name and fields. The new version is offered for new fills.
2. **A half-answered score form.** An unanswered yesno or choice with points gives score null and shows "Score incomplete", never "Low". A form with points but no bands shows the total with no band.
3. **Admin edits a field label, removes a field or reorders options after people have signed.** Old entries still show the old labels and answers from their own version. A removed field's answer still prints under its old label.
4. **Hostile input from the page.** Unknown field ids in answers are dropped. Wrong types are refused, for example a string for a number, an unknown option id, or a multi holding a non-array. A score or band in the input is ignored. A signature that fails `cleanSignature` is refused.
5. **A retired form, or a role taken off the form.** A draft of a retired form can be deleted but not signed (`This form is retired`). If a newer version no longer lists the author's role, a draft on the older version can still be signed. The check is against the draft's own version's roles.

---

### Task 1: Lists, permission and storage v10

**Files:**
- Create: `hospital/src/data/forms.js`
- Modify: `hospital/src/roles.js`, `hospital/src/db.js`, and any test or seed that pins version 9
- Test: `hospital/tests/forms-data.test.js`, `hospital/tests/roles.test.js`, `hospital/tests/db.test.js`

**Interfaces:**
- Produces from `data/forms.js`: `FORM_CATEGORIES`, `FIELD_TYPES` (array of `{ id, label }`; labels: Section heading, Short text, Long text, Number, Yes / No, Single choice, Multiple choice, Date and time, Signature), `BAND_LEVELS`, `FORM_LIMITS`, `DEFAULT_FILL_ROLES`, `SAMPLE_NOTE`. The values are exactly those in Global Constraints.
- Produces: `can('admin','manageForms')` is true; every other role is false.
- Produces: `emptyState().version === 10` with `formDefs: []`, `formEntries: []`, `formFavourites: {}`.

- [ ] **Step 1: Failing tests.**
  - The lists equal the Global Constraints values, and `FIELD_TYPES` ids are in the stated order.
  - The permission is admin only.
  - Version is 10 with the three keys. A stored v9 state is reseeded.
- [ ] **Step 2: Run** `cd hospital && npm test`. The new tests should fail.
- [ ] **Step 3: Implement** the lists, the permission and the storage keys.
- [ ] **Step 4: Run** `npm test`. Everything should pass.
- [ ] **Step 5: Commit** with the message `Add the forms lists, permission and storage v10`.

### Task 2: Field checks and scoring (pure)

**Files:**
- Create: `hospital/src/domain/form-fields.js`
- Test: `hospital/tests/form-fields.test.js`

**Interfaces:**
- Consumes: Task 1 lists; `cleanSignature` from `domain/consent.js`.
- Produces:
  - **`cleanDesign(design, { publish = false } = {})`**
    - Input: `{ name, category, roles, fields, bands }`.
    - Returns a new, trimmed, deep-copied design and assigns missing field and option ids.
    - Throws on the first problem.
    - Structural checks (always):
      - `Form name is required` and `Form name is too long (80 characters at most)`;
      - `Choose a category`;
      - roles must come from the roles list (`Unknown role`);
      - `Too many fields (60 at most)`;
      - `Unknown field type`;
      - `Field label is required`;
      - `<label>: label is too long (120 characters at most)`;
      - `<label>: help is too long (200 characters at most)`;
      - `<label>: unit is too long (12 characters at most)`;
      - number `min`, `max` and `step` must be finite numbers or null, and `step` above 0 (`<label>: step must be above 0`);
      - `<label>: too many options (20 at most)`;
      - `<label>: option label is required`;
      - `Points must be whole numbers from -10 to 20` (option points, `yesPoints` and `noPoints`; null or missing means 0);
      - `Up to 6 bands`;
      - `Band label is required`;
      - `Band label is too long (40 characters at most)`;
      - `Unknown band level`;
      - band `from` must be a whole number (`Band totals must be whole numbers`).
    - Duplicate field or option ids are refused (`Duplicate field id`).
    - Only the keys a type uses are kept: `heading` keeps `label` and `help`; `required` is forced false for `heading`.
    - Additional publish checks:
      - `Add a field before publishing` (at least one non-heading field);
      - `<label>: add 2 to 20 options`;
      - `<label>: options must have different labels`;
      - `<label>: minimum is above maximum`;
      - `Choose who may fill the form`;
      - `Bands need a field that carries points`;
      - `Bands must start at different totals`.
    - Bands are returned sorted by `from`.
  - **`carriesPoints(field)`**: true when it is a yesno with a non-zero `yesPoints` or `noPoints`, or a choice or multi with any non-zero option points.
  - **`cleanAnswers(version, answers, now, { complete = false } = {})`**
    - Returns a new answers object holding only the version's non-heading field ids.
    - Blank answers are dropped: `''`, `null` and `undefined`, plus `[]` for multi.
    - Messages:
      - text or longtext over the limit: `<label>: too long (<n> characters at most)`;
      - number not finite, outside min..max, or off step (from `min ?? 0`, with a 1e-9 tolerance): `<label>: enter a number from <min> to <max>`, with `<min>`/`<max>` shown as `any` when null; off step: `<label>: must be in steps of <step>`;
      - yesno not boolean: `<label>: answer yes or no`;
      - choice or multi id not an option of that field: `<label>: choose from the list`;
      - datetime unparseable or in the future: `<label>: enter a date and time` / `<label>: cannot be in the future` (stored as ISO truncated to the minute);
      - signature fails `cleanSignature`: `<label>: draw the signature`.
    - With `complete`, every required field must be answered (`<label> is required`). Multi counts as answered only with at least one tick when required.
  - **`scoreOf(version, answers)`**: returns `{ score, band }` as Global Constraints describes. The band is the one with the highest `from` ≤ score; the result is `{ from, label, level }` or null.

- [ ] **Step 1: Failing tests.**
  - `cleanDesign`: each exact message above, one test per message group. It assigns `f1`, `f2`, … to new fields and keeps given ids. A new option gets the next free `o<n>` after existing ones. Unused keys are dropped for each type.
  - A publish-only problem passes without `publish` and fails with it.
  - Points 20.5, 21 and −11 are refused; null points mean 0.
  - `cleanAnswers`:
    - an unknown field id is dropped;
    - number range and step edges pass and fail (min 0, max 10, step 0.5: 10 passes, 10.5 fails, 0.25 fails);
    - a string `'5'` for a number is refused;
    - choice with an unknown id is refused;
    - a multi that is not an array is refused;
    - a future datetime is refused;
    - text of 201 characters is refused;
    - a required blank field is refused only with `complete`;
    - a bad signature is refused.
  - `scoreOf`:
    - a GCS-like form (E4 V5 M6) gives 15 and band Mild;
    - a missing Verbal gives `{ score: null, band: null }`;
    - a yesno form with nothing answered gives a null score;
    - a multi-only form with nothing ticked gives 0;
    - with no points the score is null;
    - a total below the first band gives a null band;
    - a negative points option is counted.
- [ ] **Step 2–4:** run the tests and see them fail, implement, then run them again and see them pass.
- [ ] **Step 5: Commit** with the message `Add form design and answer checks and scoring`.

### Task 3: Form designs, versions and favourites (admin domain)

**Files:**
- Create: `hospital/src/domain/forms.js`
- Test: `hospital/tests/forms.test.js`

**Interfaces:**
- Consumes: Task 2 (`cleanDesign`); `assertCan`.
- Produces:
  - **`createForm(db, actor, { name, category })`**: returns the form id. It needs `manageForms` and stores a def `{ id, name, category, roles: [...DEFAULT_FILL_ROLES], sample: false, retired: false, versions: [], design: { name, category, roles, fields: [], bands: [], savedAt }, createdAt }`. Audit: `Form created`.
  - **`designOf(db, formId)`** returns a deep copy of the working design. If there is none, it returns a copy of the latest version's `{ name, category, roles, fields, bands }`. Unknown form: `Form not found`.
  - **`saveDesign(db, actor, formId, design)`** saves the result of `cleanDesign(design)` as the working copy, with `savedAt`. Audit: `Form design saved`.
  - **`publishForm(db, actor, formId, design = undefined)`** publishes in one commit. It takes `cleanDesign(design ?? designOf(...), { publish: true })` and pushes `{ n: versions.length + 1, ...design, publishedAt, by: actor.id }`. It sets the def's `name`, `category` and `roles` to the version's and `design = null`. Audit: `Form published`.
  - **`discardDesign(db, actor, formId)`** sets `design = null`. It is refused when there is no working copy (`No unpublished changes`) or no version (`This form has never been published`). Audit: `Form changes discarded`.
  - **`retireForm` / `restoreForm(db, actor, formId)`** toggle `retired`. Retiring twice gives `Form is already retired` and restoring a live form gives `Form is not retired`. Audit: `Form retired` / `Form restored`.
  - **`latestVersion(def)`** returns the last version or null. **`versionOf(db, formId, n)`** returns a copy, or throws `Form not found`.
  - **`formStatus(def)`** returns one of:
    - `Retired`, if retired;
    - `Draft only`, if there are no versions;
    - `Changes not published`, if there is a working copy;
    - `Published`, otherwise.
  - **`listForms(db)`** returns `[{ id, name, category, status, latest: n|null, sample, signedCount }]`, sorted by name with case ignored. It is readable by anyone.
  - **`offeredForms(db, actor)`** returns the forms that have a version, are not retired, and whose latest version's roles include `actor.role`. Each is `{ id, name, category, favourite }`. Favourites come first, then the order of `FORM_CATEGORIES`, then name.
  - **`toggleFavourite(db, actor, formId)`** adds or removes the form id in `formFavourites[actor.id]`. The form must be offered to the actor (`Form not found`). It returns the new favourite boolean. Audit: `Form favourites changed`, with patient id null.
  - Every admin write except `toggleFavourite` asserts `manageForms` first.

- [ ] **Step 1: Failing tests.**
  - Admin only: a nurse and a doctor are refused for create, save, publish, discard, retire and restore.
  - Flow: create → save a design with 2 fields → status `Draft only` → publish → `Published` with v1 → save again → `Changes not published`, while `designOf` returns the working copy → discard → `Published`, and `designOf` equals v1 → publish again → v2. v1 is unchanged (deep-copied, so later saves don't mutate it).
  - Publishing an empty design is refused with the exact message. Discarding a never-published form is refused.
  - Retire/restore and their double-call messages. A retired form is not in `offeredForms`.
  - `offeredForms`:
    - a nurse doesn't see a doctor-only form;
    - a favourite sorts first;
    - `toggleFavourite` on a non-offered form is refused;
    - toggling twice removes the favourite.
  - Audit rows across the flow equal the fixed strings exactly. Neither the form name nor any label appears in any audit summary.
- [ ] **Step 2–4:** run the tests and see them fail, implement, then run them again and see them pass.
- [ ] **Step 5: Commit** with the message `Add form designs, versions and favourites`.

### Task 4: Filled forms (patient domain)

**Files:**
- Create: `hospital/src/domain/form-entries.js`
- Modify: `hospital/src/domain/patients.js` (`endVisit` drops the patient's form drafts: `st.formEntries = st.formEntries.filter(e => !(e.patientId === p.id && e.status === 'draft'))`)
- Test: `hospital/tests/form-entries.test.js`

**Interfaces:**
- Consumes: Tasks 2–3; `getPatient`, `guardActive`.
- Produces:
  - **`saveFormDraft(db, actor, patientId, { entryId, formId, answers })`** returns the entry copy.
    - New draft (no `entryId`): the form must be offered to the actor and uses its latest version.
    - Existing draft: it must be the actor's own draft, on this patient, with `status === 'draft'` (`Form not found` otherwise), and it keeps its version.
    - Answers go through `cleanAnswers(version, answers, db.now())`.
    - It stores `score` and `band` from `scoreOf`.
    - Audit: `Form draft saved (<category>)`.
  - **`signForm(db, actor, patientId, { entryId, formId, answers })`** signs a new entry or the actor's own draft.
    - The role must be in that entry's version's roles. For a new entry, the form must also be offered.
    - A draft of a retired form is refused with `This form is retired`.
    - Answers go through `cleanAnswers(..., { complete: true })`.
    - Sets `status: 'signed'`, `signedAt` and `author = { id, name, role }`, with score and band.
    - Audit: `Form signed (<category>)`.
  - **`deleteFormDraft(db, actor, entryId)`** works on the actor's own draft only. Audit: `Form draft deleted (<category>)`.
  - **`addFormAddendum(db, actor, entryId, text)`**
    - Works on signed entries only (`Form not found` for a draft or an unknown id).
    - The actor's role must be in the entry's version's roles.
    - The text must not be blank (`Addendum text is required`) and is at most 1000 characters (`Addendum is too long (1000 characters at most)`).
    - It pushes `{ id, text, by, at }`.
    - Audit: `Form addendum (<category>)`.
  - **`formEntriesFor(db, actor, patientId)`** returns `{ signed: [...], drafts: [...] }`.
    - `signed` holds every signed entry for the patient, newest `signedAt` first.
    - `drafts` holds the actor's own drafts, newest `updatedAt` first.
    - Each item is a deep copy with `formName`, `category` (from its version) and `newerVersion` (true when the def's latest n is greater than the entry's version).
  - **`formEntry(db, actor, entryId)`** returns that entry copy plus `version` (the full version object). A signed entry is visible to all; a draft only to its author. Otherwise it throws `Form not found`.
  - Category in audit summaries is the entry's version's category.

- [ ] **Step 1: Failing tests.**
  - A nurse can't sign a doctor-only form. A discharged patient is refused for save, sign and addendum.
  - A draft is invisible to another doctor and can't be signed or deleted by them (`Form not found`).
  - Sign with a required field missing gives the exact message. A draft save with it missing is accepted.
  - Score: the sign stores the computed score and band. Input `score: 99, band: 'x'` is ignored.
  - Versions:
    1. Draft on v1, then admin publishes v2 with a label changed.
    2. `newerVersion` is true, and signing keeps `version: 1`.
    3. `formEntry` shows v1's label.
    4. A new fill uses v2.
  - Retired: signing a draft is refused, deleting it is allowed, and the signed entries stay listed.
  - Role removed in v2: an old v1 draft by a nurse can still be signed, and a new fill is refused.
  - Addendum: text-length edges. An addendum on a draft is refused.
  - Discharge deletes that patient's form drafts but not their signed entries, nor drafts on other patients.
  - Audit rows contain the category only. No answer, label or name appears in any summary.
- [ ] **Step 2–4:** run the tests and see them fail, implement, then run them again and see them pass.
- [ ] **Step 5: Commit** with the message `Add filled forms: drafts, signing, addenda`.

### Task 5: Chart Forms tab, form renderer and print page

**Files:**
- Create: `hospital/src/ui/forms.js`
- Modify:
  - `hospital/src/ui/chart.js`: add `forms: { label: 'Forms', render: renderForms }` to `TABS`, after `procedures`.
  - `hospital/src/ui/app.js`: add the route `/form/:id/print`.
  - `hospital/styles.css`: band chips by level, stacked fields under 600 px.
- Test: `hospital/tests/forms-ui.test.js`

**Interfaces:**
- Consumes: Tasks 2–4; `signaturePad` and `signatureSvg` from `ui/signature.js`; the `el`, `runAction` and `actionForm` patterns (`ui/dom.js`, `ui/procedures.js`).
- Produces:
  - **`formFields(version, answers, { readOnly = false, onChange } = {})`** returns `{ element, read() }`. It renders the version's fields in order:
    - heading → `h4`;
    - text → input; longtext → textarea;
    - number → `input type=number` with min, max, step and unit;
    - yesno → two radios; choice → radios;
    - multi → checkboxes;
    - datetime → `datetime-local`;
    - signature → `signaturePad`.
    - Each field has a label (with ` *` when required) and help text.
    - `read()` returns the answers object in stored shapes. An untouched signature pad is absent.
    - With `readOnly` it shows the answers as text. Unanswered fields show `—`. A signature shows as `signatureSvg`, and a multi shows its option labels joined by `, `.
    - `onChange(answers)` fires on every input. The editor preview uses it for the running total.
  - **`scoreText(version, answers)`** returns `''` when the version has no points. It returns `Score incomplete` when the score is null, `Score: <n>` when there is no band, and otherwise `Score: <n> — <band label>`. It always calls `scoreOf`.
  - **`renderForms(ctx, root, patient)`** renders the tab with three sections:
    - **Fill a form**:
      - a search input that filters by name or category, case ignored;
      - the list from `offeredForms`, grouped under category headings, favourites first, with a `★`/`☆` toggle button;
      - **Fill** opens the form in place (`actionForm`, with buttons `Save draft`, `Sign` and `Cancel`) and a live score line.
      - Discharged patients see no Fill buttons and the line `Patient is discharged`.
    - **Your drafts**: each draft has `Open` and `Delete` (with a confirm). An open draft shows `A newer version of this form exists. Signing keeps the version you started.` when `newerVersion` is true.
    - **Filled forms**: a category filter `<select>` (All plus `FORM_CATEGORIES`) and rows of name, `v<n>`, signed time, author, and a band chip with class `band-<level>` and the score text.
      - Opening a row shows the read-only fields, the score line, the author, the addenda, `Add addendum` (for permitted roles while active) and a `Print` link to `#/form/<id>/print`.
  - **`formPrintView(ctx, root, entryId)`** shows:
    - the hospital name line as on the consent print;
    - patient name, MRN and DOB;
    - the form name and `Version <n>`;
    - the read-only fields, the score line, and `Signed by <name> (<role label>) at <time>`;
    - addenda;
    - a `Print` button and `Back to chart`.
    - An unknown id gives `Form not found`. A draft gives `Not signed`.

- [ ] **Step 1: Failing tests** (fake DOM, as `procedures-ui.test.js`).
  - The tab appears for every role. A nurse sees only forms offered to nurses.
  - Search `vte` filters the list, and the star toggles a favourite to the top.
  - Fill, then Sign with a required field empty, shows the exact refusal. Fill it, and Sign adds a row with the band chip class.
  - Save draft → `Your drafts` shows it → Open → Sign. A second doctor sees no draft.
  - The live score line changes to `Score incomplete` while a yesno with points is blank.
  - A discharged patient: no Fill buttons, and signed forms are still listed and printable.
  - The print view renders the answers and the `Signed by` line. `Form not found` and `Not signed` cases.
  - No `undefined`, `null` or `NaN` text anywhere on the tab for a fresh patient or one with entries.
- [ ] **Step 2–4:** run the tests and see them fail, implement, then run them again and see them pass. The smoke test stays all ok.
- [ ] **Step 5: Commit** with the message `Add the chart Forms tab and form print page`.

### Task 6: Admin Forms pages

**Files:**
- Create: `hospital/src/ui/forms-admin.js`
- Modify:
  - `hospital/src/ui/app.js`: routes `/forms` and `/forms/:id`, plus a nav link `Forms` when `can(role,'manageForms')`, placed before `Staff`.
  - `hospital/styles.css`: editor layout.
- Test: `hospital/tests/forms-admin-ui.test.js`

**Interfaces:**
- Consumes: Task 3 functions; `formFields` and `scoreText` from Task 5; `ROLES`.
- Produces:
  - **`formsListView(ctx, root)`**
    - A non-admin sees `Not permitted`.
    - A search box over name and category.
    - A table of name, category, latest (`v<n>` or `—`), status, a `Sample` tag, signed uses, and an `Edit` link to `#/forms/<id>`.
    - A `New form` form with name and category. It creates the form and navigates to the editor.
  - **`formEditorView(ctx, root, { id })`**
    - Status line and version.
    - Name, category `<select>`, and role checkboxes.
    - The field list, where each field has:
      - a type label;
      - label, required, help, and for number: unit, min, max, step;
      - for yesno: yes and no points;
      - for choice and multi: an options table with label, points, Up, Down and Remove, plus Add option;
      - Up, Down and Remove.
    - An `Add field` `<select>` of `FIELD_TYPES` with an Add button.
    - A bands table (from, label, level, Remove, Add band), shown when any field carries points.
    - A **Preview** built with `formFields` from the working copy, with the live `scoreText`.
    - Buttons:
      - `Save design`;
      - `Publish` (asks `Publish version <n>?`);
      - `Discard changes` (asks first; shown only when the form has a version and a working copy);
      - `Retire` / `Restore`.
    - The working copy lives in a module-level `working = { formId, design, dirty }`.
      - Edits change `working.design` and redraw the editor locally, without committing.
      - The page shows `Unsaved changes` while `dirty`.
      - Navigating away and back to the same form keeps the working copy, so nothing is lost. This is the plan's way of meeting the spec's "leaving without saving asks first"; see the ruling note below.
      - `Save design` and `Publish` send `working.design` to the domain and clear `dirty`.
      - Refusals show in the page's alert, as elsewhere.
    - Unknown id: `Form not found`.
  - **Ruling for the spec's "leaving the page without saving asks first":** the app has no navigation guard to hook. The working copy is therefore kept in memory per tab and restored on return, with a visible `Unsaved changes` line, instead of a prompt. A reload loses it, as with any unsaved form in this app.

- [ ] **Step 1: Failing tests** (fake DOM).
  - The `Forms` nav link shows for admin only, and a doctor opening `#/forms` sees `Not permitted`.
  - New form → editor. Add a yesno field with yes points 1, a choice field with two options, and a band. The preview shows the fields and `Score incomplete`. Answering in the preview updates the score line.
  - `Save design` stores it, and the list status is `Draft only`. `Publish` (confirm stubbed true) gives `Published v1`.
  - Publishing with a choice that has one option shows `<label>: add 2 to 20 options`.
  - Reorder: Down on field 1 swaps it with field 2 in the preview order.
  - Retire then Restore changes the list status.
  - No `undefined`, `null` or `NaN` text in the editor for a new form and for a sample form.
- [ ] **Step 2–4:** run the tests and see them fail, implement, then run them again and see them pass.
- [ ] **Step 5: Commit** with the message `Add the admin Forms pages`.

### Task 7: Sample forms, seed, README, smoke

**Files:**
- Create: `hospital/src/data/sample-forms.js`
- Modify: `hospital/src/seed.js`, `hospital/README.md`, `hospital/tests/e2e/smoke.mjs`
- Test: `hospital/tests/seed.test.js`, `hospital/tests/forms-data.test.js`

**Interfaces:**
- Produces: `SAMPLE_FORMS`, an array of six designs (`{ name, category, roles, fields, bands }`, with no ids; the domain assigns them). The content is exactly the spec's "Sample forms" section:
  - every sample's first field is a `heading` whose help is `SAMPLE_NOTE`;
  - every field carrying points is `required: true`;
  - Sepsis screening has bands `0 Low (low)` and `2 High risk — escalate (high)`;
  - VTE risk assessment has bands `0 Low (low)` and `4 High (high)`;
  - Glasgow Coma Scale's choices carry points 1–4, 1–5 and 1–6, with bands `3 Severe (high)`, `9 Moderate (medium)` and `13 Mild (low)`;
  - DNAR is Doctor only, Transfusion monitoring Nurse only and Death notification Doctor only;
  - the DNAR and Death notification signature fields are required;
  - the transfusion numbers: temperature 30–43 °C (step 0.1), pulse 20–250 bpm (step 1), systolic 40–300 mmHg (step 1).
- Seed, through the domain functions with times relative to `db.now()`:
  - admin creates and publishes all six samples, which are then marked `sample: true` inside the same create flow (a `{ sample }` option on `createForm` used only by the seed is fine);
  - a signed Sepsis screening and a signed VTE assessment on two current ward or ICU patients;
  - a signed Glasgow Coma Scale on an ICU patient;
  - one draft VTE by `doc-1` on another patient;
  - the VTE sample gets a saved, unpublished working copy (its help line changed), so `Changes not published` shows.

- [ ] **Step 1: Failing tests.**
  - Every `SAMPLE_FORMS` entry passes `cleanDesign(..., { publish: true })`. The point values and bands are exactly as above.
  - `seed.test.js` at 07:00, 19:00 and 00:05:
    - six sample defs, all published v1 and `sample: true`;
    - the VTE status is `Changes not published`;
    - three signed entries with non-null scores and one draft;
    - every `signedAt` is at or before now;
    - every audit summary from these is from the fixed list.
- [ ] **Step 2: Run** the tests and see them fail.
- [ ] **Step 3: Implement** the samples, the seed, and a README section `Forms library` covering:
  - how admin builds and publishes a form, with versions;
  - how staff fill, draft, sign, add addenda and print;
  - scores and "Score incomplete";
  - the sample forms and their caution line;
  - that a form doesn't feed other parts of the app.

  Then add a smoke step:
  1. Log in as A9001, open `Forms`, create a form with one yesno (1 point) and one band, and publish it.
  2. Log out and log in as D1001.
  3. Open a patient's `Forms` tab, fill the new form with Yes, and sign it.
  4. Check that the signed row shows the score.

  Earlier smoke steps stay unchanged.
- [ ] **Step 4: Run** `npm test`; everything should pass. Run the smoke test 3 times; it should be all ok each time.
- [ ] **Step 5: Commit** with the message `Add sample forms, seed uses, README and smoke step`.
