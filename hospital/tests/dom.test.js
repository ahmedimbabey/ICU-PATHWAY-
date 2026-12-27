import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtShortTime, inputValue, ageYears, mayRedraw } from '../src/ui/dom.js';
import { ageAt } from '../src/time.js';
import { TABS } from '../src/ui/chart.js';
import { ventUncharted } from '../src/ui/board.js';
import { createDb, emptyState } from '../src/db.js';
import { admitPatient } from '../src/domain/patients.js';
import { createOrder } from '../src/domain/orders.js';
import { verifyMed } from '../src/domain/pharmacy.js';
import { recordRate } from '../src/domain/infusions.js';
import { recordFluid } from '../src/domain/icu-entries.js';

test('fmtShortTime: time only today, day and month otherwise (local)', () => {
  const now = new Date(2026, 11, 20, 0, 30);
  assert.equal(fmtShortTime(new Date(2026, 11, 20, 0, 5), now), '00:05');
  assert.equal(fmtShortTime(new Date(2026, 11, 19, 23, 50), now), '19 Dec 23:50');
  assert.equal(fmtShortTime(new Date(2025, 11, 20, 8, 0), now), '20 Dec 08:00');
  assert.equal(fmtShortTime(new Date(2026, 0, 5, 8, 0).toISOString(), now), '05 Jan 08:00');
});

test('inputValue refuses a half-typed box instead of reading it as blank', () => {
  const box = (value, badInput) => ({ value, validity: { badInput }, labels: [{ textContent: 'Inserted at' }] });
  assert.equal(inputValue(box('', false)), '');
  assert.equal(inputValue(box('5', false)), '5');
  assert.throws(() => inputValue(box('', true)), { message: 'Invalid value: Inserted at' });
});

test('ICU chart tab: not for a ward infusion at its starting rate; yes once there is ICU chart data', () => {
  const who = role => ({ id: role, name: role, role });
  const db = createDb({ storage: null, now: () => new Date(2026, 11, 20, 9), seed: emptyState });
  const admit = bed => admitPatient(db, who('admin'), { name: bed, sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'ward', bed });
  const p = admit('W1');
  const o = createOrder(db, who('doctor'), p.id, { type: 'med', details: { drug: 'Heparin', dose: '1', route: 'IV', continuous: true, startRate: 5 } });
  verifyMed(db, who('pharmacist'), o.id);
  assert.equal(TABS.icu.shown(db, p), false);
  recordRate(db, who('nurse'), o.id, 8);
  assert.equal(TABS.icu.shown(db, p), true);
  const q = admit('W2');
  recordFluid(db, who('nurse'), q.id, { dir: 'in', category: 'Oral', ml: 100, hour: db.now() });
  assert.equal(TABS.icu.shown(db, q), true);
});

test('ventUncharted: said only when intubated', () => {
  assert.equal(ventUncharted([{ type: 'central_line' }, { type: 'intubated' }]), 'ETT · no settings');
  assert.equal(ventUncharted([{ type: 'central_line' }]), null);
});

test('age is unknown without a valid date of birth', () => {
  const now = new Date(2026, 11, 20, 9);
  assert.equal(ageAt('1960-12-21', now), 65);
  assert.equal(ageAt('1960-12-20', now), 66);
  for (const dob of [null, undefined, '', 'soon', '2026-02-31', '1960-04-02x', ' 1960-04-02', '2026-12-21', '2030-01-01']) {
    assert.equal(ageAt(dob, now), null, String(dob));
    assert.equal(ageYears(dob, now), '?', String(dob));
  }
  assert.equal(ageYears('1960-04-02', now), 66);
  assert.equal(ageAt('2026-12-20', now), 0);
});

test('mayRedraw asks over every form that holds typed work', () => {
  const asked = [];
  let selector = '';
  const open = {};
  globalThis.document = { querySelectorAll: s => { selector = s; return [open]; } };
  globalThis.window = { confirm: text => { asked.push(text); return false; } };
  try {
    assert.equal(mayRedraw(), false);
    assert.equal(mayRedraw(open), true);
    assert.deepEqual(asked, ['Discard the open form?']);
    for (const label of ['Operation note', 'Add addendum', 'Discussed with patient after surgery', 'Take consent', 'Emergency consent',
      'Record done', 'Log specimen', 'Clinical details', 'Histology report', 'Histology addendum']) {
      assert.ok(selector.includes(`form[aria-label="${label}"]`), label);
    }
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }
});
