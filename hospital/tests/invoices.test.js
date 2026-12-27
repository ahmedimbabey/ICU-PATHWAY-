import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftInvoice, issueInvoice, cancelInvoice, invoicesFor } from '../src/domain/invoices.js';
import { addManualLine, voidLine, billable } from '../src/domain/adjustments.js';
import { setInsurance, requestPreapproval, answerPreapproval } from '../src/domain/insurance.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { logSupply, reverseSupplyUse } from '../src/domain/supplies.js';
import { setPrice } from '../src/domain/prices.js';
import { recordPayment, reversePayment } from '../src/domain/payments.js';
import { accounts } from '../src/domain/accounts.js';
import { STARTING_PRICES } from '../src/data/prices.js';
import { SUPPLIES, STORES } from '../src/data/supplies.js';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';

const FIN = { id: 'fin-1', name: 'Finance Nadia Crane', role: 'finance' };
const BY = { id: FIN.id, name: FIN.name, role: FIN.role };
const local = (day, hour, month = 11, year = 2026) => new Date(year, month, day, hour);
const iso = (...a) => local(...a).toISOString();
const BED = `bed:icu|${iso(20, 8)}`;
const ICU_SCOPE = `icu|${iso(20, 8)}`;
const INSURED = { type: 'insured', insurerId: 'ins-nile', policyNo: 'NH-12345', coverPct: 80, cap: null };

// An ICU patient admitted on 20 December at 08:00; on the 22nd at 09:00 that is two ICU days (EGP 6,000 each).
function setup() {
  const { db, setNow } = makeDb(local(20, 8));
  db.state.prices = structuredClone(STARTING_PRICES);
  for (const store of Object.keys(STORES)) db.state.stock[store] = Object.fromEntries(SUPPLIES.map(s => [s.id, 20]));
  const pid = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Gallstones', attending: DOC.name, unit: 'icu', bed: '1',
  }).id;
  setNow(local(22, 9));
  return { db, setNow, pid };
}

const insured = (patch = {}) => {
  const s = setup();
  setInsurance(s.db, FIN, s.pid, { ...INSURED, ...patch });
  return s;
};
const issue = s => issueInvoice(s.db, FIN, s.pid);
const byId = (s, id) => s.db.state.invoices.find(i => i.id === id);
const cancel = (s, id, reason = 'Issued in error') => cancelInvoice(s.db, FIN, id, reason);
const manual = (s, code = 'lab:CBC', qty = 1, date = iso(21, 12)) =>
  addManualLine(s.db, FIN, s.pid, { code, qty, date, reason: 'Late charge' });
const useSupply = (s, qty = 2) => logSupply(s.db, NURSE, s.pid, { itemId: 'dressing_pack', qty });
const priceOf = (s, code) => s.db.state.prices.find(p => p.code === code).price;
const last = s => s.db.state.audit.at(-1);
const payment = (s, invoiceId, reversed = null) => s.db.state.payments.push({ id: 'pay-x', invoiceId, reversed });

test('a draft holds every priced line not yet invoiced, with the split', () => {
  const s = insured();
  const d = draftInvoice(s.db, s.pid);
  assert.deepEqual(d.lines, [{
    key: BED, date: iso(20, 8), code: 'bed:icu', name: 'ICU bed', qty: 2, unitPrice: 6000, amount: 12000,
    insurerPart: 9600, caseId: null, stayFrom: iso(20, 8),
  }]);
  assert.deepEqual([d.total, d.insurerShare, d.patientShare], [12000, 9600, 2400]);
  assert.deepEqual([d.adjustments, d.blockers], [[], []]);
  assert.deepEqual(d.insurance, { ...INSURED, insurerName: 'Nile Health Assurance' });
  assert.deepEqual(s.db.state.invoices, []);
});

test('issuing freezes the draft under the next number of the year', () => {
  const s = insured();
  const before = s.db.state.audit.length;
  const draft = draftInvoice(s.db, s.pid);
  const id = issue(s);
  assert.match(id, /^inv-/);
  const inv = byId(s, id);
  assert.deepEqual(inv, {
    id, number: 'INV-2026-0001', patientId: s.pid, issuedAt: iso(22, 9), issuedBy: BY,
    lines: draft.lines, adjustments: [], insurance: draft.insurance, total: 12000, insurerShare: 9600,
    patientShare: 2400, scopeParts: {}, scopeInsurer: {}, insurerBeforeCap: 9600, status: 'issued', cancelled: null,
  });
  assert.equal(s.db.state.audit.length, before + 1);
  assert.equal(last(s).summary, 'Invoice issued: INV-2026-0001');
  assert.equal(last(s).patientId, s.pid);
  manual(s);
  assert.equal(byId(s, issue(s)).number, 'INV-2026-0002');
  s.setNow(local(2, 9, 0, 2027));
  manual(s, 'lab:CBC', 1, iso(1, 12, 0, 2027));
  assert.equal(byId(s, issue(s)).number, 'INV-2027-0001');
  assert.deepEqual(s.db.state.invoiceSeq, { 2026: 2, 2027: 1 });
});

test('a self-pay invoice is all the patient\'s', () => {
  const s = setup();
  const inv = byId(s, issue(s));
  assert.deepEqual(inv.insurance, { type: 'self' });
  assert.deepEqual([inv.total, inv.insurerShare, inv.patientShare], [12000, 0, 12000]);
  assert.equal(inv.lines[0].insurerPart, 0);
});

test('only finance issues and cancels, and finance works on a discharged record', () => {
  const s = insured();
  assert.throws(() => issueInvoice(s.db, ADMIN, s.pid), /Not permitted: admin cannot invoice/);
  assert.throws(() => issueInvoice(s.db, FIN, 'p-999'));
  dischargePatient(s.db, DOC, s.pid, 'Home');
  const id = issue(s);
  assert.throws(() => cancelInvoice(s.db, ADMIN, id, 'Issued in error'), /Not permitted: admin cannot invoice/);
  assert.equal(byId(s, id).status, 'issued');
  cancel(s, id);
  assert.equal(byId(s, id).status, 'cancelled');
});

test('an issued invoice does not change with prices, documentation or insurance', () => {
  const s = insured();
  const id = issue(s);
  const frozen = structuredClone(byId(s, id));
  setPrice(s.db, ADMIN, 'bed:icu', 9000);
  manual(s);
  useSupply(s);
  s.setNow(local(26, 9));
  draftInvoice(s.db, s.pid);
  assert.deepEqual(byId(s, id), frozen);
  assert.deepEqual(invoicesFor(s.db, s.pid), [frozen]);
});

test('the second invoice of a growing ICU stay bills only the added days, at today\'s price', () => {
  const s = insured();
  issue(s);
  setPrice(s.db, ADMIN, 'bed:icu', 7000);
  s.setNow(local(24, 9));
  const d = draftInvoice(s.db, s.pid);
  assert.deepEqual(d.lines.map(l => [l.key, l.qty, l.unitPrice, l.amount]), [[BED, 2, 7000, 14000]]);
  const second = byId(s, issue(s));
  assert.equal(second.total, 14000);
  assert.equal(byId(s, s.db.state.invoices[0].id).lines[0].unitPrice, 6000);
  assert.equal(billable(s.db, s.pid).lines[0].pendingQty, 0);
});

test('a charge that falls after invoicing comes back as a correction at the frozen price', () => {
  const s = insured();
  const use = useSupply(s);
  const unit = priceOf(s, 'sup:dressing_pack');
  issue(s);
  setPrice(s.db, ADMIN, 'sup:dressing_pack', unit + 100);
  reverseSupplyUse(s.db, NURSE, use);
  s.setNow(local(23, 9));
  const d = draftInvoice(s.db, s.pid);
  assert.deepEqual(d.lines.map(l => [l.key, l.name, l.qty, l.unitPrice, l.amount]), [
    [BED, 'ICU bed', 1, 6000, 6000],
    [`sup|${use}`, 'Correction — Dressing pack', -2, unit, -2 * unit],
  ]);
  const correction = d.lines[1];
  assert.equal(correction.insurerPart, -Math.round(2 * unit * 0.8));
  assert.deepEqual([correction.code, correction.caseId, correction.stayFrom], ['sup:dressing_pack', null, null]);
  assert.deepEqual(d.blockers, []);
  const inv = byId(s, issue(s));
  assert.equal(inv.total, 6000 - 2 * unit);
  assert.equal(billable(s.db, s.pid).lines.some(l => l.key === `sup|${use}`), false);
  s.setNow(local(23, 10));
  assert.deepEqual(draftInvoice(s.db, s.pid).blockers, ['Nothing to invoice']);
});

test('an invoice whose total would be negative is refused', () => {
  const s = insured();
  const use = useSupply(s);
  const first = byId(s, issue(s));
  reverseSupplyUse(s.db, NURSE, use);
  const d = draftInvoice(s.db, s.pid);
  assert.ok(d.total < 0);
  assert.deepEqual(d.blockers, ['Charges fell after INV-2026-0001 — cancel it and re-issue']);
  const before = s.db.state.audit.length;
  assert.throws(() => issue(s), { message: 'Charges fell after INV-2026-0001 — cancel it and re-issue' });
  assert.equal(s.db.state.audit.length, before);
  assert.equal(s.db.state.invoices.length, 1);
  cancel(s, first.id, 'Charges corrected');
  assert.equal(byId(s, issue(s)).total, 12000);
});

test('unpriced lines block issuing, counted in the message', () => {
  const s = insured();
  manual(s);
  s.db.state.prices = s.db.state.prices.filter(p => p.code !== 'bed:icu');
  assert.deepEqual(draftInvoice(s.db, s.pid).blockers, ['1 line is not priced — price it or void it']);
  s.db.state.prices = s.db.state.prices.filter(p => p.code !== 'lab:CBC');
  assert.deepEqual(draftInvoice(s.db, s.pid).blockers,
    ['2 lines are not priced — price them or void them', 'Nothing to invoice']);
  assert.throws(() => issue(s), { message: '2 lines are not priced — price them or void them' });
  assert.deepEqual(s.db.state.invoices, []);
});

test('a voided line is left out; with nothing left there is nothing to invoice', () => {
  const s = insured();
  manual(s);
  voidLine(s.db, FIN, s.pid, BED, 'Duplicate');
  assert.deepEqual(draftInvoice(s.db, s.pid).lines.map(l => l.code), ['lab:CBC']);
  s.db.state.prices = s.db.state.prices.filter(p => p.code !== 'bed:icu'); // a voided line needs no price
  assert.deepEqual(draftInvoice(s.db, s.pid).blockers, []);
  issue(s);
  assert.deepEqual(draftInvoice(s.db, s.pid).blockers, ['Nothing to invoice']);
  assert.throws(() => issue(s), { message: 'Nothing to invoice' });
});

const AWAITING = 'Pre-approval awaiting the insurer — record the answer first';

test('a pre-approval\'s limit holds across invoices, and an undecided one blocks issuing', () => {
  const s = insured({ coverPct: 100 });
  const pa = requestPreapproval(s.db, FIN, s.pid, { scope: ICU_SCOPE, requested: 20000 });
  const d = draftInvoice(s.db, s.pid);
  assert.deepEqual(d.blockers, [AWAITING]);
  assert.deepEqual(d.adjustments, [{ label: `Above pre-approved amount — ICU stay from 2026-12-20`, amount: 12000 }]);
  assert.throws(() => issue(s), { message: AWAITING });
  assert.deepEqual(s.db.state.invoices, []);
  answerPreapproval(s.db, FIN, pa.id, { status: 'partial', approved: 15000, ref: 'REF-001' });
  const first = byId(s, issue(s));
  assert.deepEqual([first.insurerShare, first.adjustments, first.scopeParts, first.scopeInsurer],
    [12000, [], { [ICU_SCOPE]: 12000 }, { [ICU_SCOPE]: 12000 }]);
  s.setNow(local(24, 9));
  const second = byId(s, issue(s));
  assert.deepEqual(second.adjustments, [{ label: 'Above pre-approved amount — ICU stay from 2026-12-20', amount: 9000 }]);
  assert.deepEqual([second.insurerShare, second.patientShare, second.scopeInsurer], [3000, 9000, { [ICU_SCOPE]: 3000 }]);
});

test('an undecided pre-approval blocks only while its scope has lines on the draft and it applies', () => {
  const s = insured();
  requestPreapproval(s.db, FIN, s.pid, { scope: ICU_SCOPE, requested: 20000 });
  voidLine(s.db, FIN, s.pid, BED, 'Duplicate');
  manual(s);
  assert.deepEqual(draftInvoice(s.db, s.pid).blockers, []);
  const other = insured();
  requestPreapproval(other.db, FIN, other.pid, { scope: ICU_SCOPE, requested: 20000 });
  setInsurance(other.db, FIN, other.pid, { ...INSURED, insurerId: 'ins-delta' });
  assert.deepEqual(draftInvoice(other.db, other.pid).blockers, []);
});

test('the policy cap holds across invoices; a cancelled invoice no longer counts', () => {
  const s = insured({ coverPct: 100, cap: 15000 });
  const first = byId(s, issue(s));
  assert.equal(first.insurerShare, 12000);
  s.setNow(local(24, 9));
  const d = draftInvoice(s.db, s.pid);
  assert.deepEqual(d.adjustments, [{ label: 'Above policy limit', amount: 9000 }]);
  assert.deepEqual([d.insurerShare, d.patientShare], [3000, 9000]);
  const second = byId(s, issue(s));
  cancel(s, second.id);
  cancel(s, first.id);
  const all = draftInvoice(s.db, s.pid);
  assert.deepEqual([all.total, all.insurerShare, all.adjustments],
    [24000, 15000, [{ label: 'Above policy limit', amount: 9000 }]]);
});

test('only the latest standing invoice can be cancelled, and not while it has payments', () => {
  const s = insured();
  const first = issue(s);
  manual(s);
  const second = issue(s);
  const before = s.db.state.audit.length;
  assert.throws(() => cancel(s, first), { message: 'Only the latest invoice can be cancelled' });
  payment(s, second, { at: iso(22, 9) });
  payment(s, second);
  assert.throws(() => cancel(s, second), { message: 'Invoice has payments' });
  for (const reason of ['Other', 'Recorded in error', undefined]) {
    assert.throws(() => cancelInvoice(s.db, FIN, second, reason), { message: 'Unknown reason' });
  }
  assert.throws(() => cancel(s, 'inv-999'), { message: 'Unknown invoice' });
  assert.equal(s.db.state.audit.length, before);
  s.db.state.payments.pop(); // only the reversed one is left
  cancel(s, second, 'Insurance changed');
  assert.deepEqual(byId(s, second).cancelled, { at: iso(22, 9), by: BY, reason: 'Insurance changed' });
  assert.equal(byId(s, second).status, 'cancelled');
  assert.equal(last(s).summary, 'Invoice cancelled: INV-2026-0002');
  assert.equal(last(s).patientId, s.pid);
  assert.throws(() => cancel(s, second), { message: 'Only the latest invoice can be cancelled' });
  cancel(s, first, 'Charges corrected');
  assert.equal(byId(s, first).status, 'cancelled');
});

test('a cancelled invoice\'s lines are pending again, and the insurance lock lifts when none stands', () => {
  const s = insured();
  const first = issue(s);
  manual(s);
  const second = issue(s);
  assert.throws(() => setInsurance(s.db, FIN, s.pid, { type: 'self' }), { message: 'Invoice exists — insurance is locked' });
  cancel(s, second);
  assert.deepEqual(draftInvoice(s.db, s.pid).lines.map(l => l.code), ['lab:CBC']);
  assert.throws(() => setInsurance(s.db, FIN, s.pid, { type: 'self' }), { message: 'Invoice exists — insurance is locked' });
  cancel(s, first);
  assert.deepEqual(draftInvoice(s.db, s.pid).lines.map(l => l.code), ['bed:icu', 'lab:CBC']);
  setInsurance(s.db, FIN, s.pid, { type: 'self' });
  const third = byId(s, issue(s));
  assert.deepEqual([third.number, third.insurance, third.insurerShare], ['INV-2026-0003', { type: 'self' }, 0]);
});

test('invoicesFor lists the record\'s invoices in issue order, as copies', () => {
  const s = insured();
  const other = admitPatient(s.db, DOC, {
    name: 'Other Person', sex: 'M', dob: '1970-01-01', diagnosis: 'Pneumonia', attending: DOC.name, unit: 'icu', bed: '2',
  }).id;
  s.setNow(local(23, 9));
  const a = issue(s);
  issueInvoice(s.db, FIN, other);
  manual(s);
  const b = issue(s);
  const list = invoicesFor(s.db, s.pid);
  assert.deepEqual(list.map(i => i.id), [a, b]);
  list[0].total = 1;
  assert.notEqual(byId(s, a).total, 1);
  assert.throws(() => invoicesFor(s.db, 'p-999'));
});

// Invoices as they would be stored, for a key that left the bill (no such equipment assignment exists).
const frozenLine = (qty, unitPrice, name = 'Ventilator') => ({
  key: 'eq|gone', date: iso(20, 9), code: 'eq:ventilator', name, qty, unitPrice, amount: qty * unitPrice,
  insurerPart: 0, caseId: null, stayFrom: null,
});
const fixture = (s, number, lines) => s.db.state.invoices.push({
  id: `inv-${number}`, number, patientId: s.pid, lines, adjustments: [], insurance: { type: 'self' },
  total: 0, insurerShare: 0, patientShare: 0, status: 'issued', cancelled: null,
});

test('a vanished key gives back its quantity newest first, each at the price it was billed at', () => {
  const s = setup();
  fixture(s, 'INV-2026-0001', [frozenLine(2, 6000)]);
  fixture(s, 'INV-2026-0002', [frozenLine(2, 7000)]);
  const gone = d => d.lines.filter(l => l.key === 'eq|gone').map(l => [l.name, l.qty, l.unitPrice, l.amount]);
  s.setNow(local(30, 9)); // the bed has grown enough to keep the total positive
  assert.deepEqual(gone(draftInvoice(s.db, s.pid)), [
    ['Correction — Ventilator', -2, 7000, -14000],
    ['Correction — Ventilator', -2, 6000, -12000],
  ]);
  fixture(s, 'INV-2026-0003', [{ ...frozenLine(-1, 7000), name: 'Correction — Ventilator' }]);
  assert.deepEqual(gone(draftInvoice(s.db, s.pid)), [
    ['Correction — Ventilator', -1, 7000, -7000],
    ['Correction — Ventilator', -2, 6000, -12000],
  ]);
});

test('an invoice whose insurer or patient share would be negative is refused', () => {
  const fell = 'A share would be negative — cancel INV-2026-0001 and re-issue';
  // A declined ICU stay gives the insurer nothing for its new day, while a fall outside it takes the insurer below 0.
  const a = insured();
  const pa = requestPreapproval(a.db, FIN, a.pid, { scope: ICU_SCOPE, requested: 9000 });
  answerPreapproval(a.db, FIN, pa.id, { status: 'declined', ref: '' });
  const use = useSupply(a);
  issue(a);
  reverseSupplyUse(a.db, NURSE, use);
  a.setNow(local(23, 9));
  const probe = draftInvoice(a.db, a.pid);
  assert.ok(probe.total > 0);
  assert.ok(probe.insurerShare < 0);
  assert.deepEqual(probe.blockers, [fell]);
  assert.throws(() => issue(a), { message: fell });
  // Rounding at 50%: three EGP 1 lines give the insurer 1 each; a fall of 3 takes back 2.
  const b = insured({ coverPct: 50 });
  b.db.state.prices.push({ code: 'test:one', name: 'One', price: 1 });
  const three = logSupply(b.db, NURSE, b.pid, { itemId: 'dressing_pack', qty: 3 });
  setPrice(b.db, ADMIN, 'sup:dressing_pack', 1);
  voidLine(b.db, FIN, b.pid, BED, 'Duplicate');
  issue(b);
  reverseSupplyUse(b.db, NURSE, three);
  for (let i = 0; i < 3; i++) manual(b, 'test:one');
  const d = draftInvoice(b.db, b.pid);
  assert.deepEqual([d.total, d.insurerShare, d.patientShare], [0, 1, -1]);
  assert.deepEqual(d.blockers, [fell]);
  assert.throws(() => issue(b), { message: fell });
  assert.equal(b.db.state.invoices.length, 1);
});

test('once an invoice applies a pre-approval its answer is locked until that invoice is cancelled', () => {
  const s = insured();
  const pa = requestPreapproval(s.db, FIN, s.pid, { scope: ICU_SCOPE, requested: 20000 });
  answerPreapproval(s.db, FIN, pa.id, { status: 'approved', ref: 'REF-001' });
  const first = issue(s);
  s.setNow(local(23, 9));
  const second = issue(s);
  const settled = { message: 'Pre-approval is settled on INV-2026-0002' };
  const before = s.db.state.audit.length;
  for (const answer of [{ status: 'partial', approved: 5000, ref: 'REF-002' }, { status: 'declined' },
    { status: 'approved', ref: 'REF-001' }]) {
    assert.throws(() => answerPreapproval(s.db, FIN, pa.id, answer), settled);
  }
  assert.equal(s.db.state.audit.length, before);
  cancel(s, second);
  assert.throws(() => answerPreapproval(s.db, FIN, pa.id, { status: 'declined' }),
    { message: 'Pre-approval is settled on INV-2026-0001' });
  cancel(s, first);
  assert.equal(answerPreapproval(s.db, FIN, pa.id, { status: 'partial', approved: 5000, ref: 'REF-002' }).approved, 5000);
  assert.deepEqual([draftInvoice(s.db, s.pid).insurerShare, draftInvoice(s.db, s.pid).blockers], [5000, []]);
});

test('an invoice without lines of the scope does not lock its pre-approval', () => {
  const s = insured();
  const pa = requestPreapproval(s.db, FIN, s.pid, { scope: ICU_SCOPE, requested: 20000 });
  voidLine(s.db, FIN, s.pid, BED, 'Duplicate');
  manual(s);
  issue(s);
  assert.equal(answerPreapproval(s.db, FIN, pa.id, { status: 'declined' }).status, 'declined');
  assert.equal(answerPreapproval(s.db, FIN, pa.id, { status: 'approved', ref: 'REF-001' }).status, 'approved');
});

test('with payments on the latest invoice, a fall names the payments as what to undo', () => {
  const s = insured();
  const use = useSupply(s);
  const first = issue(s);
  const pay = recordPayment(s.db, FIN, first, { payer: 'patient', method: 'Cash', amount: 100 });
  reverseSupplyUse(s.db, NURSE, use);
  const fell = 'Charges fell after INV-2026-0001, which has payments — reverse them first';
  assert.deepEqual(draftInvoice(s.db, s.pid).blockers, [fell]);
  assert.throws(() => issue(s), { message: fell });
  reversePayment(s.db, FIN, pay);
  assert.deepEqual(draftInvoice(s.db, s.pid).blockers, ['Charges fell after INV-2026-0001 — cancel it and re-issue']);

  // A declined ICU stay gives the insurer nothing for its new day, while a fall outside it takes the insurer below 0.
  const a = insured();
  const pa = requestPreapproval(a.db, FIN, a.pid, { scope: ICU_SCOPE, requested: 9000 });
  answerPreapproval(a.db, FIN, pa.id, { status: 'declined', ref: '' });
  const used = useSupply(a);
  const inv = issue(a);
  recordPayment(a.db, FIN, inv, { payer: 'patient', method: 'Cash', amount: 100 });
  reverseSupplyUse(a.db, NURSE, used);
  a.setNow(local(23, 9));
  const share = 'A share would be negative — INV-2026-0001 has payments; reverse them first';
  assert.deepEqual(draftInvoice(a.db, a.pid).blockers, [share]);
  assert.throws(() => issue(a), { message: share });
});

test('an invoice whose total is 0 is issued as paid and owes nothing', () => {
  const s = insured();
  const use = useSupply(s);
  issue(s);
  reverseSupplyUse(s.db, NURSE, use);
  manual(s, 'sup:dressing_pack', 2);
  const d = draftInvoice(s.db, s.pid);
  assert.deepEqual([d.total, d.insurerShare, d.patientShare, d.blockers], [0, 0, 0, []]);
  const zero = byId(s, issue(s));
  assert.equal(zero.status, 'paid');
  assert.deepEqual(accounts(s.db).rows.filter(r => r.invoiceId === zero.id), []);
  cancel(s, zero.id, 'Charges corrected');
  assert.equal(byId(s, zero.id).status, 'cancelled');
});

test('a scope invoiced before its pre-approval was recorded is limited only from then on', () => {
  const s = insured({ coverPct: 100 });
  assert.equal(byId(s, issue(s)).insurerShare, 12000);
  const pa = requestPreapproval(s.db, FIN, s.pid, { scope: ICU_SCOPE, requested: 9000 });
  answerPreapproval(s.db, FIN, pa.id, { status: 'partial', approved: 4000, ref: 'REF-001' });
  s.setNow(local(23, 9));
  const d = draftInvoice(s.db, s.pid);
  assert.deepEqual(d.adjustments, [{ label: 'Above pre-approved amount — ICU stay from 2026-12-20', amount: 2000 }]);
  assert.deepEqual([d.insurerShare, d.patientShare, d.blockers], [4000, 2000, []]);
  issue(s);
  assert.throws(() => answerPreapproval(s.db, FIN, pa.id, { status: 'declined' }),
    { message: 'Pre-approval is settled on INV-2026-0002' });
});
