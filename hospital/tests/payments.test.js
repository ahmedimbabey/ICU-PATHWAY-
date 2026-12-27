import { test } from 'node:test';
import assert from 'node:assert/strict';
import { owed, receiptBalance, recordPayment, reversePayment, paymentsFor } from '../src/domain/payments.js';
import { issueInvoice, cancelInvoice } from '../src/domain/invoices.js';
import { setInsurance } from '../src/domain/insurance.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { STARTING_PRICES } from '../src/data/prices.js';
import { makeDb, DOC, ADMIN } from './helpers.js';

const FIN = { id: 'fin-1', name: 'Finance Nadia Crane', role: 'finance' };
const FIN2 = { id: 'fin-2', name: 'Finance Nadia Crane', role: 'finance' };
const BY = { id: FIN.id, name: FIN.name, role: FIN.role };
const local = (day, hour, minute = 0, year = 2026) => new Date(year, year === 2026 ? 11 : 0, day, hour, minute);
const INSURED = { type: 'insured', insurerId: 'ins-nile', policyNo: 'NH-12345', coverPct: 80, cap: null };

// Two ICU days at EGP 6,000 invoiced: 9,600 for the insurer and 2,400 for the patient, or all 12,000 if self-pay.
function setup(insurance = INSURED) {
  const { db, setNow } = makeDb(local(20, 8));
  db.state.prices = structuredClone(STARTING_PRICES);
  const pid = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Gallstones', attending: DOC.name, unit: 'icu', bed: '1',
  }).id;
  setNow(local(22, 9));
  if (insurance) setInsurance(db, FIN, pid, insurance);
  const invoiceId = issueInvoice(db, FIN, pid);
  return { db, setNow, pid, invoiceId };
}

const invoiceOf = s => s.db.state.invoices.find(i => i.id === s.invoiceId);
const left = s => owed(s.db, invoiceOf(s));
const pay = (s, patch = {}, actor = FIN) =>
  recordPayment(s.db, actor, s.invoiceId, { payer: 'patient', method: 'Cash', amount: 1000, ...patch });
const last = s => s.db.state.audit.at(-1);

test('a payment is stored with the next receipt number of the year', () => {
  const s = setup();
  assert.deepEqual(left(s), { patient: 2400, insurer: 9600 });
  const before = s.db.state.audit.length;
  const id = pay(s, { method: 'Card', extra: 'ignored' });
  assert.match(id, /^pay-/);
  assert.deepEqual(s.db.state.payments, [{
    id, receiptNo: 'RCT-2026-0001', invoiceId: s.invoiceId, patientId: s.pid, payer: 'patient', method: 'Card',
    amount: 1000, at: local(22, 9).toISOString(), by: BY, reversed: null,
  }]);
  assert.equal(s.db.state.audit.length, before + 1);
  assert.equal(last(s).summary, 'Payment recorded: RCT-2026-0001');
  assert.equal(last(s).patientId, s.pid);
  assert.deepEqual(left(s), { patient: 1400, insurer: 9600 });
  pay(s, { payer: 'insurer', method: 'Bank transfer' });
  assert.equal(s.db.state.payments[1].receiptNo, 'RCT-2026-0002');
  s.setNow(local(2, 9, 0, 2027));
  pay(s);
  assert.equal(s.db.state.payments[2].receiptNo, 'RCT-2027-0001');
  assert.deepEqual(s.db.state.receiptSeq, { 2026: 2, 2027: 1 });
});

test('a payment above what that payer still owes is refused with the exact amount', () => {
  const s = setup();
  pay(s);
  const before = s.db.state.audit.length;
  assert.throws(() => pay(s, { amount: 1401 }), { message: 'More than is owed (EGP 1,400)' });
  assert.throws(() => pay(s, { payer: 'insurer', amount: 9601 }), { message: 'More than is owed (EGP 9,600)' });
  pay(s, { amount: 1400 });
  assert.throws(() => pay(s, { amount: 1 }), { message: 'More than is owed (EGP 0)' });
  assert.equal(s.db.state.audit.length, before + 1);
  assert.deepEqual(s.db.state.receiptSeq, { 2026: 2 });
});

test('bad payments are refused before anything is written', () => {
  const s = setup();
  const before = s.db.state.audit.length;
  for (const amount of [0, -5, 1.5, '100', null, undefined, NaN]) {
    assert.throws(() => pay(s, { amount }), { message: 'Amount must be a whole amount of at least 1' });
  }
  assert.throws(() => pay(s, { payer: 'Patient' }), { message: 'Unknown payer' });
  assert.throws(() => pay(s, { method: 'Cheque' }), { message: 'Unknown payment method' });
  assert.throws(() => recordPayment(s.db, FIN, 'inv-999', { payer: 'patient', method: 'Cash', amount: 1 }),
    { message: 'Unknown invoice' });
  assert.throws(() => pay(s, {}, ADMIN), /admin cannot payment/);
  assert.equal(s.db.state.audit.length, before);
  assert.deepEqual(s.db.state.payments, []);
});

test('a self-pay invoice has no insurer, and a cancelled one takes no payment', () => {
  const s = setup(null);
  assert.deepEqual(left(s), { patient: 12000, insurer: 0 });
  assert.throws(() => pay(s, { payer: 'insurer' }), { message: 'No insurer on this invoice' });
  cancelInvoice(s.db, FIN, s.invoiceId, 'Issued in error');
  assert.throws(() => pay(s), { message: 'Invoice is cancelled' });
  assert.deepEqual(s.db.state.payments, []);
});

test('the invoice is paid once both shares are, and finance works on a discharged record', () => {
  const s = setup();
  dischargePatient(s.db, DOC, s.pid, 'Home');
  pay(s, { amount: 2400 });
  assert.equal(invoiceOf(s).status, 'issued');
  const id = pay(s, { payer: 'insurer', amount: 9600 });
  assert.equal(invoiceOf(s).status, 'paid');
  assert.deepEqual(left(s), { patient: 0, insurer: 0 });
  reversePayment(s.db, FIN, id);
  assert.equal(invoiceOf(s).status, 'issued');
  assert.deepEqual(left(s), { patient: 0, insurer: 9600 });
  const self = setup(null);
  pay(self, { amount: 12000 });
  assert.equal(invoiceOf(self).status, 'paid');
});

test('a reversed payment keeps its receipt and no longer counts', () => {
  const s = setup();
  const id = pay(s);
  s.setNow(local(22, 11)); // two hours to the minute
  reversePayment(s.db, FIN, id);
  const stored = s.db.state.payments[0];
  assert.deepEqual(stored.reversed, { at: local(22, 11).toISOString(), by: BY, reason: 'Recorded in error' });
  assert.equal(stored.receiptNo, 'RCT-2026-0001');
  assert.equal(last(s).summary, 'Payment reversed: RCT-2026-0001');
  assert.equal(last(s).patientId, s.pid);
  assert.deepEqual(left(s), { patient: 2400, insurer: 9600 });
  assert.throws(() => reversePayment(s.db, FIN, id), { message: 'Already reversed' });
  cancelInvoice(s.db, FIN, s.invoiceId, 'Issued in error'); // the only payment is reversed
  assert.equal(invoiceOf(s).status, 'cancelled');
});

test('only the person who recorded a payment reverses it, within 2 hours', () => {
  const s = setup();
  const id = pay(s);
  const before = s.db.state.audit.length;
  assert.throws(() => reversePayment(s.db, FIN2, id), { message: 'Only the person who logged it can reverse it' });
  assert.throws(() => reversePayment(s.db, ADMIN, id), /admin cannot payment/);
  assert.throws(() => reversePayment(s.db, FIN, 'pay-999'), { message: 'Unknown payment' });
  s.setNow(local(22, 11, 1));
  assert.throws(() => reversePayment(s.db, FIN, id), { message: 'Too late to reverse (2 hours)' });
  assert.equal(s.db.state.audit.length, before);
  assert.equal(s.db.state.payments[0].reversed, null);
});

test('paymentsFor lists the invoice\'s payments in order, as copies', () => {
  const s = setup();
  const a = pay(s);
  const b = pay(s, { payer: 'insurer' });
  s.db.state.payments.push({ id: 'pay-other', invoiceId: 'inv-other', reversed: null });
  const list = paymentsFor(s.db, s.invoiceId);
  assert.deepEqual(list.map(p => p.id), [a, b]);
  list[0].amount = 1;
  assert.equal(s.db.state.payments[0].amount, 1000);
});

test('a receipt keeps the balance of its share at the time of the payment', () => {
  const s = setup();
  const record = id => s.db.state.payments.find(p => p.id === id);
  const balance = id => receiptBalance(s.db, record(id));
  const first = pay(s);
  pay(s, { payer: 'insurer', amount: 500 });
  assert.equal(balance(first), 1400);
  s.setNow(local(22, 9, 10));
  const second = pay(s, { amount: 400 });
  assert.equal(balance(first), 1400);
  assert.equal(balance(second), 1000);
  s.setNow(local(22, 9, 20));
  reversePayment(s.db, FIN, first);
  assert.equal(balance(first), 1400, 'a reversed receipt still counts its own payment');
  assert.equal(balance(second), 1000, 'a later reversal does not change it');
  s.setNow(local(22, 9, 30));
  const third = pay(s, { amount: 100 });
  assert.equal(balance(third), 1900, 'a payment reversed before this one was taken is left out');
});
