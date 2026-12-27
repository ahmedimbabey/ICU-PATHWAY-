import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, root, byTag } from './fake-dom.js';
import { accountsView } from '../src/ui/accounts.js';
import { setInsurance } from '../src/domain/insurance.js';
import { issueInvoice } from '../src/domain/invoices.js';
import { recordPayment } from '../src/domain/payments.js';
import { admitPatient } from '../src/domain/patients.js';
import { STARTING_PRICES } from '../src/data/prices.js';
import { INSURERS } from '../src/data/insurers.js';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';

installDom();

const FIN = { id: 'fin-1', name: 'Finance Nadia Crane', role: 'finance' };
const local = (month, day) => new Date(2026, month, day, 9);

// Two ICU days each (EGP 12,000): one insured at 80 %, invoiced 50 days before now; one self-pay, invoiced today.
function setup() {
  const { db, setNow } = makeDb(local(9, 1));
  db.state.prices = structuredClone(STARTING_PRICES);
  const admit = (name, bed) => admitPatient(db, DOC, {
    name, sex: 'F', dob: '1960-01-01', diagnosis: 'Test', attending: DOC.name, unit: 'icu', bed,
  }).id;
  const insured = admit('Insured Person', '1');
  setInsurance(db, FIN, insured, { type: 'insured', insurerId: 'ins-nile', policyNo: 'NH-12345', coverPct: 80, cap: null });
  setNow(local(9, 3));
  issueInvoice(db, FIN, insured);
  setNow(local(10, 20));
  const self = admit('Paying Person', '2');
  setNow(local(10, 22));
  issueInvoice(db, FIN, self);
  const view = (actor = FIN) => {
    const page = root();
    accountsView({ db, actor, rerender() {} }, page);
    return page;
  };
  return { db, insured, self, view };
}

const rows = page => (byTag(page, 'tbody')[0] ? byTag(byTag(page, 'tbody')[0], 'tr') : []);
const cells = row => byTag(row, 'td').map(td => td.textContent);
const filter = (page, value) => {
  const select = byTag(page, 'select')[0];
  select.value = value;
  select.emit('change');
};
const totals = page => page.find(n => n.getAttribute('data-testid') === 'bucket-totals')[0].children.map(c => c.textContent);

test('one row per unpaid share, linking to the Charges tab, with bucket totals', () => {
  const { view, insured } = setup();
  const page = view();
  assert.deepEqual(byTag(byTag(page, 'thead')[0], 'th').map(h => h.textContent),
    ['Invoice', 'Patient', 'Payer', 'Issued', 'Owed', 'Invoice age']);
  assert.deepEqual(rows(page).map(cells), [
    ['INV-2026-0001', 'Insured Person', 'Patient', '2026-10-03', 'EGP 2,400', '31–60 days'],
    ['INV-2026-0001', 'Insured Person', 'Nile Health Assurance', '2026-10-03', 'EGP 9,600', '31–60 days'],
    ['INV-2026-0002', 'Paying Person', 'Patient', '2026-11-22', 'EGP 12,000', '0–30 days'],
  ]);
  assert.equal(byTag(rows(page)[0], 'a')[0].getAttribute('href'), `#/patient/${insured}/charges`);
  assert.deepEqual(totals(page), ['0–30 days: EGP 12,000', '31–60 days: EGP 12,000', 'Over 60 days: EGP 0']);
  assert.doesNotMatch(page.textContent, /null|undefined|NaN/);
});

test('the filter narrows the rows and totals: patients, insurers, one insurer', () => {
  const { view } = setup();
  const page = view();
  assert.deepEqual(byTag(byTag(page, 'select')[0], 'option').map(o => o.textContent),
    ['All', 'Patients', 'Insurers', ...INSURERS.map(i => i.name)]);
  const payers = () => rows(page).map(r => cells(r)[2]);

  filter(page, 'patients');
  assert.deepEqual(payers(), ['Patient', 'Patient']);
  assert.deepEqual(totals(page), ['0–30 days: EGP 12,000', '31–60 days: EGP 2,400', 'Over 60 days: EGP 0']);
  filter(page, 'insurers');
  assert.deepEqual(payers(), ['Nile Health Assurance']);
  filter(page, 'ins-nile');
  assert.deepEqual(totals(page), ['0–30 days: EGP 0', '31–60 days: EGP 9,600', 'Over 60 days: EGP 0']);
  filter(page, 'ins-delta');
  assert.equal(rows(page).length, 0);
  assert.match(page.textContent, /No unpaid accounts/);
  filter(page, 'all');
  assert.equal(rows(page).length, 3);
});

test('paid shares drop off, and nothing owed reads as such', () => {
  const { db, view } = setup();
  for (const { id, insurerShare, patientShare } of db.state.invoices) {
    recordPayment(db, FIN, id, { payer: 'patient', method: 'Cash', amount: patientShare });
    if (insurerShare) recordPayment(db, FIN, id, { payer: 'insurer', method: 'Card', amount: insurerShare });
  }
  const page = view();
  assert.equal(rows(page).length, 0);
  assert.match(page.textContent, /No unpaid accounts/);
});

test('admin reads the page; other roles are refused', () => {
  const { view } = setup();
  assert.equal(rows(view(ADMIN)).length, 3);
  for (const actor of [DOC, NURSE]) {
    const page = view(actor);
    assert.match(page.textContent, /Your role cannot view accounts/);
    assert.doesNotMatch(page.textContent, /Person|EGP/);
    assert.equal(byTag(page, 'select').length + byTag(page, 'table').length, 0);
  }
});
