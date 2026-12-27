import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accounts } from '../src/domain/accounts.js';
import { setInsurance } from '../src/domain/insurance.js';
import { issueInvoice, cancelInvoice } from '../src/domain/invoices.js';
import { recordPayment, reversePayment } from '../src/domain/payments.js';
import { admitPatient } from '../src/domain/patients.js';
import { STARTING_PRICES } from '../src/data/prices.js';
import { makeDb, DOC } from './helpers.js';

const NOW = new Date(2026, 11, 20, 8);
const DAY = 24 * 3_600_000;
const ago = (days, extra = 0) => new Date(NOW.getTime() - days * DAY - extra).toISOString();
const NILE = { type: 'insured', insurerId: 'ins-nile', insurerName: 'Nile Health Assurance' };
const OTHER = { type: 'insured', insurerId: 'ins-other', insurerName: 'Other Insurer' };

// Invoices and payments as they would be stored.
function setup() {
  const { db } = makeDb(NOW);
  db.state.patients.push({ id: 'p-1', name: 'Test Person' }, { id: 'p-2', name: 'Other Person' });
  return db;
}
let n = 0;
function invoice(db, { patientId = 'p-1', issuedAt = ago(0), insurance = { type: 'self' }, insurerShare = 0,
  patientShare = 100, status = 'issued' } = {}) {
  const id = `inv-${++n}`;
  db.state.invoices.push({
    id, number: `INV-2026-${n}`, patientId, issuedAt, insurance, total: insurerShare + patientShare, insurerShare,
    patientShare, status,
  });
  return id;
}
const paid = (db, invoiceId, payer, amount, reversed = null) =>
  db.state.payments.push({ invoiceId, payer, amount, reversed });
const NONE = { '0–30 days': 0, '31–60 days': 0, 'Over 60 days': 0 };

test('one row per payer who still owes, with what is left', () => {
  const db = setup();
  const id = invoice(db, { insurance: NILE, insurerShare: 800, patientShare: 200, issuedAt: ago(2) });
  paid(db, id, 'patient', 50);
  paid(db, id, 'insurer', 300);
  paid(db, id, 'insurer', 100, { reason: 'Recorded in error' });
  const number = db.state.invoices[0].number;
  const base = { invoiceId: id, number, patientId: 'p-1', patientName: 'Test Person', issuedAt: ago(2) };
  assert.deepEqual(accounts(db), {
    rows: [
      { ...base, payer: 'Patient', owed: 150, bucket: '0–30 days' },
      { ...base, payer: 'Nile Health Assurance', owed: 500, bucket: '0–30 days' },
    ],
    totals: { ...NONE, '0–30 days': 650 },
  });
});

test('fully paid shares and cancelled invoices are absent', () => {
  const db = setup();
  const full = invoice(db, { insurance: NILE, insurerShare: 800, patientShare: 200, status: 'paid' });
  paid(db, full, 'patient', 200);
  paid(db, full, 'insurer', 800);
  invoice(db, { status: 'cancelled' });
  assert.deepEqual(accounts(db, {}), { rows: [], totals: NONE });
});

test('buckets count whole days since issue', () => {
  const db = setup();
  const cases = [
    [ago(0), '0–30 days'], [ago(30), '0–30 days'], [ago(31, -1), '0–30 days'], [ago(31), '31–60 days'],
    [ago(60), '31–60 days'], [ago(61, -1), '31–60 days'], [ago(61), 'Over 60 days'], [ago(400), 'Over 60 days'],
  ];
  cases.forEach(([issuedAt], i) => invoice(db, { issuedAt, patientShare: 10 ** i }));
  const { rows, totals } = accounts(db);
  assert.deepEqual(rows.map(r => r.bucket), cases.map(c => c[1]));
  assert.deepEqual(totals, { '0–30 days': 111, '31–60 days': 111000, 'Over 60 days': 11000000 });
});

test('the payer filter narrows rows and totals', () => {
  const db = setup();
  invoice(db, { insurance: NILE, insurerShare: 800, patientShare: 200 });
  invoice(db, { patientId: 'p-2', insurance: OTHER, insurerShare: 70, patientShare: 0, issuedAt: ago(40) });
  invoice(db, { patientId: 'p-2', patientShare: 5, issuedAt: ago(90) });
  const owedBy = payer => accounts(db, { payer }).rows.map(r => [r.payer, r.owed]);
  assert.equal(owedBy('all').length, 4);
  assert.deepEqual(owedBy('patients'), [['Patient', 200], ['Patient', 5]]);
  assert.deepEqual(owedBy('insurers'), [['Nile Health Assurance', 800], ['Other Insurer', 70]]);
  assert.deepEqual(owedBy('ins-nile'), [['Nile Health Assurance', 800]]);
  assert.deepEqual(accounts(db, { payer: 'ins-other' }).totals, { ...NONE, '31–60 days': 70 });
  assert.deepEqual(accounts(db, { payer: 'patients' }).totals, { ...NONE, '0–30 days': 200, 'Over 60 days': 5 });
});

test('invoices issued and paid through finance show what is left of each share', () => {
  const FIN = { id: 'fin-1', name: 'Finance Nadia Crane', role: 'finance' };
  const { db, setNow } = makeDb(new Date(2026, 9, 1, 9));
  db.state.prices = structuredClone(STARTING_PRICES);
  const admit = (name, bed) => admitPatient(db, DOC, {
    name, sex: 'F', dob: '1960-01-01', diagnosis: 'Test', attending: DOC.name, unit: 'icu', bed,
  }).id;
  const insured = admit('Insured Person', '1');
  const self = admit('Paying Person', '2');
  setInsurance(db, FIN, insured, { type: 'insured', insurerId: 'ins-nile', policyNo: 'NH-12345', coverPct: 80, cap: null });
  setNow(new Date(2026, 9, 3, 9)); // two ICU days each: EGP 12,000
  const a = issueInvoice(db, FIN, insured);
  const b = issueInvoice(db, FIN, self);
  recordPayment(db, FIN, a, { payer: 'insurer', method: 'Bank transfer', amount: 9600 });
  recordPayment(db, FIN, a, { payer: 'patient', method: 'Cash', amount: 400 });
  const wrong = recordPayment(db, FIN, b, { payer: 'patient', method: 'Card', amount: 12000 });
  reversePayment(db, FIN, wrong);
  setNow(new Date(2026, 10, 10, 9)); // 38 days on
  const owedRows = () => accounts(db).rows.map(r => [r.number, r.patientName, r.payer, r.owed, r.bucket]);
  assert.deepEqual(owedRows(), [
    ['INV-2026-0001', 'Insured Person', 'Patient', 2000, '31–60 days'],
    ['INV-2026-0002', 'Paying Person', 'Patient', 12000, '31–60 days'],
  ]);
  assert.deepEqual(accounts(db).totals, { ...NONE, '31–60 days': 14000 });
  cancelInvoice(db, FIN, b, 'Issued in error');
  recordPayment(db, FIN, a, { payer: 'patient', method: 'Cash', amount: 2000 });
  assert.deepEqual(accounts(db), { rows: [], totals: NONE });
});
