# Hospital prototype — Finance: insurance, invoices and payments (Part 2 of billing)

Status: design, awaiting approval. Sample data only; insurers, policies and amounts are invented.

## Intent

Part 1 gave every patient record a running bill worked out from the chart, visible to admin only. Part 2 turns that estimate into money owed and money received:

- a finance login;
- each patient's insurance (or self-pay);
- pre-approval for planned operations and ICU stays;
- invoices that freeze the bill and split it into the insurer's share and the patient's share;
- payments with printable receipts;
- a list of who still owes money, by age;
- voids and manual lines, so finance can correct the bill before it is invoiced.

Why: so the bill the clinical team builds by documenting care can be invoiced, split with insurers, and collected, and so finance can see what is outstanding.

## Goals

- A `finance` role and one sample finance account.
- Insurance per patient record, changeable until the first invoice.
- Pre-approvals that limit what the insurer pays for one operation or one ICU stay.
- Invoices with numbers, frozen lines and a frozen split; a second invoice for anything charged after the first.
- Payments per invoice and payer, with receipt numbers and a printable receipt.
- An unpaid accounts page with age buckets.
- Voids and manual lines on not-yet-invoiced charges, reasons from fixed lists.

## Non-goals

- Blocking clinical work on money. **Owner's choice (b):** a missing or declined pre-approval never stops an operation or an admission; it only changes the split.
- Credit notes, refunds and overpayments (a payment above what is owed is refused).
- Claims submission to insurers, insurer portals, real tariffs, tax/VAT, discounts by percentage.
- Free-text lines or free-text reasons.
- Showing money to clinical staff.

## Approaches (decided earlier)

1. Store each charge as it happens — double bookkeeping, every clinical action writes money.
2. Separate finance entry — finance retypes what the chart says.
3. **Chosen (owner, Part 1):** the bill is worked out from the chart until an invoice is issued; issuing freezes the lines, prices and split. Part 2 adds what the freeze needs: a stable key on every bill line.

## Roles and permissions

New role `finance` (label `Finance`), account `fin-1`, login `F7001`, name `Finance Nadia Crane`.

| Permission | Roles |
|---|---|
| `viewCharges` | admin, finance (was admin) |
| `insurance` | finance |
| `preapproval` | finance |
| `invoice` (issue, cancel) | finance |
| `payment` (record, reverse) | finance |
| `adjustBill` (void, manual line) | finance |
| `viewAccounts` | finance, admin |

Admin keeps `prices`. Admin sees the Charges tab and the Accounts page read-only.

## Stable line keys (change to Part 1's `chargesFor`)

Every bill line gets `key`, unique within one patient's bill and stable over time:

- bed day: `bed:<unit>|<stay from>` (the merged unit stay's start);
- ER visit: `visit:er|<ER record arrival>` or `visit:er|<stay from>` for an untriaged stay;
- lab/imaging/consult: `order|<order id>`;
- dose: `dose|<dose id>`; infusion: `inf|<order id>`;
- procedure: `proc|<procedure id>`;
- case lines: `case|<case id>|<code>` (op, theatre time, anaesthesia, recovery);
- specimen: `specimen|<specimen id>|<code>`;
- supply: `sup|<use id>`; equipment: `eq|<assignment id>`;
- manual line: `manual|<manual line id>`.

Lines that grow (bed days of an open stay, open equipment, running infusions) keep their key while their quantity grows.

`chargesFor` also gains `caseId` on case lines and case supply lines, and `unit: 'icu'` on ICU bed lines, so pre-approvals can find their lines.

## Insurance

Stored on the patient record as `insurance`:

- `{ type: 'self' }` (the default when nothing is recorded), or
- `{ type: 'insured', insurerId, policyNo, coverPct, cap }`
  - insurer from a fixed sample list of four fictional insurers (`src/data/insurers.js`);
  - policy number: 4–20 letters, digits or dashes;
  - cover: whole percent 1–100 (the patient pays the rest — the co-pay);
  - cap: whole EGP 1–10,000,000, or none.

Finance can change it until the patient's first invoice is issued; after that it is locked (cancelling every invoice unlocks it).

## Pre-approvals

A pre-approval covers one **scope**:

- `case|<case id>` — one operation (its op, theatre time, anaesthesia, recovery and case supplies);
- `icu|<stay from>` — one ICU stay (its ICU bed days).

Record: `{ id, patientId, scope, requested, status, approved, ref, at, by, decidedAt, decidedBy }`.

- Finance records a request (amount requested, whole EGP) — status `requested`.
- Finance records the insurer's answer: `approved` (approved = requested), `partial` (approved amount below requested) or `declined` (approved 0), with the insurer's reference (4–20 letters, digits or dashes) for approved/partial.
- One pre-approval per scope per insurer. Its answer can be recorded or changed until an invoice that is not cancelled applies it to lines of its scope; from then on it is locked — "Pre-approval is settled on <invoice no>" — and changing it means cancelling that invoice (only possible before payments). The limits are counted across all of the record's invoices. A scope invoiced before any pre-approval was recorded for it had no limit; a later pre-approval limits only lines invoiced after it (its first answer can still be recorded, since no invoice applied it).
- Only for insured patients. A pre-approval belongs to the insurer it was made with: it applies only while that is the patient's insurer (otherwise it shows "Other insurer" and is ignored).

Effect on the split (no effect on what is clinically done):

- `requested` (undecided): issuing is refused while an applying pre-approval is undecided and the invoice would hold lines of its scope — "Pre-approval awaiting the insurer — record the answer first". (Without refunds, an answer that arrived after the invoice could not be settled.)
- A scope with no pre-approval record: normal cover applies.
- The Charges tab's pre-approvals block lists planned (non-Emergency), not-cancelled operations of this record with no pre-approval, as a reminder.

## The split

For an insured patient, on the lines being invoiced:

1. Each line's insurer part = round(amount × cover% / 100), whole EGP, halves up.
2. For each pre-approval scope: the insurer's total for that scope's lines is limited to the approved amount minus what earlier invoices already gave the insurer for that scope (0 if declined or undecided). The excess moves to the patient as an adjustment row: "Above pre-approved amount — <operation name>" or "— ICU stay from <date>".
3. Across the invoice (and earlier invoices of this record): the insurer's total is limited to the cap minus what earlier invoices gave the insurer. Excess moves to the patient as "Above policy limit".
4. Patient share = invoice total − insurer share.

Self-pay: insurer share 0.

Per-line insurer parts are frozen as computed in step 1; the limits in steps 2–3 appear only as adjustment rows, and balances come from the two totals.

The invoice shows per-line amount and insurer part, the adjustment rows, and the two totals.

## Voids and manual lines (before invoicing only)

- **Void** a running-bill line by key (for a line that grows, the void covers only the part not yet invoiced: it records the invoiced quantity it was made over, and if invoices are cancelled later, the quantity up to that is to be invoiced again and not voided), reason from: `Logged in error`, `Duplicate`, `Included in another charge`, `Waived by management`. A voided line shows struck through with its reason and is left out of invoices. Undo void: by finance, any time before invoicing.
- **Manual line**: a price-list item (any code), quantity 1–50, date (today or earlier during the record), reason from: `Additional procedure`, `Late charge`, `Correction`. Priced from the price list like any line; can be removed before invoicing.
- Neither is possible on a line already invoiced.

## Invoices

- Finance issues an invoice from the Charges tab. It includes every priced, not-voided line not yet invoiced, and for growing lines the quantity added since the last invoice (same key, quantity difference).
- **Charges that went down** after an invoice (a reversed supply use, a cancelled order, an equipment assignment reversed): the next invoice carries a correction row per affected key with the negative quantity difference (a key that vanished counts its whole invoiced quantity), priced at the frozen price, and a negative insurer part in proportion. If that would make the next invoice's total negative, issuing is refused: "Charges fell after <invoice no> — cancel it and re-issue". A negative insurer or patient share (with a total of 0 or more) is refused too: "A share would be negative — cancel <invoice no> and re-issue". When the latest invoice that stands has unreversed payments, so it cannot be cancelled yet, the messages name that instead: "Charges fell after <invoice no>, which has payments — reverse them first" and "A share would be negative — <invoice no> has payments; reverse them first".
- Added quantity on a growing line is priced at today's price.
- Unpriced lines block issuing ("2 lines are not priced — price them or void them").
- An invoice with no lines cannot be issued.
- Number `INV-<year>-<4 digits>`, one sequence per year.
- Frozen: date issued, issued by, the lines (key, date, name, code, qty, unit price, amount, insurer part), adjustment rows, insurance snapshot, totals.
- Status: `issued` → `paid` (both shares fully paid) or `cancelled`. An invoice whose total is 0 (corrections netting out) is `paid` when issued.
- **Cancel**: finance, only the record's latest invoice that is not cancelled, and only while no unreversed payment is recorded on it, reason from `Issued in error`, `Insurance changed`, `Charges corrected`. Its lines become uninvoiced again.
- Issuing does not require discharge; the usual moment is at discharge. A patient may have several invoices.

## Payments and receipts

- Record against one invoice and one payer (`Patient` or `<insurer name>`): method `Cash`, `Card`, `Bank transfer`; amount whole EGP 1 up to what that payer still owes on the invoice; date-time now.
- Receipt number `RCT-<year>-<4 digits>`.
- Printable receipt page (same style as the consent print page): hospital header, receipt number, date, patient name, MRN, invoice number, payer, method, amount, received by, balance remaining on that share.
- **Reverse** a payment: the person who recorded it, within 2 hours (Part 1's reversal rule), reason `Recorded in error`; the receipt shows "Reversed". A reversed payment no longer counts towards the balance; a `paid` invoice goes back to `issued`.

## Screens

- **Charges tab** (admin, finance):
  - Insurance block (finance edits).
  - Pre-approvals block: per scope, status, amounts, reference; "Request" and "Record answer" for finance ("Settled on <invoice no>" once an invoice applies it); reminder list of planned operations with none.
  - Running bill — not yet invoiced: as Part 1, with Void / Undo void per line and Add manual line (finance), and a "Preview split".
  - Invoices: each invoice with its frozen lines, split, payments, balances, and Record payment / Print receipt / Cancel (finance).
- **Accounts page** `#/accounts` (finance, admin): one row per invoice with an outstanding share — invoice number, patient, payer, issued date, amount owed, age bucket (`0–30 days`, `31–60 days`, `Over 60 days`); filter by payer (patients / insurers / one insurer); bucket totals; link to the chart's Charges tab.
- **Receipt print page** `#/receipt/:id` (finance, admin).
- Nav: Accounts link for finance and admin. Finance's home after login is the Accounts page.

## Audit (fixed strings, no names, no amounts)

`Insurance recorded`, `Pre-approval requested`, `Pre-approval answered: <approved|partial|declined>`, `Charge voided: <reason>`, `Void undone`, `Manual charge added: <price-list name>`, `Manual charge removed`, `Invoice issued: <invoice no>`, `Invoice cancelled: <invoice no>`, `Payment recorded: <receipt no>`, `Payment reversed: <receipt no>`.

## Data

Storage version 8. New: `patient.insurance`, `preapprovals`, `voids` (`{ patientId, key, reason, fromQty, at, by }`), `manualLines`, `invoices`, `payments`, `invoiceSeq` and `receiptSeq` (per year). Seed via the domain functions:

- most patients insured with different insurers and cover; at least one self-pay;
- one approved and one partial pre-approval on seeded cases;
- a discharged patient with an issued, part-paid invoice, and one older unpaid invoice that lands in a later age bucket;
- one void and one manual line on a current patient.

## Rules recap

- Money never blocks clinical work.
- Whole EGP everywhere; `formatEGP`.
- Frozen means frozen: price changes, later documentation and insurance edits never change an issued invoice.
- Payments never exceed what is owed.
- Everything changes through `db.commit`; refusals inline; audit fixed strings only.

## Left to the builder

Exact layout of blocks; the four sample insurer names; how the seed places old invoices in time; test structure.
