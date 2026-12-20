# Hospital System Prototype Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A browser-only, clickable hospital record prototype in `hospital/` that follows sample patients from admission to discharge across ER, Medical Ward and ICU, with role-based work for every staff type, department order queues and per-unit care bundles.

**Architecture:** Plain ES modules, no build, no libraries. A domain layer (`hospital/src/domain/*.js`) holds all rules as functions over one state object managed by `createDb` (`hospital/src/db.js`), which persists to `localStorage` and writes an append-only audit entry for every change. The UI layer (`hospital/src/ui/*.js`) renders from hash routes and calls domain functions only; it never edits state directly.

**Tech Stack:** HTML, CSS, JavaScript ES modules; Node's built-in test runner (`node --test`) for domain tests; the pre-installed Playwright + Chromium for one browser smoke test; `python3 -m http.server` to serve locally.

**Spec:** `docs/superpowers/specs/2026-12-20-hospital-system-prototype-design.md`

## Global Constraints

- Everything new lives under `hospital/`. Do not modify any existing file outside it (`index.html`, `sw.js`, `src/`, `pathways/`, `styles.css`).
- No build step, no npm dependencies. `hospital/package.json` exists only for `"type": "module"` and the test script.
- The hospital app registers no service worker.
- Permanent banner text on every screen: `Prototype — sample data only, not for clinical use`.
- Every bundle definition has `status: "draft"`; the UI shows a "Draft" tag on each bundle.
- Shifts: day 07:00–19:00, night 19:00–07:00, in the browser's local time.
- Units: `er` (ER), `ward` (Medical Ward), `icu` (ICU).
- Roles: `doctor`, `nurse`, `pharmacist`, `lab`, `radiology`, `consultant`, `admin`.
- Signed notes are never edited; corrections are addenda (`parentId` set).
- A medication order reaches the MAR only after pharmacist verification.
- Pathway links from bundles use `../#/p/<pathwayId>`.
- localStorage key: `hospital-prototype:v1`.
- Hash routes (as in the existing app): `#/`, `#/unit/<er|ward|icu|discharged>`, `#/patient/<id>/<tab>`, `#/queue/<pharmacy|lab|radiology|consult>`, `#/admit`, `#/compliance`, `#/audit`.
- Text inserted into the page goes through `textContent` (no `innerHTML` with data).

## Review Focus

1. **Stored data is corrupt, from an older version, or storage is full/blocked** → app reseeds on unreadable data and keeps working in memory with a visible warning when saving fails. Test in Task 1.
2. **Night shift across midnight** (an action at 02:00 belongs to the shift that started 19:00 the previous day) → correct bundle window. Test in Task 2.
3. **Transfer mid-shift** → old unit's bundles end, ticks already made are kept, new unit's admission bundles start; compliance attributes each window to the unit the patient was in at window start. Tests in Tasks 6 and 7.
4. **Allergy matching** across case, spaces and drug class (allergy "Penicillin", order "Piperacillin-tazobactam") → warning shown. Test in Task 5.
5. **Any clinical action on a discharged patient, or by a role without permission** → refused with a clear error, nothing written. Tests in Tasks 1 and 3.

---

## File Structure

```
hospital/
  index.html            shell: banner, top bar, <main id="app">
  styles.css
  package.json          {"type":"module","scripts":{"test":"node --test tests/"}}
  README.md             how to open, reset, edit bundles
  src/
    db.js               createDb: state, persistence, ids, audit, reset
    roles.js            ROLES, STAFF, can(role, action), assertCan
    time.js             shiftWindow, dayWindow, fmt helpers
    domain/
      patients.js       admit, transfer, discharge, unitAt, listUnit, guardActive
      notes.js          addNote, addAddendum, notesFor
      vitals.js         VITAL_RANGES, flagVitals, recordVitals, vitalsFor
      catalog.js        LAB_PANELS (tests + ranges), IMAGING_STUDIES, SPECIALTIES
      orders.js         createOrder, queue, resultLab, reportImaging, replyConsult, ordersFor
      pharmacy.js       allergyMatch, verifyMed, rejectMed, discontinueMed, recordDose, marFor
      bundles.js        activation, events, ticks, bundleStatus
      compliance.js     compliance(db, now, days)
      summary.js        patientAlerts, buildDischargeSummary
    data/
      bundles.js        BUNDLES, EVENT_TYPES (user edits this later)
    seed.js             buildSeed(now) → state
    ui/
      dom.js            el(), clear(), formatting
      app.js            boot, router, top bar, role picker, reset
      board.js          unit board
      chart.js          patient header, tab bar, overview, timeline
      chart-notes.js    doctor/nursing notes, addenda
      chart-clinical.js vitals (+svg chart), labs, radiology, consultations
      chart-meds.js     orders tab, MAR tab
      chart-bundles.js  bundles tab, events
      svgchart.js       lineChart(series, opts) → SVGElement
      queues.js         pharmacy, lab, radiology, consult queues
      admin.js          admit form, transfer, discharge, compliance, audit
  tests/
    *.test.js           node --test
    e2e/smoke.mjs       Playwright smoke
```

---

### Task 1: Database core and roles

**Files:**
- Create: `hospital/package.json`, `hospital/src/db.js`, `hospital/src/roles.js`
- Test: `hospital/tests/db.test.js`, `hospital/tests/roles.test.js`

**Interfaces:**
- Produces:
  - `createDb({ storage, now, seed }) → db` where `storage` is a localStorage-like object (or null), `now: () => Date`, `seed: (now: Date) => State`.
  - `db.state` — the live `State` object: `{ version: 1, seq: number, patients: [], notes: [], vitals: [], orders: [], doses: [], bundleInstances: [], ticks: [], events: [], audit: [] }`.
  - `db.now() → Date`
  - `db.id(prefix: string) → string` — e.g. `"p-12"`, increments `state.seq`.
  - `db.commit(actor, action: string, patientId: string|null, summary: string, mutate: (state) => T) → T` — runs `mutate`, appends `{ id, at: ISO, actor: {name, role}, action, patientId, summary }` to `state.audit`, saves. If `mutate` throws, state is unchanged (mutate works on a `structuredClone`, swapped in on success).
  - `db.reset()` — replaces state with `seed(now())`, saves.
  - `db.saveError: string|null` — set when the last save threw.
  - `ROLES` (array of `{id, label}` in the order of Global Constraints), `STAFF` (array of `{id, name, role, specialty?}` — one per role, plus three consultants: Cardiology, Nephrology, Infectious Diseases), `can(role, action) → boolean`, `assertCan(actor, action)` throws `Error("Not permitted: <role> cannot <action>")`.
  - Permission matrix (action → roles): `admit`, `transfer` → admin, doctor; `discharge`, `doctorNote`, `order` → doctor; `nursingNote`, `giveDose` → nurse; `vitals`, `tickBundle`, `bundleEvent` → nurse, doctor; `verifyMed` → pharmacist; `resultLab` → lab; `reportImaging` → radiology; `replyConsult` → consultant; `viewAudit` → admin.

- [ ] **Step 1: Write failing tests**

```js
// db.test.js
test('loads seed when storage empty, and saves it', ...)            // storage.getItem → null ⇒ state equals seed; setItem called with key 'hospital-prototype:v1'
test('reseeds when stored JSON is corrupt or version differs', ...)  // '{bad' and '{"version":0}' both ⇒ seed state
test('commit appends audit entry with actor, action, patientId', ...)
test('commit leaves state untouched when mutate throws', ...)        // audit length and data unchanged
test('save failure keeps state in memory and sets saveError', ...)   // setItem throws QuotaExceededError ⇒ db.state updated, db.saveError non-null
test('id() yields unique prefixed ids', ...)                         // 'p-1','p-2'
// roles.test.js
test('can() follows the matrix', ...)  // can('nurse','order') === false; can('pharmacist','verifyMed') === true
test('assertCan throws for a forbidden action', ...) // message 'Not permitted: nurse cannot order'
```

- [ ] **Step 2: Run** `cd hospital && npm test` — Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** `db.js` and `roles.js` per Interfaces.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `git add hospital && git commit -m "hospital: db core with audit and roles"`

---

### Task 2: Time helpers and patients (admit, transfer, discharge)

**Files:**
- Create: `hospital/src/time.js`, `hospital/src/domain/patients.js`
- Test: `hospital/tests/time.test.js`, `hospital/tests/patients.test.js`

**Interfaces:**
- Consumes: `createDb`, `assertCan`.
- Produces:
  - `shiftWindow(t: Date) → { start: Date, end: Date, label: 'Day'|'Night' }`; `dayWindow(t) → {start,end}` (07:00 to next 07:00); `windowsBetween(kind: 'shift'|'daily', from: Date, to: Date) → Array<{start,end}>` (windows whose start is ≥ the window containing `from` and whose end ≤ `to`).
  - Patient shape: `{ id, mrn, name, sex, dob, allergies: string[], problems: string[], codeStatus, diagnosis, attending, admittedAt, dischargedAt: null|ISO, stays: [{ unit, bed, from: ISO, to: ISO|null }] }`.
  - `admitPatient(db, actor, input) → Patient` (input: name, sex, dob, allergies, diagnosis, attending, unit, bed, codeStatus); action `admit`. MRN format `MRN` + 6 digits from seq.
  - `transferPatient(db, actor, patientId, { unit, bed }) → Patient`; closes current stay, opens new one; action `transfer`.
  - `dischargePatient(db, actor, patientId, summaryText) → Patient`; adds a doctor note of type `discharge` (via Task 3's note shape: push directly inside the same commit), closes stay, sets `dischargedAt`; action `discharge`.
  - `currentStay(patient) → stay|null`, `unitAt(patient, t: Date) → unit|null`, `listUnit(db, unit) → Patient[]` (active patients in unit, sorted by bed; `'discharged'` lists discharged), `getPatient(db, id) → Patient` (throws `Error('Unknown patient')`), `guardActive(patient)` throws `Error('Patient is discharged')`.
  - Bed must be free in that unit, else throw `Error('Bed <bed> in <unit> is occupied')`.

- [ ] **Step 1: Write failing tests**

```js
test('shiftWindow at 02:00 is the night shift that began 19:00 the day before', () => {
  const w = shiftWindow(new Date(2026, 11, 21, 2, 0));
  assert.deepEqual([w.start, w.end, w.label], [new Date(2026,11,20,19), new Date(2026,11,21,7), 'Night']);
});
test('shiftWindow at 07:00 exactly is Day 07–19', ...)
test('windowsBetween shift from 10:00 to next-day 08:00 gives Day, Night', ...)
test('admit creates stay, MRN and audit entry', ...)
test('admit into occupied bed throws', ...)
test('transfer closes old stay and opens new; unitAt before/after', ...)
test('discharge sets dischargedAt, closes stay, adds discharge note; listUnit("discharged") includes it', ...)
test('transfer of a discharged patient throws "Patient is discharged"', ...)
test('nurse cannot admit', ...)
```

- [ ] **Step 2: Run** `npm test` — Expected: FAIL.
- [ ] **Step 3: Implement** `time.js` and `patients.js`.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "hospital: shifts and patient admit/transfer/discharge"`

---

### Task 3: Notes and vitals

**Files:**
- Create: `hospital/src/domain/notes.js`, `hospital/src/domain/vitals.js`
- Test: `hospital/tests/notes.test.js`, `hospital/tests/vitals.test.js`

**Interfaces:**
- Consumes: `getPatient`, `guardActive`, `db.commit`, `assertCan`.
- Produces:
  - Note: `{ id, patientId, kind: 'doctor'|'nursing', type: 'admission'|'progress'|'procedure'|'shift'|'assessment'|'discharge'|'addendum', text, author: {name, role}, signedAt: ISO, parentId: null|string }`.
  - `addNote(db, actor, patientId, { kind, type, text }) → Note` — signed on save; `kind:'doctor'` needs `doctorNote`, `kind:'nursing'` needs `nursingNote`; empty text throws `Error('Note text is required')`.
  - `addAddendum(db, actor, noteId, text) → Note` — same kind as parent, `type:'addendum'`; author's role must be allowed that kind.
  - `notesFor(db, patientId, kind) → Note[]` top-level notes newest first, each with `addenda: Note[]` oldest first (returned copies, not state).
  - No function updates or deletes a note.
  - `VITAL_RANGES = { hr:[60,100], sbp:[90,140], dbp:[60,90], rr:[12,20], spo2:[94,100], temp:[36.0,38.0], gcs:[15,15], pain:[0,3], uo:[30,null] }` (uo = mL/h; null = no upper bound).
  - `flagVitals(v) → { [field]: 'H'|'L' }` only for present, out-of-range fields.
  - `recordVitals(db, actor, patientId, v) → VitalSet` (`{ id, patientId, at, by, hr, sbp, dbp, rr, spo2, temp, gcs, pain, uo }`); needs `vitals`; at least one numeric field, all numbers finite, else throw `Error('Enter at least one valid vital sign')`.
  - `vitalsFor(db, patientId) → VitalSet[]` oldest first.

- [ ] **Step 1: Write failing tests**

```js
test('addNote signs with author and time', ...)
test('addAddendum links to parent and notesFor nests it', ...)
test('nurse cannot write a doctor note', ...)
test('notes module exports no update or delete', () => {
  assert.deepEqual(Object.keys(notes).sort(), ['addAddendum','addNote','notesFor']);
});
test('flagVitals: hr 120 → H, spo2 89 → L, uo 10 → L, normal fields absent', ...)
test('recordVitals rejects empty and NaN input', ...)
test('recordVitals on discharged patient throws "Patient is discharged" and writes no audit', ...)
```

- [ ] **Step 2: Run** `npm test` — FAIL. **Step 3:** implement. **Step 4:** `npm test` — PASS.
- [ ] **Step 5: Commit** `git commit -m "hospital: signed notes with addenda, vitals with flags"`

---

### Task 4: Orders, labs, imaging, consultations, queues

**Files:**
- Create: `hospital/src/domain/catalog.js`, `hospital/src/domain/orders.js`
- Test: `hospital/tests/orders.test.js`

**Interfaces:**
- Consumes: Task 1–3 helpers.
- Produces:
  - `LAB_PANELS`: `{ CBC: [{code:'hb', name:'Haemoglobin', unit:'g/dL', low:12, high:17}, {code:'wbc', name:'WBC', unit:'×10⁹/L', low:4, high:11}, {code:'plt', name:'Platelets', unit:'×10⁹/L', low:150, high:400}], BMP: [na 135–145 mmol/L, k 3.5–5.0 mmol/L, cr 60–110 µmol/L, urea 2.5–7.8 mmol/L, glu 4.0–7.8 mmol/L], LACTATE: [lac 0.5–2.0 mmol/L], TROPONIN: [trop 0–14 ng/L], CRP: [crp 0–5 mg/L], COAG: [inr 0.8–1.2, aptt 25–35 s], ABG: [ph 7.35–7.45, pco2 4.7–6.0 kPa, po2 10–13 kPa, hco3 22–26 mmol/L] }` — labelled "sample ranges" in the UI.
  - `IMAGING_STUDIES = ['Chest X-ray','CT head','CT chest','CT abdomen/pelvis','Ultrasound abdomen','Echocardiogram','Doppler lower limbs']`; `SPECIALTIES = ['Cardiology','Nephrology','Infectious Diseases']`.
  - Order: `{ id, patientId, type: 'lab'|'imaging'|'consult'|'med', status, orderedAt, orderedBy, urgency: 'routine'|'urgent'|'stat', details, result: null|object, resultedAt, resultedBy }`.
    - lab: `details {panel}`; status `ordered → resulted`; `result {values:[{code,name,unit,value,low,high,flag:'H'|'L'|null}]}`.
    - imaging: `details {study, indication}`; `ordered → reported`; `result {report}`.
    - consult: `details {specialty, question}`; `requested → replied`; `result {reply}`.
    - med: `details {drug, dose, route, frequency, indication}`; `pending → verified|rejected`, `verified → discontinued` (Task 5 owns these transitions).
  - `createOrder(db, actor, patientId, { type, urgency, details }) → Order` — needs `order`; validates panel/study/specialty against catalog and required med fields.
  - `resultLab(db, actor, orderId, values: {[code]: number}) → Order` — needs `resultLab`; flags computed from panel ranges; all panel codes required.
  - `reportImaging(db, actor, orderId, report)`, `replyConsult(db, actor, orderId, reply)` — consultant's `specialty` must match the order's.
  - Status-changing a non-open order throws `Error('Order is already <status>')`.
  - `queue(db, dept, actor?) → Order[]` for `'pharmacy'` (med pending), `'lab'`, `'radiology'`, `'consult'` (filtered to `actor.specialty` when given); open orders of active patients, stat then urgent then routine, oldest first.
  - `ordersFor(db, patientId, type?) → Order[]` newest first.

- [ ] **Step 1: Write failing tests**

```js
test('lab order appears in lab queue and leaves it once resulted', ...)
test('resultLab flags K 6.1 as H and Hb 9 as L', ...)
test('resultLab with a missing panel value throws', ...)
test('queue orders stat before routine', ...)
test('cardiology consultant sees only cardiology consults; nephrologist cannot reply to it', ...)
test('resulting twice throws "Order is already resulted"', ...)
test('nurse cannot create an order', ...)
```

- [ ] **Steps 2–4:** run FAIL, implement, run PASS.
- [ ] **Step 5: Commit** `git commit -m "hospital: orders, lab/imaging/consult results, department queues"`

---

### Task 5: Pharmacy and MAR

**Files:**
- Create: `hospital/src/domain/pharmacy.js`
- Test: `hospital/tests/pharmacy.test.js`

**Interfaces:**
- Consumes: Task 4 order shape.
- Produces:
  - `DRUG_CLASSES = { penicillin: ['penicillin','amoxicillin','ampicillin','co-amoxiclav','piperacillin','flucloxacillin'], cephalosporin: ['ceftriaxone','cefazolin','cefuroxime','cefepime'], sulfonamide: ['sulfamethoxazole','co-trimoxazole'], nsaid: ['ibuprofen','diclofenac','naproxen','ketorolac','aspirin'], opioid: ['morphine','codeine','fentanyl','oxycodone'] }`.
  - `allergyMatch(drug: string, allergies: string[]) → string|null` — normalise both sides (lower-case, trim, collapse spaces/hyphens). Match if the drug name contains an allergy word, or the allergy names a class (class key or any member) and the drug contains any member of that class. Returns the allergy text that matched.
  - `verifyMed(db, actor, orderId)`, `rejectMed(db, actor, orderId, reason)` — needs `verifyMed`; reject requires a reason.
  - `discontinueMed(db, actor, orderId)` — needs `order`.
  - Dose: `{ id, orderId, patientId, at, by, outcome: 'given'|'held'|'refused', note }`.
  - `recordDose(db, actor, orderId, { outcome, note }) → Dose` — needs `giveDose`; order must be `verified`, else `Error('Medication is not verified')`; `held`/`refused` require a note.
  - `marFor(db, patientId) → Array<{ order, doses: Dose[] }>` for verified orders (discontinued shown with their past doses).

- [ ] **Step 1: Write failing tests**

```js
test('allergyMatch: "Penicillin" vs "Piperacillin-tazobactam" → "Penicillin"', ...)
test('allergyMatch: " NSAIDs " vs "Ibuprofen 400 mg" → " NSAIDs "', ...)  // allergy 'NSAIDs' normalises to class nsaid
test('allergyMatch: no allergy → null; "Latex" vs "Paracetamol" → null', ...)
test('dose on a pending med throws "Medication is not verified"', ...)
test('verified med appears in marFor; rejected does not', ...)
test('held dose without note throws', ...)
```

- [ ] **Steps 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `git commit -m "hospital: pharmacy verification with allergy check, MAR"`

---

### Task 6: Care bundles

**Files:**
- Create: `hospital/src/data/bundles.js`, `hospital/src/domain/bundles.js`
- Modify: `hospital/src/domain/patients.js` (admit and transfer call `onUnitChange`; discharge calls `endAllBundles`)
- Test: `hospital/tests/bundles.test.js`

**Interfaces:**
- Produces:
  - `EVENT_TYPES = [{id:'sepsis', label:'Sepsis suspected'}, {id:'stroke', label:'Stroke alert'}, {id:'chest_pain', label:'Chest pain pathway'}, {id:'intubated', label:'Intubated / ventilated'}, {id:'central_line', label:'Central line in place'}, {id:'urinary_catheter', label:'Urinary catheter in place'}]`.
  - `BUNDLES`: array of `{ id, name, units: Unit[], trigger: 'admission'|{event: string}, frequency: 'shift'|'daily'|'once', dueMinutes?: number, pathway?: string, status: 'draft', items: [{id, text}] }`. Contents (items are placeholders — "Item 1 (to be defined)", etc., 3 per bundle, except where listed):
    - ER: `sepsis-hour1` (event sepsis, once, 60 min, pathway `septic-shock-resuscitation`; items: lactate, blood cultures before antibiotics, broad-spectrum antibiotics, 30 mL/kg crystalloid if hypotensive or lactate ≥4, vasopressors if hypotensive after fluids), `stroke` (event stroke, once, 60), `chest-pain` (event chest_pain, once, 10).
    - ICU: `vap` (event intubated, shift), `clabsi` (event central_line, shift), `dvt-prophylaxis` (admission, daily), `stress-ulcer` (admission, daily).
    - Ward: `falls` (admission, shift), `pressure-injury` (admission, shift), `cauti` (event urinary_catheter, daily; units ward and icu), `vte-assessment` (admission, once, 1440).
  - Instance: `{ id, patientId, bundleId, startedAt, endedAt: null|ISO, endedReason?: string }`. Tick: `{ id, instanceId, itemId, at, by, windowStart: ISO }`. Event: `{ id, patientId, type, at, by, endedAt: null|ISO }`.
  - `onUnitChange(state, patient, now, actor)` — called inside the admit/transfer commit: ends active instances whose bundle `units` exclude the new unit (`endedReason:'transfer'`), starts `admission`-trigger bundles for the new unit not already active, and starts event-trigger bundles for the new unit whose event is still active.
  - `startEvent(db, actor, patientId, type)` / `endEvent(db, actor, eventId)` — need `bundleEvent`; starting activates matching bundles for the current unit; ending ends instances started by that event type.
  - `startBundle(db, actor, patientId, bundleId)` (manual) / `endBundle(db, actor, instanceId)` — need `bundleEvent`.
  - `endAllBundles(state, patientId, now)`.
  - `windowFor(bundle, instance, t) → {start, end}` — shift → `shiftWindow(t)`; daily → `dayWindow(t)`; once → `[startedAt, startedAt + dueMinutes]`.
  - `tickItem(db, actor, instanceId, itemId) → Tick` — needs `tickBundle`; instance must be active; ticking an item already done in the current window throws `Error('Already done this window')`.
  - `bundleStatus(db, patientId, now) → Array<{ instance, bundle, window, items: [{ item, done: Tick|null, state: 'done'|'due'|'overdue' }] }>` for active instances. `overdue`: for once-bundles, now > window end and not done; for shift/daily, not done in the current window and the previous window (if the instance was active at its start) also has no tick for that item.

- [ ] **Step 1: Write failing tests**

```js
test('every bundle is draft and has ≥1 item; every event trigger is a known EVENT_TYPE', ...)
test('admit to ICU starts dvt-prophylaxis and stress-ulcer only', ...)
test('startEvent intubated in ICU starts vap; endEvent ends it', ...)
test('sepsis-hour1 item is overdue 61 minutes after start if not ticked', ...)
test('shift item ticked at 18:00 is due again at 19:30', ...)
test('shift item not ticked last shift nor this one is overdue', ...)
test('transfer ICU→ward mid-shift ends vap/dvt/stress-ulcer (reason transfer), keeps ticks, starts falls/pressure-injury/vte; cauti continues if catheter event active', ...)
test('discharge ends all instances', ...)
test('ticking twice in one window throws', ...)
```

- [ ] **Steps 2–4:** FAIL, implement, PASS (re-run all suites: patients tests must stay green).
- [ ] **Step 5: Commit** `git commit -m "hospital: per-unit care bundles with triggers, ticks and overdue state"`

---

### Task 7: Compliance, alerts and discharge summary

**Files:**
- Create: `hospital/src/domain/compliance.js`, `hospital/src/domain/summary.js`
- Test: `hospital/tests/compliance.test.js`, `hospital/tests/summary.test.js`

**Interfaces:**
- Produces:
  - `compliance(db, now, days = 7) → { rows: Array<{ unit, bundleId, bundleName, done, total, pct: number|null }>, byUnit: Array<{ unit, done, total, pct }> }`. Counts, for each active-or-ended instance, each fully elapsed window (once: the single window) overlapping `[now − days, now]` while the instance was active: `total += items.length`, `done +=` items ticked in that window. Unit = `unitAt(patient, window.start)`. `pct` = round(100·done/total) or null when total 0.
  - `patientAlerts(db, patient, now) → { abnormalLabs: number, overdueBundles: number, pendingOrders: number, allergies: number }` — abnormal = flagged values in the latest result of each lab panel; overdue = count of `overdue` items; pending = open orders of any type.
  - `buildDischargeSummary(db, patientId) → string` — plain text with headings: `Diagnosis`, `Admission`, `Units`, `Key results` (latest flagged lab values), `Imaging` (study: first line of report), `Consultations`, `Discharge medications` (verified, not discontinued), `Follow-up` (empty line for the doctor).

- [ ] **Step 1: Write failing tests**

```js
test('compliance: 2 items, one ticked in a completed shift → 50%', ...)
test('compliance ignores the current, unfinished window', ...)
test('compliance attributes windows by unit at window start after a transfer', ...)
test('patientAlerts counts flagged latest labs, overdue items, open orders', ...)
test('buildDischargeSummary lists verified active meds and excludes discontinued', ...)
```

- [ ] **Steps 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `git commit -m "hospital: bundle compliance, board alerts, discharge summary"`

---

### Task 8: Sample data

**Files:**
- Create: `hospital/src/seed.js`
- Test: `hospital/tests/seed.test.js`

**Interfaces:**
- Consumes: every domain function.
- Produces: `buildSeed(now: Date) → State`. Builds state by running domain functions against an in-memory `createDb` whose clock is moved forward step by step (start 4 days before `now`), so audit, timeline and bundle ticks are consistent. Content: 3 ER patients (one with sepsis event, one chest pain), 4 ward patients (one with urinary catheter), 4 ICU patients (two intubated, three with central lines), 1 discharged patient who went ER → ICU → ward. All names clearly fictional. Each active patient has: admission note, ≥1 progress note, ≥1 nursing note, vitals every 4 h, ≥1 resulted lab panel, at least one pending order across the census for every queue, mostly-ticked bundles with a few gaps so the compliance view and overdue chips have something to show. At least one patient has a penicillin allergy and a pending piperacillin-tazobactam order (to show the pharmacy warning).

- [ ] **Step 1: Write failing tests**

```js
test('seed: 11 active patients (er 3, ward 4, icu 4) and 1 discharged', ...)
test('seed: every queue (pharmacy, lab, radiology, consult) is non-empty', ...)
test('seed: some bundle item is overdue at now, and compliance pct is between 50 and 99 for each unit', ...)
test('seed: is deterministic for a fixed now (JSON equal across two calls)', ...)
test('seed: audit has an entry for every patient admission', ...)
```

- [ ] **Steps 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `git commit -m "hospital: deterministic sample patients"`

---

### Task 9: App shell, role picker and unit board

**Files:**
- Create: `hospital/index.html`, `hospital/styles.css`, `hospital/src/ui/dom.js`, `hospital/src/ui/app.js`, `hospital/src/ui/board.js`
- Create: `hospital/tests/e2e/smoke.mjs` (first checks only)

**Interfaces:**
- Consumes: `createDb`, `buildSeed`, `ROLES`, `STAFF`, `can`, `listUnit`, `patientAlerts`.
- Produces:
  - `el(tag, { cls, text, attrs, on }, ...children) → HTMLElement` (same style as root `src/ui.js`).
  - `app.js` exports nothing; module-level `ctx = { db, actor }` passed to views as `view(ctx, root, params)`. Current actor stored in `sessionStorage` key `hospital-prototype:actor` (staff id).
  - Top bar: app name, unit links (ER, Ward, ICU, Discharged), queue links shown by role (pharmacist → Pharmacy; lab → Lab; radiology → Radiology; consultant → Consults), Compliance, Audit (admin), current staff name + role + "Switch role", "Reset demo data" (confirm dialog).
  - Banner (Global Constraints text) fixed at the top. When `db.saveError` is set, a second line: "Changes could not be saved on this device and will be lost when the page closes."
  - Any domain `Error` thrown by an action is shown in an inline `role="alert"` message near the form; no stack traces.
  - Board: table columns Bed, Name, Age/Sex, MRN, Diagnosis, Day, Attending, Alerts (chips: allergy, abnormal labs, overdue bundles, pending orders). Row links to `#/patient/<id>/overview`. Admin/doctor see "+ Admit patient" (`#/admit`). Discharged view lists discharge date instead of Day.
  - Responsive: table becomes stacked cards under 700 px width.

- [ ] **Step 1: Write the smoke test** (Playwright, serves `hospital/` parent via `python3 -m http.server 8765` started from the script; asserts: banner text present; role picker lists 9 staff; picking the nurse shows the ICU board with 4 rows; "Reset demo data" restores state after an admit).
- [ ] **Step 2: Run** `node hospital/tests/e2e/smoke.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** shell, router, role picker, board.
- [ ] **Step 4: Run** smoke — PASS; `npm test` still PASS.
- [ ] **Step 5: Commit** `git commit -m "hospital: app shell, roles, unit board"`

---

### Task 10: Patient chart — header, overview, notes, clinical tabs, timeline

**Files:**
- Create: `hospital/src/ui/chart.js`, `hospital/src/ui/chart-notes.js`, `hospital/src/ui/chart-clinical.js`, `hospital/src/ui/svgchart.js`
- Modify: `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- Consumes: notes, vitals, orders, catalog, bundles (`bundleStatus`), summary, audit.
- Produces:
  - Tabs in order: `overview, doctor-notes, nursing-notes, vitals, labs, radiology, consults, meds, orders, bundles, timeline` (meds/orders/bundles bodies come from Task 11; until then they render "Coming next").
  - Header: name, age/sex, MRN, unit + bed, day of stay, allergies in red (or "No known allergies"), code status.
  - Notes tabs: list with author, role, time, "Add addendum" per note; new-note form shown only if `can(role, kind)`; note-type select per kind.
  - Vitals: entry form (if `can(role,'vitals')`), `lineChart` of HR, SBP, RR, SpO₂ over time (one small chart per measure), table newest first with H/L cells highlighted.
  - `lineChart(points: Array<{t: Date, v: number}>, { label, low, high, width=320, height=120 }) → SVGSVGElement` — normal band shaded, out-of-range points marked.
  - Labs: per panel, latest results table with flags and "sample ranges" note; tapping a test shows its trend with `lineChart`.
  - Radiology / Consultations: list of orders with status and report/reply text.
  - Timeline: audit entries for this patient, newest first.

- [ ] **Step 1: Extend smoke**: as doctor open an ICU patient, add a progress note → appears with author; add addendum → nested under it; as nurse record vitals HR 130 → table cell flagged H; timeline shows both entries.
- [ ] **Step 2: Run** smoke — FAIL. **Step 3:** implement. **Step 4:** smoke PASS.
- [ ] **Step 5: Commit** `git commit -m "hospital: patient chart, notes, vitals, labs, radiology, consults, timeline"`

---

### Task 11: Orders, MAR, bundles tab and department queues

**Files:**
- Create: `hospital/src/ui/chart-meds.js`, `hospital/src/ui/chart-bundles.js`, `hospital/src/ui/queues.js`
- Modify: `hospital/src/ui/chart.js`, `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- Produces:
  - Orders tab (doctor): forms for lab (panel select), imaging (study + indication), consult (specialty + question), medication (drug, dose, route, frequency, indication), each with urgency; list of all orders with status. Medication form shows `allergyMatch` warning live but still allows submit. Verified meds have "Discontinue".
  - Meds tab (MAR): verified meds with dose history; nurse sees Given / Held / Refused buttons (note field required for held/refused).
  - Bundles tab: each active bundle with name, Draft tag, window (e.g. "Night shift 19:00–07:00"), items with done (who/when) / due / overdue; nurse/doctor can tick; events panel to start/end events; "Start bundle manually"; link "Open pathway" when `bundle.pathway` set (`../#/p/<id>`).
  - Queues: one view per dept. Pharmacy rows show patient, drug details, allergy warning in red, Verify / Reject (reason). Lab rows open a result form with one numeric field per panel test. Radiology: report textarea. Consult: reply textarea. Each row links to the patient chart.

- [ ] **Step 1: Extend smoke**: doctor orders BMP and piperacillin-tazobactam for a penicillin-allergic patient → warning visible; lab enters results K 6.1 → patient labs tab shows H; pharmacist sees red allergy warning and verifies; nurse marks dose given → MAR shows it; nurse ticks a bundle item → it shows done with nurse name.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `git commit -m "hospital: orders, MAR, bundles tab, department queues"`

---

### Task 12: Admin views — admit, transfer, discharge, compliance, audit — and README

**Files:**
- Create: `hospital/src/ui/admin.js`, `hospital/README.md`
- Modify: `hospital/src/ui/chart.js` (Transfer and Discharge buttons in header), `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- Produces:
  - `#/admit`: registration form (name, sex, DOB, allergies comma-separated, problems comma-separated, code status, diagnosis, attending select from doctors, unit, bed select showing only free beds; beds: ER `ER1–ER6`, ward `W1–W12`, ICU `ICU1–ICU8`), then go to the new chart.
  - Transfer dialog: unit + free bed. Discharge view: textarea prefilled by `buildDischargeSummary`, "Sign and discharge".
  - `#/compliance`: per-unit summary percentages and a table by bundle (unit, bundle, done/total, %), last 7 days; bars drawn with CSS widths.
  - `#/audit` (admin only; others see "Not permitted"): table time, staff, role, action, patient (link), summary; filter by patient name and action.
  - README: what it is, the banner disclaimer, how to open locally (`python3 -m http.server` from repo root → `/hospital/`), roles, reset, and how to edit `src/data/bundles.js` (fields explained, status must stay `draft` until signed off), how to run tests.

- [ ] **Step 1: Extend smoke**: admin admits a patient to ER bed ER6 → appears on ER board; doctor starts sepsis event → sepsis-hour1 bundle shown with pathway link `../#/p/septic-shock-resuscitation`; doctor transfers to ICU → ICU bundles shown; doctor discharges → patient in Discharged list; compliance page shows three unit rows; audit page as nurse shows "Not permitted".
- [ ] **Step 2–4:** FAIL, implement, PASS; `npm test` PASS.
- [ ] **Step 5: Commit** `git commit -m "hospital: admission, transfer, discharge, compliance, audit, README"`
- [ ] **Step 6: Push** `git push -u origin claude/busy-tesla-drti8d`
