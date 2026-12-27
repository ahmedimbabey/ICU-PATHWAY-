// Random runs of a growing, shrinking, re-priced, cancelled and part-paid bill. Whatever the order, the standing
// invoices together give the insurer what one invoice of all their lines would, and never a negative share or more
// than the cap or the pre-approved amount.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueInvoice, cancelInvoice } from '../src/domain/invoices.js';
import { addManualLine, voidLine, undoVoid } from '../src/domain/adjustments.js';
import { setInsurance, requestPreapproval, answerPreapproval, preapprovalsFor, scopesFor } from '../src/domain/insurance.js';
import { split } from '../src/domain/split.js';
import { admitPatient } from '../src/domain/patients.js';
import { logSupply, reverseSupplyUse } from '../src/domain/supplies.js';
import { setPrice } from '../src/domain/prices.js';
import { recordPayment, owed } from '../src/domain/payments.js';
import { STARTING_PRICES } from '../src/data/prices.js';
import { SUPPLIES, STORES } from '../src/data/supplies.js';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';

const FIN = { id: 'fin-1', name: 'Finance Nadia Crane', role: 'finance' };
const MIN = 60_000;
// The refusals a random step may meet; anything else is a bug.
const EXPECTED = new RegExp([
  'Nothing to invoice', 'Charges fell after', 'A share would be negative', 'Pre-approval awaiting the insurer',
  'Pre-approval is settled on', 'Invoice has payments', 'Too late to reverse', 'Already voided', 'Already invoiced', 'Charge is not voided',
].join('|'));

// A small linear congruential generator, so a failing run can be replayed from its number.
const rng = seed => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

function run(n) {
  const rnd = rng(n + 7);
  const pick = list => list[Math.floor(rnd() * list.length)];
  let t = new Date(2026, 11, 20, 8).getTime();
  const { db, setNow } = makeDb(new Date(t));
  db.state.prices = structuredClone(STARTING_PRICES);
  for (const store of Object.keys(STORES)) db.state.stock[store] = Object.fromEntries(SUPPLIES.map(s => [s.id, 500]));
  const pid = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Test', attending: DOC.name, unit: 'icu', bed: '1',
  }).id;
  const cap = pick([null, 5000, 15000, 40000]);
  setInsurance(db, FIN, pid, {
    type: 'insured', insurerId: 'ins-nile', policyNo: 'NH-12345', coverPct: pick([33, 70, 80, 100]), cap,
  });
  const { scope } = scopesFor(db, pid)[0];
  const asked = pick([null, 'requested', 'answered']);
  const pa = asked && requestPreapproval(db, FIN, pid, { scope, requested: 30000 });
  const answer = () => answerPreapproval(db, FIN, pa.id, pick([
    { status: 'declined' }, { status: 'approved', ref: 'AUTH-1' },
    { status: 'partial', approved: pick([3000, 9000, 20000]), ref: 'AUTH-1' },
  ]));
  if (asked === 'answered') answer();
  const uses = [];
  const standing = () => db.state.invoices.filter(i => i.status !== 'cancelled');
  const steps = {
    supply: () => uses.push(logSupply(db, NURSE, pid, { itemId: pick(['dressing_pack', 'syringe_10ml']), qty: 1 + Math.floor(rnd() * 5) })),
    reverse: () => { if (uses.length) reverseSupplyUse(db, NURSE, uses.splice(Math.floor(rnd() * uses.length), 1)[0]); },
    price: () => setPrice(db, ADMIN, pick(['bed:icu', 'sup:dressing_pack']), pick([5000, 6000, 7000, 55, 60, 77])),
    manual: () => addManualLine(db, FIN, pid, { code: pick(['lab:CBC', 'consult']), qty: 1, date: new Date(t - 1000).toISOString(), reason: 'Late charge' }),
    void: () => { if (uses.length) voidLine(db, FIN, pid, `sup|${pick(uses)}`, 'Duplicate'); },
    undo: () => { if (uses.length) undoVoid(db, FIN, pid, `sup|${pick(uses)}`); },
    answer: () => { if (pa) answer(); },
    issue: () => issueInvoice(db, FIN, pid),
    cancel: () => { const latest = standing().at(-1); if (latest) cancelInvoice(db, FIN, latest.id, 'Issued in error'); },
    pay: () => {
      const latest = standing().at(-1);
      const left = latest && owed(db, latest);
      for (const payer of ['patient', 'insurer']) {
        if (left?.[payer] > 0) recordPayment(db, FIN, latest.id, { payer, method: 'Cash', amount: Math.ceil(left[payer] / 2) });
      }
    },
  };
  const ops = ['supply', 'supply', 'reverse', 'price', 'manual', 'void', 'undo', 'answer', 'issue', 'issue', 'cancel', 'pay'];
  let issued = 0;
  for (let step = 0; step < 30; step++) {
    t += pick([10, 30, 60, 300, 1440]) * MIN;
    setNow(new Date(t));
    const op = pick(ops);
    const before = db.state.invoices.length;
    try { steps[op](); } catch (e) { assert.match(e.message, EXPECTED, `run ${n} step ${step} ${op}`); }
    issued += db.state.invoices.length - before;

    const all = standing();
    const where = `run ${n} step ${step} (${op})`;
    for (const i of all) {
      assert.ok(i.insurerShare >= 0 && i.patientShare >= 0, `${where}: ${i.number} has a negative share`);
      assert.equal(i.insurerShare + i.patientShare, i.total, where);
      assert.equal(i.lines.reduce((sum, l) => sum + l.amount, 0), i.total, where);
      const left = owed(db, i);
      assert.ok(left.patient >= 0 && left.insurer >= 0, where);
    }
    if (!all.length) continue;
    const insurer = all.reduce((sum, i) => sum + i.insurerShare, 0);
    const preapprovals = preapprovalsFor(db, pid).map(p => ({ ...p, label: 'x' }));
    const one = split(all.flatMap(i => i.lines).map(({ insurerPart, ...l }) => l), all[0].insurance, preapprovals, []);
    assert.equal(insurer, one.insurerShare, `${where}: insurer total differs from one invoice of all lines`);
    if (cap !== null) assert.ok(insurer <= cap, `${where}: cap exceeded`);
    const record = preapprovalsFor(db, pid)[0];
    if (record && ['approved', 'partial', 'declined'].includes(record.status)) {
      const given = all.reduce((sum, i) => sum + (i.scopeInsurer?.[scope] ?? 0), 0);
      assert.ok(given <= record.approved, `${where}: pre-approved amount exceeded`);
    }
  }
  return issued;
}

test('across random bills the standing invoices share out like one invoice, within every limit', () => {
  let issued = 0;
  for (let n = 0; n < 50; n++) issued += run(n);
  assert.ok(issued > 50, `only ${issued} invoices issued`); // the runs do reach invoices
});
