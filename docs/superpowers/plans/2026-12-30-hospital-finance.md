# Hospital Finance (Billing Part 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A finance login with patient insurance, pre-approvals, frozen invoices split between insurer and patient, payments with receipts, voids/manual lines, and an unpaid accounts page.

**Architecture:** Pure domain modules under `hospital/src/domain/` (insurance, adjustments, split, invoices, payments, accounts) that write only through `db.commit`, on top of Part 1's `chargesFor`, which gains a stable `key` per line. UI in `hospital/src/ui/` extends the Charges chart tab and adds the Accounts and receipt pages.

**Tech Stack:** Plain ES modules, no build, no dependencies; `node --test` (`cd hospital && npm test`); Playwright smoke `node hospital/tests/e2e/smoke.mjs` from the repo root.

**Spec:** `docs/superpowers/specs/2026-12-30-hospital-finance-design.md` (Part 1: `docs/superpowers/specs/2026-12-29-hospital-supplies-charges-design.md`).

## Global Constraints

- Only `hospital/` and `docs/` change; the root pathways app (repo-root `index.html`, `sw.js`, `src/`, `pathways/`, `styles.css`) is never touched.
- Money never blocks clinical work: no clinical function gains a finance check.
- Whole EGP everywhere; display with `formatEGP` from `src/domain/charges.js`; `formatEGP(null)` throws, never pass null.
- Role `finance`, label `Finance`; staff `{ id: 'fin-1', loginId: 'F7001', name: 'Finance Nadia Crane', role: 'finance' }`.
- Permissions: `viewCharges` = admin, finance; `insurance`, `preapproval`, `invoice`, `payment`, `adjustBill` = finance; `viewAccounts` = finance, admin. Admin keeps `prices`.
- Storage version 8. New state keys: `preapprovals: []`, `voids: []`, `manualLines: []`, `invoices: []`, `payments: []`, `invoiceSeq: {}`, `receiptSeq: {}`; `patient.insurance` (absent = self-pay).
- Numbers: `INV-<year>-<4 digits>`, `RCT-<year>-<4 digits>`, one sequence per year (pattern of `histologySeq` in `src/domain/histology.js`).
- Validation ranges: cover 1–100 whole %; cap 1–10,000,000 whole EGP or none; policy number and insurer reference `/^[A-Za-z0-9-]{4,20}$/`; pre-approval requested/approved 1–10,000,000 (approved for partial: 1 to requested − 1); manual line qty 1–50; payment 1 to what that payer still owes.
- Fixed lists: void reasons `Logged in error`, `Duplicate`, `Included in another charge`, `Waived by management`; manual reasons `Additional procedure`, `Late charge`, `Correction`; cancel reasons `Issued in error`, `Insurance changed`, `Charges corrected`; payment methods `Cash`, `Card`, `Bank transfer`; payment reverse reason `Recorded in error`.
- Audit summaries, fixed strings only (no names, no amounts): `Insurance recorded`, `Pre-approval requested`, `Pre-approval answered: <approved|partial|declined>`, `Charge voided: <reason>`, `Void undone`, `Manual charge added: <price-list name>`, `Manual charge removed`, `Invoice issued: <invoice no>`, `Invoice cancelled: <invoice no>`, `Payment recorded: <receipt no>`, `Payment reversed: <receipt no>`.
- Errors (exact): `Your role cannot <do this>` via `assertCan`; `Invoice exists — insurance is locked`; `2 lines are not priced — price them or void them` (count varies, `1 line is not priced — price it or void it`); `Nothing to invoice`; `Charges fell after <invoice no> — cancel it and re-issue`; `A share would be negative — cancel <invoice no> and re-issue`; with unreversed payments on the latest standing invoice instead `Charges fell after <invoice no>, which has payments — reverse them first` and `A share would be negative — <invoice no> has payments; reverse them first`; `Pre-approval awaiting the insurer — record the answer first`; `Pre-approval is settled on <invoice no>`; `Only the latest invoice can be cancelled`; `Invoice has payments`; `More than is owed (EGP <n>)`; `Already invoiced`; plus Part 1's reversal errors.
- Audit / validation / `assertCan` happen before `db.commit`; all writes through `db.commit`.

## Review Focus

1. A line that grows across invoices (open ICU stay, open pump) — second invoice bills only the added quantity at today's price; the first invoice's frozen numbers never change.
2. A charge that shrinks or vanishes after invoicing (supply use reversed, equipment assignment reversed) — next invoice carries a negative correction row; a negative invoice total is refused with the exact message.
3. Caps across invoices — policy cap and pre-approval approved amount are never exceeded in total across all of a record's invoices.
4. Cancel rules — cancelling an older invoice while a newer one stands is refused; a reversed payment does not block cancel and returns `paid` to `issued`.
5. Price changes, insurance edits and later documentation after issue never change an issued invoice, its receipts or balances.

---

### Task 1: Finance role, storage v8 and stable line keys

**Files:**
- Modify: `hospital/src/roles.js`, `hospital/src/db.js`, `hospital/src/domain/charges.js`
- Create: `hospital/src/data/insurers.js`, `hospital/src/data/finance.js`
- Test: `hospital/tests/roles.test.js`, `hospital/tests/db.test.js`, `hospital/tests/charges.test.js`

**Interfaces:**
- Produces: `ROLES` includes `{ id: 'finance', label: 'Finance' }`; `STAFF` includes `fin-1`; permissions per Global Constraints.
- Produces: `INSURERS` = four fictional `{ id, name }` (ids `ins-nile`, `ins-delta`, `ins-sinai`, `ins-pharos`; names invented, e.g. `Nile Health Assurance`).
- Produces: `src/data/finance.js` exports `VOID_REASONS`, `MANUAL_REASONS`, `CANCEL_REASONS`, `PAYMENT_METHODS`, `PAYMENT_REVERSE_REASON` with the exact strings.
- Produces: every `chargesFor` line gains `key` (spec "Stable line keys"), `caseId` (case id or null; set on case lines and on supply lines with `caseId`) and `stayFrom` (the merged unit stay's start on bed lines, else null). Existing fields unchanged.

- [ ] **Step 1: Failing tests**
  - `roles.test.js`: `can('finance','invoice')`, `can('admin','viewCharges')`, `can('finance','viewCharges')`, `!can('admin','invoice')`, `can('admin','viewAccounts')`, `!can('nurse','viewAccounts')`; `STAFF` has loginId `F7001`.
  - `db.test.js`: `emptyState().version === 8` and has the seven new keys with the right empty types; a stored v7 state is reseeded (existing version rule).
  - `charges.test.js` "every line has a unique key": on a patient with ICU→ward→ICU, two doses, a case with supplies, an equipment assignment — keys are unique and match the spec formats (e.g. `bed:icu|<from>`, `case|<caseId>|theatre:time`, `sup|<useId>`, `eq|<assignmentId>`); case supply line has `caseId`; ICU bed lines have `stayFrom`.
  - "an open stay keeps its key as it grows": key equal at two `now`s, qty larger at the later one.
- [ ] **Step 2: Run** `cd hospital && npm test` — new tests fail.
- [ ] **Step 3: Implement.** In `charges.js` give `charge(code, date, sourceId, qty, extra)` the key and fields; keep `sourceId` for compatibility.
- [ ] **Step 4: Run** `npm test` — all pass; `node hospital/tests/e2e/smoke.mjs` from repo root still all ok (seed tests may need the v8 keys).
- [ ] **Step 5: Commit** `Add the finance role, storage v8 and stable bill line keys`.

### Task 2: Insurance and pre-approvals

**Files:**
- Create: `hospital/src/domain/insurance.js`
- Test: `hospital/tests/insurance.test.js`

**Interfaces:**
- Consumes: `assertCan`, `getPatient`, `guardActive` is NOT applied (finance works on discharged records too); `chargesFor` keys.
- Produces:
  - `insuranceOf(patient)` → `{ type: 'self' }` or the stored insured record.
  - `setInsurance(db, actor, patientId, input)`; input `{ type: 'self' }` or `{ type: 'insured', insurerId, policyNo, coverPct, cap|null }`. Refused with `Invoice exists — insurance is locked` when the record has any invoice not cancelled (read `db.state.invoices`).
  - `scopesFor(db, patientId)` → `[{ scope, label }]`: `case|<id>` for each not-cancelled case (label `<operation name> — <date>`), `icu|<stayFrom>` for each ICU unit stay (label `ICU stay from <date>`).
  - `requestPreapproval(db, actor, patientId, { scope, requested })` — insured only (`Patient is self-pay`), one per scope (`Pre-approval already exists`), scope must be in `scopesFor` (`Unknown scope`); stores `{ id: db.id('pa'), patientId, scope, insurerId, requested, status: 'requested', approved: null, ref: null, at, by: loggedBy(actor), decidedAt: null, decidedBy: null }`.
  - `answerPreapproval(db, actor, id, { status, approved, ref })` — status `approved` (approved = requested), `partial` (1 … requested−1), `declined` (approved 0, ref optional); may be re-answered any time.
  - `preapprovalsFor(db, patientId)` → records with `applies` = record.insurerId equals the current insurer.
  - `missingPreapprovals(db, patientId)` → non-Emergency, not-cancelled cases of the record with no pre-approval.

- [ ] **Step 1: Failing tests** — validation edges (cover 0/101/50.5, cap 0, policy `abc`, bad insurer), lock after an invoice (insert a minimal `invoices` record with `status:'issued'` in the test state), request/answer flow and audit strings, self-pay refusal, `applies` false after changing insurer, `missingPreapprovals` skips Emergency and cancelled cases, permission refusals for admin and nurse.
- [ ] **Step 2–4:** run (fail) → implement → run (pass).
- [ ] **Step 5: Commit** `Add patient insurance and pre-approvals`.

### Task 3: Voids and manual lines; the billable view

**Files:**
- Create: `hospital/src/domain/adjustments.js`
- Modify: `hospital/src/domain/charges.js` (include manual lines)
- Test: `hospital/tests/adjustments.test.js`

**Interfaces:**
- Produces:
  - `chargesFor` includes each manual line of the patient as a line with key `manual|<id>`, code/date/qty from the record, priced from the list.
  - `addManualLine(db, actor, patientId, { code, qty, date, reason })` — code must be in the price list (`Unknown price item`), date not in the future and not before the record's first stay `from`; stores `{ id: db.id('ml'), patientId, code, qty, date, reason, at, by }`.
  - `removeManualLine(db, actor, id)` — refused `Already invoiced` if any non-cancelled invoice has its key.
  - `voidLine(db, actor, patientId, key, reason)`; `undoVoid(db, actor, patientId, key)`. A void of a key on a non-cancelled invoice is allowed only while that key has uninvoiced quantity (else `Already invoiced`). Stores `{ patientId, key, reason, at, by }`, one per key.
  - `billable(db, patientId)` → `{ lines }`: `chargesFor` lines each with `invoicedQty` (sum over non-cancelled invoices for that key), `pendingQty` = qty − invoicedQty, and `voided` (reason or null). Pure.

- [ ] **Step 1: Failing tests** — manual line priced and listed; removal and void refused after invoicing (fixture invoice); a void on a growing ICU line covers only the pending part; undo void; audit strings incl. price-list name; finance-only.
- [ ] **Step 2–4.**
- [ ] **Step 5: Commit** `Add voids and manual charge lines`.

### Task 4: The split and invoices

**Files:**
- Create: `hospital/src/domain/split.js`, `hospital/src/domain/invoices.js`
- Test: `hospital/tests/split.test.js`, `hospital/tests/invoices.test.js`

**Interfaces:**
- Produces:
  - `draftInvoice(db, patientId)` → `{ lines, adjustments, total, insurerShare, patientShare, insurance, blockers }` (pure). Lines: for each non-voided billable key with pendingQty > 0: `{ key, date, code, name, qty: pendingQty, unitPrice (today), amount, insurerPart, caseId, stayFrom }`; for keys whose current qty is below invoicedQty or which vanished: a correction row with negative qty at the price frozen on the latest invoice holding that key, `name` = `Correction — <name>`. `blockers`: `Pre-approval awaiting the insurer — record the answer first` (an applying pre-approval still `requested` with lines of its scope on the draft), unpriced count message, `Nothing to invoice`, the `Charges fell after …` / `A share would be negative …` messages (naming the latest invoice's payments when it has unreversed ones). (Final review: the earlier `warnings` list was replaced by that blocker.)
  - `split(lines, insurance, preapprovals, earlier)` in `split.js` — the spec's steps 1–4: insurerPart = Math.round(amount × coverPct / 100) (halves up; negatives mirror), scope limit = approved − insurer amount given to that scope by earlier invoices (requested/declined/not-applying → 0 for an applying record; no record → no limit), policy limit = cap − insurer total of earlier invoices; adjustments `{ label, amount }` with labels `Above pre-approved amount — <scope label>` and `Above policy limit`. Self-pay: all to patient.
  - `issueInvoice(db, actor, patientId)` → invoice id; refused with the first blocker; stores `{ id: db.id('inv'), number, patientId, issuedAt, issuedBy, lines, adjustments, insurance (snapshot incl. insurer name), total, insurerShare, patientShare, status: 'issued', cancelled: null }`.
  - `cancelInvoice(db, actor, invoiceId, reason)` — only the latest non-cancelled invoice of the record (`Only the latest invoice can be cancelled`), no unreversed payment (`Invoice has payments`).
  - `invoicesFor(db, patientId)`.

- [ ] **Step 1: Failing tests** — split: 80% of 1,001 → 801/200; scope approved 5,000 with 7,000 insurer parts → adjustment 2,000; cap across two invoices; partial; declined; undecided; other-insurer record ignored; self-pay. Invoices: numbering `INV-<year>-0001`/`0002` and new year restarts; frozen after price change and new documentation; second invoice of a growing ICU stay bills the added days only at the new price; reversed supply use after invoice → correction row; negative total refused; unpriced blocker message singular/plural; cancel rules; cancelled invoice lines become pending again; insurance lock released after cancelling all.
- [ ] **Step 2–4.**
- [ ] **Step 5: Commit** `Add the insurer and patient split and invoices`.

### Task 5: Payments, receipts data and accounts

**Files:**
- Create: `hospital/src/domain/payments.js`, `hospital/src/domain/accounts.js`
- Test: `hospital/tests/payments.test.js`, `hospital/tests/accounts.test.js`

**Interfaces:**
- Produces:
  - `owed(db, invoice)` → `{ patient, insurer }` remaining (share − unreversed payments).
  - `recordPayment(db, actor, invoiceId, { payer: 'patient'|'insurer', method, amount })` → payment id; refused on cancelled invoices (`Invoice is cancelled`), insurer payer on self-pay (`No insurer on this invoice`), amount above owed (`More than is owed (EGP <n>)`); stores `{ id: db.id('pay'), receiptNo, invoiceId, patientId, payer, method, amount, at, by: loggedBy(actor), reversed: null }`; sets invoice status `paid` when both owed are 0.
  - `reversePayment(db, actor, paymentId)` — Part 1 `assertReversible` (same staff id, 2 hours); sets `reversed: { at, by, reason: 'Recorded in error' }`; `paid` → `issued`.
  - `paymentsFor(db, invoiceId)`.
  - `accounts(db, { payer })` in `accounts.js` → rows `{ invoiceId, number, patientId, patientName, payer ('Patient' or insurer name), issuedAt, owed, bucket }` for each non-cancelled invoice and payer with owed > 0; `bucket` from days since `issuedAt` at `db.now()`: `0–30 days` (0–30), `31–60 days`, `Over 60 days`; filter `payer` = `'all'|'patients'|'insurers'|<insurerId>`; plus `totals` per bucket.

- [ ] **Step 1: Failing tests** — receipt numbering; overpay refused with exact owed; paid status and back to issued after reverse; reverse by another id refused, after 2 h refused; cancel allowed after the only payment is reversed; accounts buckets at day 30/31/60/61 boundaries; filters; totals; a fully paid invoice absent.
- [ ] **Step 2–4.**
- [ ] **Step 5: Commit** `Add payments, receipts and the unpaid accounts list`.

### Task 6: Charges tab for finance and the receipt page

**Files:**
- Modify: `hospital/src/ui/charges.js`, `hospital/src/ui/app.js` (route `#/receipt/:id`), `hospital/src/ui/dom.js` (UNSAVED titles if forms added)
- Create: `hospital/src/ui/finance.js` (blocks), `hospital/src/ui/receipt.js`
- Test: `hospital/tests/finance-ui.test.js` (uses `tests/fake-dom.js`)

**Interfaces:**
- Consumes: Tasks 2–5 functions.
- Produces (Charges tab, top to bottom):
  - **Insurance** card: shows `Self-pay` or insurer, policy, `Cover 80%`, `Limit EGP 50,000` / `No limit`; finance gets an Edit form (title `Edit insurance`) unless locked (then `Locked — invoice issued`).
  - **Pre-approvals** card: table scope / requested / status / approved / reference, `Other insurer` tag where it does not apply; finance: `Request pre-approval` form, `Record answer` per row; reminder list `Planned operations without pre-approval`.
  - **Not yet invoiced** card: Part 1 grouped bill using `billable` pending quantities; voided rows struck through with reason; finance: `Void` (reason select) / `Undo void` per row, `Add manual line` form, `Remove` on manual rows; `Preview split` shows draftInvoice totals, adjustments, blockers; `Issue invoice` button (disabled with blocker text when blocked).
  - **Invoices** card per invoice: number, date, status chip (`Issued`, `Paid`, `Cancelled`), frozen lines and adjustments, totals, payments table (receipt no, payer, method, amount, by, `Reversed` tag), owed per payer; finance: `Record payment` form, `Reverse` (eligible only), `Print receipt` link, `Cancel invoice` (latest only, reason select).
  - Admin sees everything read-only.
  - Receipt page `#/receipt/:id` (finance, admin; else `Your role cannot view receipts`): spec's fields, `Reversed` banner when reversed, Print button (`window.print()`), styled like `consent-print`.

- [ ] **Step 1: Failing UI tests** — role visibility (finance actions, admin read-only, nurse refused), lock text, issue invoice from the tab, void then preview, record and reverse payment, receipt page content, no `null`/`undefined`/`NaN` in rendered text.
- [ ] **Step 2–4.**
- [ ] **Step 5: Commit** `Add finance blocks to the Charges tab and the receipt page`.

### Task 7: Accounts page, nav, seed, README, smoke

**Files:**
- Create: `hospital/src/ui/accounts.js`
- Modify: `hospital/src/ui/app.js` (route `#/accounts`, nav link `Accounts` for `viewAccounts`, finance `defaultPath` → `/accounts`), `hospital/src/seed.js`, `hospital/README.md`, `hospital/tests/seed.test.js`, `hospital/tests/e2e/smoke.mjs`
- Test: `hospital/tests/accounts-ui.test.js`

**Interfaces:**
- Produces: Accounts page — filter select (`All`, `Patients`, `Insurers`, each insurer), bucket totals, table (invoice no, patient link to `#/patient/<id>/charges`, payer, issued, owed, bucket), `No unpaid accounts` empty state.
- Seed (through the domain functions, times relative to `db.now()`): most patients insured across the four insurers, at least one self-pay; one approved and one partial pre-approval on seeded cases; a discharged patient with an issued, part-paid invoice; an invoice issued ≥ 45 days before now still unpaid (bucket `31–60 days` or later); one void and one manual line on a current patient. Earlier seeded flows and earlier smoke steps unaffected; seed tests pass at 07:00, 19:00, 00:05.
- README: Finance login row (`F7001`), role table row, a Finance section (insurance, pre-approval does not block surgery, invoices freeze, corrections, cancel rules, payments and receipts, accounts ages).
- Smoke: sign in as F7001 → lands on Accounts; open a patient's Charges tab; issue an invoice; record a payment; open the receipt.

- [ ] **Step 1: Failing tests** — accounts UI filter and totals; seed invariants (pre-approval statuses, an aged unpaid invoice, payments ≤ shares, invoice numbers unique).
- [ ] **Step 2–4:** include smoke runs (3×, all ok).
- [ ] **Step 5: Commit** `Add the accounts page, finance sample data, README and smoke steps`.
