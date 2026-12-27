# Supplies, Equipment and Charges Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an EGP price list, supplies with per-area stock, equipment assigned to patients, and a running bill worked out from the chart (billing part 1).

**Architecture:** Three small domain modules write new state (`prices`, `stock`, `stockMin`, `supplyUses`, `equipment`) through `db.commit`; `domain/charges.js` is a pure read that derives bill lines from existing clinical records plus the new ones, priced from the live list. UI adds Stock, Equipment and Prices pages, a Supplies chart tab, an items-used block on theatre cases, and an admin-only Charges tab.

**Tech Stack:** plain ES modules, no build, no dependencies; `node --test`; Playwright smoke (preinstalled).

**Spec:** `docs/superpowers/specs/2026-12-29-hospital-supplies-charges-design.md`

## Global Constraints

- Only `hospital/` and `docs/` change. The root pathways app (index.html, sw.js, src/, pathways/, styles.css at the repo root) is untouched.
- Storage: `emptyState().version` becomes **7**; new keys `prices: []`, `stock: {}`, `stockMin: {}`, `supplyUses: []`, `equipment: []`. A v6 state reseeds.
- Currency: Egyptian pounds; prices are whole numbers 0–10,000,000. Display `EGP 1,234` (thousands separators, no decimals) via one helper `formatEGP(n)` in `src/domain/charges.js`.
- Price codes exactly: `bed:icu`, `bed:ward`, `visit:er`, `lab:<LAB_PANELS key>`, `img:<IMAGING_STUDIES entry>`, `consult`, `med:dose`, `med:infusion`, `proc:<PROCEDURES id>`, `op:<OPERATIONS id>`, `theatre:time`, `anaes:<ANAESTHESIA_TYPES id>`, `recovery`, `histo:specimen`, `histo:frozen`, `sup:<supply id>`, `eq:<equipment type>`.
- Price groups (display order): Bed, Lab, Imaging, Consult, Medicine, Procedure, Operation, Theatre, Anaesthesia, Recovery, Histology, Supplies, Equipment.
- Stores: `icu` ICU store, `ward` Ward store, `er` ER store, `theatre` Theatre store. Default `stockMin` 10 per item.
- Equipment types and counts: `vent` Ventilator 6, `pump` Infusion pump 12, `monitor` Patient monitor 10, `bipap` BiPAP machine 3, `scd` Compression device 6. Item ids `<TYPE upper>-<2-digit>` e.g. `VENT-03`.
- New permissions: `logSupply` = nurse, theatre_nurse, DOCTOR_ROLES; `restock` = admin; `equipment` = nurse, DOCTOR_ROLES; `prices` = admin; `viewCharges` = admin. Nothing else widens.
- Quantities: supply use whole 1–50; restock whole 1–10,000.
- Reversal window: same user, within 2 hours (`REVERSE_HOURS = 2`), for supply uses and equipment assignments; reversed records stay, flagged, and are not billed.
- Audit summaries exactly: `Price changed: <name>`; `Supply used: <item name> ×<n>`; `Supply use reversed: <item name>`; `Restocked: <item name> ×<n> (<store label>)`; `Equipment assigned: <item id>`; `Equipment returned: <item id>`; `Equipment assignment reversed: <item id>`. No amounts, patient names or free text.
- Errors exactly: `Not enough <item name> in <store label>`; `<item id> is in use`; `Only the person who logged it can reverse it`; `Too late to reverse (2 hours)`.
- Billing never blocks a clinical action; a line with no price entry shows `Not priced` and amount 0.
- Discharged patients: bill readable; supply and equipment writes refused (`guardActive`).
- Commit trailer on every commit exactly:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01CfArBQsdCopEqFFCaspNgU`

## Review Focus

1. **Bed-day counting across midnight and transfers** — a stay 23:00→01:00 is 1 day, a stay 10:00→14:00 same day is 1 day, 3 midnights is 3 days; ICU→ward transfer bills each unit separately. Tests in Task 3.
2. **Double counting** — a lab resulted then the patient discharged; a dose given then the order discontinued; a theatre case abandoned before start (no `op:` line, theatre time and anaesthesia still billed); a reversed supply use (not billed). Tests in Task 3.
3. **Stock never goes negative and is restored on reversal** — refusal leaves state unchanged; reversal by another user or after 2 h refused. Tests in Task 2.
4. **Equipment with two patients** — assigning an in-use item refused; discharge returns all of the patient's items in the same commit; a reversed assignment is not billed. Tests in Task 2.
5. **Screen values** — no `null`/`undefined`/`NaN`; `Not priced` lines; empty bill shows `No charges yet`. Tests in Task 4/5.

---

### Task 1: Data, permissions, price list, storage v7

**Files:**
- Create: `hospital/src/data/prices.js`, `hospital/src/data/supplies.js`, `hospital/src/data/equipment.js`, `hospital/src/domain/prices.js`
- Modify: `hospital/src/roles.js`, `hospital/src/db.js`, `hospital/src/seed.js`
- Test: `hospital/tests/prices.test.js`, `hospital/tests/roles.test.js`, `hospital/tests/db.test.js`

**Interfaces:**
- Produces: `PRICE_GROUPS` (ordered array of `{ id, label }`), `STARTING_PRICES` (array `{ code, group, name, unit, price }` covering every code in Global Constraints), `SUPPLIES` (`[{ id, name }]`, ~15), `STORES` (`{ icu: 'ICU store', ward: 'Ward store', er: 'ER store', theatre: 'Theatre store' }`), `EQUIPMENT_TYPES` (`{ vent: { label, count }, … }`), `equipmentItems()` → `[{ id, type }]`.
- Produces in `domain/prices.js`: `priceList(db)` → copy sorted by group order then name; `priceOf(db, code)` → number or `null`; `setPrice(db, actor, code, price)`.
- Seed builds `prices` from `STARTING_PRICES`, `stock` with a sample count per store and item (at least two items below 10 somewhere), `stockMin` 10 each, `equipment` from `equipmentItems()` with `assignments: []`.

- [ ] **Step 1: Write failing tests**
  - `prices.test.js`: every LAB_PANELS key, IMAGING_STUDIES entry, PROCEDURES id, OPERATIONS id, ANAESTHESIA_TYPES id, SUPPLIES id and EQUIPMENT_TYPES key has a code in STARTING_PRICES; codes unique; prices whole and ≥ 0.
  - `setPrice` by admin changes `priceOf`; audit last summary `Price changed: <name>` and contains no digits of the price; refused for nurse (`assertCan`); refused for 1.5, -1, 10000001, unknown code (`Unknown price <code>`), state unchanged on refusal.
  - `roles.test.js`: the five new permissions hold exactly the roles in Global Constraints.
  - `db.test.js`: `emptyState().version === 7`; a stored v6 state reseeds.
  - `equipmentItems()` gives 37 items; `VENT-01`…`VENT-06` present.
- [ ] **Step 2: Run `cd hospital && npm test`** — Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the data files, permissions, `domain/prices.js`, v7 keys, seed additions.
- [ ] **Step 4: Run `npm test` and `node hospital/tests/e2e/smoke.mjs` from the repo root** — Expected: all pass; smoke all `ok`.
- [ ] **Step 5: Commit** `Add the price list, supplies and equipment data, storage v7`.

### Task 2: Supplies, stock and equipment domain

**Files:**
- Create: `hospital/src/domain/supplies.js`, `hospital/src/domain/equipment.js`
- Modify: `hospital/src/domain/patients.js` (`endVisit` returns equipment)
- Test: `hospital/tests/supplies.test.js`, `hospital/tests/equipment.test.js`

**Interfaces:**
- Consumes: Task 1 data; `getPatient`, `guardActive`, `currentStay` (patients.js); `findCase`/`openCase` style access to `st.cases` (theatre.js) for case uses.
- Produces in `supplies.js`:
  - `storeFor(patient)` → `currentStay(patient).unit` mapped to a store id (`icu`, `ward`, `er`).
  - `logSupply(db, actor, patientId, { itemId, qty, caseId? })` → use id. With `caseId`: store `theatre`, actor must be theatre_nurse or surgeon, case signed in and not signed out (`Items are logged between sign in and sign out`). Record `{ id, patientId, caseId|null, itemId, qty, store, at, by, reversed: null }`.
  - `reverseSupplyUse(db, actor, useId)` → sets `reversed: { at, by }`, puts qty back.
  - `restock(db, actor, store, itemId, qty)`.
  - `stockLevels(db)` → `[{ store, storeLabel, itemId, name, count, min, low }]` with `low = count < min`.
  - `suppliesFor(db, patientId)` and `suppliesForCase(db, caseId)` → copies, newest first.
- Produces in `equipment.js`:
  - `assignEquipment(db, actor, patientId, itemId)`; `returnEquipment(db, actor, itemId)`; `reverseAssignment(db, actor, itemId)` (latest assignment; same user, 2 h; sets `reversed` and `to`).
  - `equipmentList(db)` → `[{ id, type, label, patientId|null, since|null }]`; `equipmentFor(db, patientId)` → current items; `freeItems(db, type)`.
  - `returnAllFor(st, patientId, at, afterLog, actor, db)` used by `endVisit` (audit `Equipment returned: <id>` per item).

- [ ] **Step 1: Write failing tests**
  - Logging on an ICU patient takes from `icu`; qty 0, 51, 1.5 refused; `Not enough Dressing pack in ICU store` when count < qty, state unchanged; discharged patient refused.
  - Case use: before sign in and after sign out refused with the exact message; nurse refused; theatre_nurse ok, store `theatre`.
  - Reverse by same user within 2 h restores stock and flags; other user → `Only the person who logged it can reverse it`; after 2 h 1 min → `Too late to reverse (2 hours)`; second reverse refused (`Already reversed`).
  - Restock adds; audit strings exact (`Supply used: Dressing pack ×2`, `Restocked: Dressing pack ×20 (ICU store)`).
  - `stockLevels` marks low.
  - Equipment: assign free item ok; assign in-use → `VENT-01 is in use`; return sets `to`; reverse same user 2 h rules; discharge returns every item of that patient in the discharge commit and leaves others' items assigned; audit strings exact; nurse ok, pharmacist refused.
- [ ] **Step 2: Run `npm test`** — Expected: new tests FAIL.
- [ ] **Step 3: Implement** both modules and the `endVisit` hook (avoid import cycles: a small helper module if needed, as `specimen-send.js` does).
- [ ] **Step 4: Run `npm test` and smoke** — Expected: all pass.
- [ ] **Step 5: Commit** `Add supply use, stock and equipment assignment`.

### Task 3: The running bill

**Files:**
- Create: `hospital/src/domain/charges.js`
- Test: `hospital/tests/charges.test.js`

**Interfaces:**
- Consumes: `priceOf`, `PRICE_GROUPS`; existing records: `patient.stays` (`{ unit, from, to }`), `patient.er` + `patient.erVisits`, `st.orders` (lab `resulted`, imaging `reported`, consult `replied`; med doses in `st.doses` with `outcome: 'given'`; continuous infusions via `isRunning` in infusions.js), `st.procedures` (`status === 'done'`), `st.cases` (`who.signIn.completeAt`, `who.signOut.completeAt`, `note.operationPerformed`, `anaesthesia`, `recovery.arrivedAt`), `st.specimens` (`received`, `frozen`, `frozenResult`), `st.supplyUses`, `st.equipment`.
- Produces: `chargesFor(db, patientId)` → `{ lines: [{ date, group, code, name, qty, unitPrice|null, amount, priced, sourceId }], groups: [{ id, label, total }], total }`, lines sorted by date then group order; `formatEGP(n)` → `'EGP 1,234'`.

Rules exactly as the spec's "Derivation rules": bed days = local midnights inside each ICU/Ward stay (open stay to now), minimum 1 per stay; `visit:er` per ER record; theatre time = `ceil(minutes(signIn.completeAt → signOut.completeAt) / 30)`, minimum 1; `med:infusion` = number of local calendar days on which the infusion ran at any moment; equipment = `ceil(hours(from → to|now) / 24)`, minimum 1, reversed excluded.

- [ ] **Step 1: Write failing tests** (control prices with `setPrice`; fake time as existing tests do)
  - ICU stay 23:00→01:00 = 1 day; 10:00→14:00 = 1; across 3 midnights = 3; ICU→Ward transfer gives one `bed:icu` and one `bed:ward` line with their own qty.
  - Two ER records → `visit:er` qty 2 (or two lines).
  - Lab ordered but not resulted: no line; resulted: one; cancelled: none. Imaging reported; consult replied.
  - Doses: given counts, held/refused don't. Infusion running 22:00 day 1 → 02:00 day 2 = 2 days.
  - Procedure done: one `proc:` line; abandoned: none.
  - Case signed out after 61 min: `theatre:time` qty 3; `op:` line; `anaes:` line; `recovery` once arrived. `Abandoned before start`: no `op:`, theatre time and anaesthesia present.
  - Specimen received → `histo:specimen`; frozen with result → `histo:frozen`.
  - Supply use ×3 → qty 3; reversed → none. Equipment 25 h → qty 2; reversed → none.
  - Unpriced code (remove from `st.prices` in the test) → `priced: false`, `amount: 0`, `unitPrice: null`.
  - Totals per group and grand total; `formatEGP(1234567)` → `EGP 1,234,567`, `formatEGP(0)` → `EGP 0`.
- [ ] **Step 2: Run `npm test`** — Expected: FAIL.
- [ ] **Step 3: Implement `charges.js`** (pure reads; no commits).
- [ ] **Step 4: Run `npm test`** — Expected: PASS.
- [ ] **Step 5: Commit** `Add the running bill worked out from the chart`.

### Task 4: Stock, Equipment and Prices pages; Supplies chart tab; theatre items

**Files:**
- Create: `hospital/src/ui/supplies.js` (Stock page, Supplies chart tab, case items block), `hospital/src/ui/equipment.js`, `hospital/src/ui/prices.js`
- Modify: `hospital/src/ui/app.js` (routes `#/stock`, `#/equipment`, `#/prices`; nav links by permission/role), `hospital/src/ui/chart.js` (TABS `supplies: { label: 'Supplies & equipment' }`), `hospital/src/ui/surgery.js` (Items used block on a case card), `hospital/styles.css` only if needed
- Test: `hospital/tests/supplies-ui.test.js`, smoke steps in `hospital/tests/e2e/smoke.mjs`

**Interfaces:**
- Consumes: Task 1–2 functions.
- Produces: `renderSupplies(ctx, root, patient)` (chart tab), `caseItemsBlock(ctx, c)` (used by surgery.js).

Pages:
- `#/stock` (nurse, theatre_nurse, admin; others see "Your role cannot view stock"): one table per store — Item, Count, `Low` chip when low; admin gets a Restock form (store, item, quantity).
- `#/equipment` (nurse, DOCTOR_ROLES, admin): table Item, Type, With (bed + name, or `Free`), Since; nurse/doctor roles can Return from here.
- `#/prices` (admin only): grouped table Code-name, Unit, Price with an inline edit per row (whole EGP).
- Supplies chart tab: Log item form (item, qty) for `logSupply` roles on active patients; list of uses (time, item, qty, store, by, `Reversed` tag) with Reverse for the logger within 2 h; Equipment section: current items, Assign (type → free item select), Return, Reverse.
- Case items block (surgery.js): shown from sign in; Log item (Theatre store) for theatre_nurse/surgeon until sign out; list as above.

Rules: every refusal inline via `runAction`/`actionForm`; no innerHTML with data; discharged → read-only lists; no `null`/`undefined`/`NaN`.

- [ ] **Step 1: Write failing UI tests** — tab hidden write controls for pharmacist; Reverse shown only for the logger within 2 h; Low chip; prices page edit refuses 1.5 inline.
- [ ] **Step 2: Run `npm test`** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Smoke steps**: nurse logs 2 dressing packs on an ICU patient → stock drops by 2 → reverse → restored; theatre nurse logs a suture on a signed-in case; nurse assigns a free pump then returns it; admin restocks and edits a price. Run `npm test` and smoke — all pass.
- [ ] **Step 5: Commit** `Add stock, equipment and price pages, the supplies tab and theatre items`.

### Task 5: Charges tab, seed usage, README

**Files:**
- Create: `hospital/src/ui/charges.js`
- Modify: `hospital/src/ui/chart.js` (TABS `charges: { label: 'Charges', shown }` — shown only when `can(actor.role, 'viewCharges')`; extend `shown` to receive the actor if it does not already), `hospital/src/seed.js`, `hospital/README.md`, `hospital/tests/e2e/smoke.mjs`
- Test: `hospital/tests/charges-ui.test.js`, `hospital/tests/seed.test.js`

**Interfaces:**
- Consumes: `chargesFor`, `formatEGP`.
- Produces: `renderCharges(ctx, root, patient)`.

Charges tab: note `Running estimate — not an invoice`; a section per group with lines (Date, Item, Qty, Unit price or `Not priced`, Amount) and the group total; grand total; empty → `No charges yet`.

Seed (through the domain functions, at times relative to `db.now()`): a few supply uses on ICU and ward patients and on two theatre cases; a ventilator on the ICU ventilated patient, pumps on infusion patients; one reversed use. Keep every earlier seeded flow valid and earlier smoke steps' patients unaffected; seed tests pass at 07:00, 19:00, 00:05.

README: new pages, the Charges tab (admin), currency EGP, sample prices, the reversal rule; note that invoices, insurance and payments come in part 2.

- [ ] **Step 1: Write failing tests** — Charges tab absent for nurse, present for admin; seeded ICU patient's bill has Bed, Lab and Equipment groups with non-zero totals and no `NaN`; `Not priced` rendering.
- [ ] **Step 2: Run `npm test`** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Smoke step** — admin opens a seeded patient's Charges tab, sees groups and an `EGP` total. Run `npm test` and smoke — all pass.
- [ ] **Step 5: Commit** `Add the charges tab, sample supply and equipment use, README`.
