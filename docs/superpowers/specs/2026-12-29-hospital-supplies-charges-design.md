# Hospital prototype — Supplies, equipment and charges (Part 1 of billing)

Status: design, awaiting approval. Sample data only; prices are invented.

## Intent

The owner wants the hospital system to cover supplies, equipment and the money side. Billing is split in two:

- **Part 1 (this design):** a price list, supplies used on patients with store stock, equipment assigned to patients, and a running bill on each chart worked out from what is documented.
- **Part 2 (later design):** a finance login, patient insurance (insurer, policy, coverage %, approval limit), pre-approval for planned operations, invoices split into insurer and patient shares that freeze the bill, payments with receipts, and the unpaid list.

Why: so that what the clinical team documents becomes the bill without anyone typing it twice, and so stock and equipment are tracked where they are used.

## Goals

- One price list in Egyptian pounds (EGP), editable by admin.
- Supplies: staff log items used on a patient (from the chart, and on a theatre case); each use takes one off the store of the area where it was used; low-stock warnings; admin restocks.
- Equipment: numbered items (ventilators, pumps, monitors…) assigned to a patient and returned; one patient at a time; charged per started day.
- Running bill per patient record (one admission = one record = one bill), worked out on demand from the chart (approach chosen by the owner: option 3 — derived until the invoice, frozen at invoice in Part 2).

## Non-goals (Part 1)

- Insurance, pre-approval, invoices, payments, finance role, manual charge lines and voids (all Part 2).
- Purchasing, suppliers, expiry dates, batch numbers.
- Real prices or real tariffs.

## Anti-goals

- No change to how existing clinical records are written: the bill reads them; it never changes them.
- A clinical action must never fail because of billing (unpriced items are shown as "Not priced", not refused).
- No prices in the audit for clinical actions; no patient names or free text in any audit summary.

## Approaches considered

1. Write a charge line in the same commit as each clinical action — exact, but touches every existing module.
2. Work the bill out from the chart every time at current prices — no changes elsewhere, but old bills move when prices change.
3. **Chosen:** work it out from the chart until the invoice is issued (Part 2), then freeze lines and prices. Before an invoice, the bill follows the current price list — acceptable for a running estimate.

## The price list

`src/data/prices.js` holds the starting list (sample EGP values); the live list is in state (`prices`), seeded from it and edited by admin. Each entry: `{ code, group, name, unit, price }`, price a whole number of EGP ≥ 0. Groups and their codes:

| Group | Codes (key) | Unit |
|---|---|---|
| Bed | `bed:icu`, `bed:ward`; `visit:er` | per day; per ER visit |
| Lab | `lab:<panel>` for each LAB_PANELS key | per test |
| Imaging | `img:<study>` for each IMAGING_STUDIES entry | per study |
| Consult | `consult` | per consult answered |
| Medicine | `med:dose` (any given dose), `med:infusion` (continuous infusion) | per dose; per started day running |
| Procedure | `proc:<id>` for each PROCEDURES id | per procedure done |
| Operation | `op:<id>` for each OPERATIONS id | per operation done |
| Theatre | `theatre:time` | per started 30 min in theatre |
| Anaesthesia | `anaes:<type>` for each ANAESTHESIA_TYPES id | per case |
| Recovery | `recovery` | per case |
| Histology | `histo:specimen`, `histo:frozen` | per specimen received; per frozen section |
| Supplies | `sup:<id>` for each supply item | per item |
| Equipment | `eq:<type>` for each equipment type | per started day |

Editing: admin changes a price (whole EGP, 0–10,000,000). Audit `Price changed: <name>` (no amounts). A code removed from data but present in state is kept; a code in data but missing in state is added at reseed only (storage version bump reseeds).

## Supplies

`src/data/supplies.js`: about 15 sample items, e.g. dressing pack, suture (absorbable), suture (non-absorbable), IV cannula, giving set, syringe 10 mL, urinary catheter, central line kit, arterial line kit, chest drain kit, ET tube, surgical gloves (pair), gown, swabs pack, drape pack. Each `{ id, name }`.

Stores: one per area — `icu`, `ward`, `er`, `theatre` (labels ICU store, Ward store, ER store, Theatre store). State `stock`: `{ [store]: { [itemId]: count } }`, with `stockMin` per item (sample: 10) for the low-stock warning.

Logging use (permission `logSupply`: nurse, theatre_nurse, doctor roles):
- From the chart: item, quantity (whole 1–50), store = the patient's current unit store; patient must be active.
- On a theatre case (theatre_nurse, surgeon): store = Theatre store; allowed from sign in complete until sign out complete; record links to the case.
- Stock can go below zero? No — refused "Not enough <item> in <store>" (the user must restock first). Ruling: refuse, so stock stays truthful.
- A use can be reversed by the same user within 2 hours ("Logged in error") — puts stock back; the reversed record stays, marked.
- Audit: `Supply used: <item> ×<n>`, `Supply use reversed: <item>`.

Restock (permission `restock`: admin): store, item, quantity (whole 1–10,000). Audit `Restocked: <item> ×<n> (<store>)`.

Stock page `#/stock` (admin, nurse, theatre_nurse): table per store with count and a "Low" chip when count < stockMin; admin sees Restock.

## Equipment

`src/data/equipment.js`: types with ids and sample counts — `vent` Ventilator (6), `pump` Infusion pump (12), `monitor` Patient monitor (10), `bipap` BiPAP machine (3), `scd` Compression device (6). Items numbered `<TYPE>-01…` (e.g. VENT-03). State `equipment`: `{ id, type, assignments: [{ patientId, from, to, byName… }] }`.

Assign (permission `equipment`: nurse, doctor roles): pick a free item of a type; refused if in use. Return: sets `to`. Each assignment has its own id. "Assigned in error": the same user within 2 hours marks that assignment as an error — it is kept, marked, and not billed (audit `Equipment assignment reversed: <item>`). Discharge from hospital returns every item assigned to the patient in the same commit (audit `Equipment returned: <item>`). Audit `Equipment assigned: <item>`, `Equipment returned: <item>`.

Equipment page `#/equipment` (admin, nurse, doctor roles): each item, free or with the patient (bed + name), days in use.

## The running bill

`src/domain/charges.js` — `chargesFor(db, patientId)` returns lines `{ date, group, code, name, qty, unitPrice, amount, source }` for the whole patient record (each admission is its own record in this system), sorted by date, plus totals per group and a grand total. Lines whose code has no price entry show `Not priced` and count 0.

Derivation rules (each line names the record it came from):
- **Bed days:** for ICU and Ward stays, one day per local midnight spent in the unit, minimum 1 per stay. ER: one `visit:er` per ER episode (the current `er` and each archived `erVisits` entry), so a patient sent back to the ER is charged again. An ER stay with no ER record (placed in an ER bed and never triaged) is still charged one ER visit.
- **Lab / imaging:** one line per order once resulted / reported. **Consult:** once answered (completed status in orders.js). Cancelled or rejected orders: none.
- **Medicine:** one `med:dose` per dose with outcome `given`; one `med:infusion` per started local day a continuous infusion ran (from infusions.js).
- **Procedure:** `proc:<id>` once recorded done; abandoned: none.
- **Operation case:** once signed out — `op:<id>` (none if `Abandoned before start`); `theatre:time` per started 30 min from sign in complete to sign out complete; `anaes:<type>`; `recovery` once arrived in recovery. A case left open because the patient was discharged after sign in bills theatre time from sign in to discharge plus anaesthesia, with no operation or recovery line.
- **Histology:** `histo:specimen` per specimen received; `histo:frozen` per frozen section with a result.
- **Supplies:** one line per use not reversed (qty from the record).
- **Equipment:** `eq:<type>` per started 24 h of each assignment (open assignments count to now).

Bill tab on the chart (`Charges`), visible to admin only in Part 1 (finance added in Part 2): lines grouped by group with subtotals, grand total in EGP (`EGP 12,345`), a "Running estimate — not an invoice" note.

## Display and formatting

- Money: whole pounds, `EGP 1,234` (thousands separators).
- No `null`/`undefined`/`NaN` on screen; unpriced lines read `Not priced`.
- Discharged patients: bill still visible (read-only); supply and equipment actions hidden.

## Data and storage

New state: `prices` (array), `stock` (object), `stockMin` (object), `supplyUses` (array), `equipment` (array). Storage version bump reseeds. Seed: prices from data; stock with sample counts (some items low); a few supply uses on seeded patients and theatre cases; a few equipment assignments (e.g. a ventilator on the ICU ventilated patient). Seed must keep every earlier seeded flow valid and the tests passing at 07:00, 19:00 and 00:05.

## Roles and permissions

New permissions: `logSupply` (nurse, theatre_nurse, doctor roles), `restock` (admin), `equipment` (nurse, doctor roles), `prices` (admin), `viewCharges` (admin). No new role in Part 1.

## Left to the builder

Exact sample prices and stock counts; page layouts following existing pages; test structure; small wording of chips and empty states.

## Calls I made (owner may change)

- Stock is per area (ICU, Ward, ER, Theatre), and using more than is in stock is refused.
- Reversal of a supply use or an equipment assignment made in error: same user, within 2 hours.
- One bill per patient record (each admission already gets its own record); ER charged once per ER episode.
- Running bill visible to admin only until the finance login exists.
- Bed day = each midnight in the unit, minimum one per stay; ER charged per visit.
- Theatre time per started 30 minutes, sign in to sign out.
