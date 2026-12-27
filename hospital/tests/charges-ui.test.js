import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, root, byTag } from './fake-dom.js';
import { renderCharges } from '../src/ui/charges.js';
import { TABS } from '../src/ui/chart.js';
import { createDb } from '../src/db.js';
import { buildSeed } from '../src/seed.js';
import { chargesFor, formatEGP } from '../src/domain/charges.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { STARTING_PRICES } from '../src/data/prices.js';
import { makeDb, DOC, NURSE, ADMIN, PHARM, SURGEON } from './helpers.js';

installDom();

const NOW = new Date(2026, 11, 20, 14, 30);
const seeded = () => createDb({ storage: null, now: () => NOW, seed: buildSeed });
const render = (db, actor, patient) => {
  const page = root();
  renderCharges({ db, actor, rerender() {} }, page, patient);
  return page;
};
const named = (db, name) => db.state.patients.find(p => p.name === name);
const section = (page, id) => page.find(n => n.getAttribute('data-group') === id)[0];
const clean = page => assert.doesNotMatch(page.textContent, /null|undefined|NaN/);

function fresh() {
  const { db, setNow } = makeDb(new Date(2026, 11, 20, 8, 0));
  db.state.prices = structuredClone(STARTING_PRICES);
  const patient = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Sepsis', attending: DOC.name, unit: 'icu', bed: '3',
  });
  return { db, setNow, patient: db.state.patients.find(p => p.id === patient.id) };
}

test('the Charges tab is offered to admin only', () => {
  const { db, patient } = fresh();
  assert.equal(TABS.charges.label, 'Charges');
  assert.equal(TABS.charges.shown(db, patient, ADMIN), true);
  for (const actor of [NURSE, DOC, PHARM, SURGEON]) assert.equal(TABS.charges.shown(db, patient, actor), false, actor.role);
});

test('opened by address by another role, no amounts are shown', () => {
  const { db, patient } = fresh();
  const page = render(db, NURSE, patient);
  assert.match(page.textContent, /Your role cannot view charges/);
  assert.doesNotMatch(page.textContent, /EGP/);
  assert.equal(byTag(page, 'table').length, 0);
});

test('a seeded ICU patient has Bed, Lab and Equipment groups with totals, and a grand total', () => {
  const db = seeded();
  const patient = named(db, 'Orin Vexley');
  const bill = chargesFor(db, patient.id);
  const page = render(db, ADMIN, patient);
  assert.match(page.textContent, /Running estimate — not an invoice/);
  for (const id of ['bed', 'lab', 'equipment']) {
    const group = bill.groups.find(g => g.id === id);
    assert.ok(group.total > 0, id);
    const box = section(page, id);
    assert.equal(byTag(box, 'h3')[0].textContent, group.label);
    assert.ok(box.textContent.includes(`${group.label} total: ${formatEGP(group.total)}`), id);
    assert.equal(byTag(byTag(box, 'tbody')[0], 'tr').length, bill.lines.filter(l => l.group === id).length);
  }
  assert.deepEqual(byTag(byTag(section(page, 'bed'), 'thead')[0], 'th').map(h => h.textContent), ['Date', 'Item', 'Qty', 'Unit price', 'Amount']);
  assert.ok(page.textContent.includes(`Total: ${formatEGP(bill.total)}`));
  clean(page);
});

test('a line with no price reads Not priced and adds nothing', () => {
  const { db, patient } = fresh();
  db.state.prices = db.state.prices.filter(p => p.code !== 'bed:icu');
  const page = render(db, ADMIN, patient);
  const cells = byTag(byTag(byTag(page, 'tbody')[0], 'tr')[0], 'td').map(c => c.textContent);
  assert.deepEqual(cells, ['2026-12-20', 'ICU bed', '1', 'Not priced', 'EGP 0']);
  assert.match(page.textContent, /Total: EGP 0/);
  clean(page);
});

test('an empty bill says so, and a discharged patient’s bill is still readable', () => {
  const { db, patient } = fresh();
  Object.assign(patient, { stays: [] });
  const empty = render(db, ADMIN, patient);
  assert.match(empty.textContent, /No charges yet/);
  assert.equal(byTag(empty, 'table').length, 0);
  clean(empty);

  const other = fresh();
  dischargePatient(other.db, DOC, other.patient.id, 'Home');
  const page = render(other.db, ADMIN, other.db.state.patients[0]);
  assert.match(page.textContent, /Total: EGP 6,000/);
  assert.equal(byTag(page, 'button').length, 0);
});
