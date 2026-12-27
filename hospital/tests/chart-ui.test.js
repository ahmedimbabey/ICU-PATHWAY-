import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installDom, root, byTag } from './fake-dom.js';
import { chartView } from '../src/ui/chart.js';
import { setInsurance } from '../src/domain/insurance.js';
import { issueInvoice } from '../src/domain/invoices.js';
import { recordPayment } from '../src/domain/payments.js';
import { addManualLine } from '../src/domain/adjustments.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { STARTING_PRICES } from '../src/data/prices.js';
import { FINANCE_ACTIONS } from '../src/data/finance.js';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';

installDom();

const FIN = { id: 'fin-1', name: 'Finance Nadia Crane', role: 'finance' };
const local = (day, hour) => new Date(2026, 11, day, hour);

// An ICU patient with insurance, an invoice, a payment and a manual line, then discharged.
function setup() {
  const { db, setNow } = makeDb(local(20, 8));
  db.state.prices = structuredClone(STARTING_PRICES);
  const pid = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Sepsis', attending: DOC.name, unit: 'icu', bed: '1',
  }).id;
  setNow(local(22, 9));
  setInsurance(db, FIN, pid, { type: 'insured', insurerId: 'ins-nile', policyNo: 'NH-12345', coverPct: 80, cap: null });
  addManualLine(db, FIN, pid, { code: 'lab:CBC', qty: 1, date: local(21, 9).toISOString(), reason: 'Late charge' });
  const inv = issueInvoice(db, FIN, pid);
  recordPayment(db, FIN, inv, { payer: 'patient', method: 'Cash', amount: 100 });
  dischargePatient(db, DOC, pid, 'Home');
  const view = (actor, tab) => {
    const page = root();
    chartView({ db, actor, rerender() {} }, page, { id: pid, tab });
    return page;
  };
  return { db, pid, view };
}
const actions = page => byTag(byTag(page, 'tbody')[0], 'tr').map(r => byTag(r, 'td')[2].textContent);
const FINANCE_SEEN = ['insurance-recorded', 'manual-charge-added', 'invoice-issued', 'payment-recorded'];

test('the timeline hides finance entries from roles that cannot view charges', () => {
  const { view } = setup();
  for (const actor of [NURSE, DOC]) {
    const seen = actions(view(actor, 'timeline'));
    assert.ok(seen.includes('admit') && seen.includes('discharge'), actor.role);
    assert.deepEqual(seen.filter(a => FINANCE_ACTIONS.includes(a)), [], actor.role);
    assert.doesNotMatch(view(actor, 'timeline').textContent, /INV-|RCT-|Insurance recorded|Manual charge/);
  }
  for (const actor of [FIN, ADMIN]) {
    const seen = actions(view(actor, 'timeline'));
    for (const action of FINANCE_SEEN) assert.ok(seen.includes(action), `${actor.role} ${action}`);
  }
});

test('every audit action the finance modules write is in the hidden list', () => {
  const written = ['insurance', 'adjustments', 'invoices', 'payments'].flatMap(name =>
    [...readFileSync(new URL(`../src/domain/${name}.js`, import.meta.url), 'utf8').matchAll(/commit\(actor, '([a-z-]+)'/g)]
      .map(m => m[1]));
  assert.equal(written.length, 11);
  assert.deepEqual([...FINANCE_ACTIONS].sort(), [...written].sort());
});

test('a discharged chart tells finance on the Charges tab that it can still invoice and take payments', () => {
  const { view } = setup();
  const finance = view(FIN, 'charges');
  assert.match(finance.textContent, /Discharged 2026-12-22 — finance can still invoice and take payments/);
  assert.doesNotMatch(finance.textContent, /chart is read-only/);
  assert.match(view(ADMIN, 'charges').textContent, /chart is read-only/);
  assert.match(view(FIN, 'overview').textContent, /chart is read-only/);
});
