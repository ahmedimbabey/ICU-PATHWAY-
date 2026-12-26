import test from 'node:test';
import assert from 'node:assert/strict';
import { FLUID_IN, FLUID_OUT, VENT_MODES, assertEntryTime, recordHourlyObs, recordFluid, recordVent, ventAt, voidEntry } from '../src/domain/icu-entries.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { startEvent, endEvent } from '../src/domain/bundles.js';
import { createOrder } from '../src/domain/orders.js';
import { verifyMed } from '../src/domain/pharmacy.js';
import { recordRate } from '../src/domain/infusions.js';
import { makeDb, DOC, NURSE, PHARM } from './helpers.js';

const at = (h, m = 0, d = 20) => new Date(2026, 11, d, h, m);
const iso = (h, m = 0, d = 20) => at(h, m, d).toISOString();
const vent = { mode: 'SIMV', fio2: 40, peep: 8, vt: 450, rate: 14 };
const fluid = { dir: 'in', category: 'IV fluids', ml: 250, hour: at(7) };

// Admitted at `admitted` (07:00 on the 19th, the start of the previous ICU day), clock then at `now`.
function setup(now = at(9), admitted = at(7, 0, 19)) {
  const h = makeDb(admitted);
  const p = admitPatient(h.db, DOC, { name: 'A B', sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'icu', bed: 'ICU1' });
  h.setNow(now);
  return { ...h, p };
}
// Refused calls must leave no trace.
function unchanged(db, fn, error) {
  const before = JSON.stringify(db.state);
  assert.throws(fn, error);
  assert.equal(JSON.stringify(db.state), before);
}

test('fixed lists', () => {
  assert.deepEqual(FLUID_IN, ['IV fluids', 'Enteral feed', 'Oral', 'Blood products', 'Other in']);
  assert.deepEqual(FLUID_OUT, ['Urine', 'Drain', 'NG / gastric', 'Stool', 'Other out']);
  assert.deepEqual(VENT_MODES, ['AC/VC', 'AC/PC', 'SIMV', 'PSV', 'CPAP', 'Other']);
});

test('recordFluid stores hour start and validates', () => {
  const { db, p } = setup();
  const f = recordFluid(db, NURSE, p.id, { ...fluid, hour: at(7, 40) });
  assert.deepEqual(f, { id: f.id, patientId: p.id, hour: iso(7), dir: 'in', category: 'IV fluids', ml: 250, at: iso(9), by: { name: NURSE.name, role: 'nurse' } });
  assert.equal(db.state.audit.at(-1).summary, 'Fluid recorded: in, IV fluids, 250 mL');
  for (const ml of [1, 5000]) assert.equal(recordFluid(db, DOC, p.id, { ...fluid, ml }).ml, ml);
  for (const ml of [0, 5001, 2.5, '250', NaN, undefined]) {
    unchanged(db, () => recordFluid(db, NURSE, p.id, { ...fluid, ml }), /Amount must be a whole number from 1 to 5000 mL/);
  }
  unchanged(db, () => recordFluid(db, NURSE, p.id, { ...fluid, category: 'Coffee' }), /Unknown fluid category/);
  unchanged(db, () => recordFluid(db, NURSE, p.id, { ...fluid, category: 'Urine' }), /Unknown fluid category/);
  unchanged(db, () => recordFluid(db, NURSE, p.id, { ...fluid, dir: 'out' }), /Unknown fluid category/);
  unchanged(db, () => recordFluid(db, NURSE, p.id, { ...fluid, dir: 'up' }), /Unknown fluid category/);
  unchanged(db, () => recordFluid(db, NURSE, p.id, { ...fluid, hour: undefined }), /Invalid time/);
});

test('entry time limits', () => {
  const { db, p } = setup(at(9), at(7, 0, 17));
  unchanged(db, () => recordFluid(db, NURSE, p.id, { ...fluid, hour: at(10) }), /Time cannot be in the future/);
  unchanged(db, () => recordFluid(db, NURSE, p.id, { ...fluid, hour: at(9, 0, 18) }), /current and previous ICU day/);
  unchanged(db, () => recordFluid(db, NURSE, p.id, { ...fluid, hour: at(6, 59, 19) }), /current and previous ICU day/);
  assert.equal(recordFluid(db, NURSE, p.id, { ...fluid, hour: at(7, 0, 19) }).hour, iso(7, 0, 19));
  assert.equal(recordFluid(db, NURSE, p.id, { ...fluid, hour: at(9, 59) }).hour, iso(9));
});

test('entries cannot precede arrival; the admission hour itself is allowed', () => {
  const { db, p } = setup(at(9), at(7, 40));
  startEvent(db, NURSE, p.id, 'intubated', { insertedAt: at(5) });
  unchanged(db, () => recordFluid(db, NURSE, p.id, { ...fluid, hour: at(6) }), /before the patient arrived/);
  unchanged(db, () => recordVent(db, NURSE, p.id, { ...vent, at: at(7, 39) }), /before the patient arrived/);
  unchanged(db, () => recordHourlyObs(db, NURSE, p.id, { hour: at(6), urineMl: 50 }), /before the patient arrived/);
  assert.throws(() => assertEntryTime(db, at(7, 39), p), { message: 'Time cannot be before the patient arrived' });
  assert.doesNotThrow(() => assertEntryTime(db, at(7, 39)));
  assert.equal(recordFluid(db, NURSE, p.id, { ...fluid, hour: at(7, 5) }).hour, iso(7));
  assert.equal(recordVent(db, NURSE, p.id, { ...vent, at: at(7, 40) }).at, iso(7, 40));
  recordHourlyObs(db, NURSE, p.id, { hour: at(7), vitals: { hr: 80 } });
  assert.equal(db.state.vitals.at(-1).at, iso(7));
});

test('recordVent requires active intubation', () => {
  const { db, p, setNow } = setup();
  unchanged(db, () => recordVent(db, NURSE, p.id, vent), /not intubated/);
  const event = startEvent(db, NURSE, p.id, 'intubated');
  const v = recordVent(db, NURSE, p.id, vent);
  assert.deepEqual(v, { id: v.id, patientId: p.id, at: iso(9), by: { name: NURSE.name, role: 'nurse' }, ...vent, ps: null });
  assert.equal(db.state.audit.at(-1).summary, 'Ventilator settings recorded');
  unchanged(db, () => recordVent(db, NURSE, p.id, { ...vent, at: at(8, 59) }), /not intubated/);
  setNow(at(10));
  endEvent(db, NURSE, event.id);
  unchanged(db, () => recordVent(db, NURSE, p.id, vent), /not intubated/);
  assert.equal(recordVent(db, NURSE, p.id, { ...vent, at: at(9, 30) }).at, iso(9, 30));
});

test('recordVent counts from insertedAt, including its minute', () => {
  const { db, p } = setup(new Date(2026, 11, 20, 9, 0, 30));
  startEvent(db, NURSE, p.id, 'intubated', { insertedAt: new Date(2026, 11, 20, 6, 0, 30) });
  unchanged(db, () => recordVent(db, NURSE, p.id, { ...vent, at: at(5, 59) }), /not intubated/);
  assert.equal(recordVent(db, NURSE, p.id, { ...vent, at: at(6) }).at, iso(6));
  assert.equal(ventAt(db, p.id, at(6)).mode, 'SIMV');
});

test('recordVent validates mode and ranges', () => {
  const { db, p } = setup();
  startEvent(db, NURSE, p.id, 'intubated');
  unchanged(db, () => recordVent(db, NURSE, p.id, { ...vent, mode: 'HFOV' }), /Unknown ventilator mode/);
  const bad = { fio2: [20, 101, '40', undefined], peep: [-1, 31, NaN], vt: [99, 1501], rate: [-1, 61], ps: [-1, 41, '5'] };
  for (const [field, values] of Object.entries(bad)) {
    for (const value of values) unchanged(db, () => recordVent(db, NURSE, p.id, { ...vent, [field]: value }), / must be from /);
  }
  assert.equal(recordVent(db, NURSE, p.id, { mode: 'PSV', fio2: 21, peep: 0, vt: 100, rate: 0, ps: 0 }).ps, 0);
  assert.equal(recordVent(db, DOC, p.id, { mode: 'CPAP', fio2: 100, peep: 30, vt: 1500, rate: 60, ps: 40 }).ps, 40);
});

test('ventAt returns latest non-voided, only while that intubation is active', () => {
  const { db, p, setNow } = setup();
  const event = startEvent(db, NURSE, p.id, 'intubated', { insertedAt: at(7) });
  recordVent(db, NURSE, p.id, { ...vent, at: at(7) });
  const second = recordVent(db, NURSE, p.id, { ...vent, fio2: 60, at: at(8) });
  assert.equal(ventAt(db, p.id, at(6, 59)), null);
  assert.equal(ventAt(db, p.id, at(7, 59)).fio2, 40);
  assert.equal(ventAt(db, p.id, at(9)).fio2, 60);
  voidEntry(db, NURSE, 'ventilator', second.id);
  assert.equal(db.state.audit.at(-1).summary, 'Entry marked entered in error: ventilator');
  assert.equal(ventAt(db, p.id, at(9)).fio2, 40);
  recordVent(db, NURSE, p.id, { ...vent, fio2: 50, at: at(7) }); // same minute: recorded later wins
  assert.equal(ventAt(db, p.id, at(7)).fio2, 50);
  endEvent(db, NURSE, event.id);
  assert.equal(ventAt(db, p.id, at(9)), null);
  assert.equal(ventAt(db, p.id, at(8)).fio2, 50);
  setNow(at(11));
  startEvent(db, NURSE, p.id, 'intubated', { insertedAt: at(10) });
  assert.equal(ventAt(db, p.id, at(11)), null, 'settings from an earlier intubation do not carry over');
});

test('ventAt compares at minute precision, like rate changes', () => {
  const { db, p } = setup(new Date(2026, 11, 20, 9, 0, 45));
  startEvent(db, NURSE, p.id, 'intubated', { insertedAt: at(7) });
  recordVent(db, NURSE, p.id, vent); // recorded at 09:00:45
  assert.equal(ventAt(db, p.id, at(9))?.mode, 'SIMV');
  assert.equal(ventAt(db, p.id, at(8, 59)), null);
});

test('voidEntry marks, excludes, audits', () => {
  const { db, p, setNow } = setup();
  const f = recordFluid(db, NURSE, p.id, fluid);
  setNow(at(9, 30));
  const v = voidEntry(db, DOC, 'fluid', f.id);
  assert.equal(v.voidedAt, iso(9, 30));
  assert.deepEqual(v.voidedBy, { name: DOC.name, role: 'doctor' });
  assert.equal(db.state.fluids.length, 1);
  assert.equal(db.state.audit.at(-1).summary, 'Entry marked entered in error: fluid');
  unchanged(db, () => voidEntry(db, NURSE, 'fluid', f.id), /already marked entered in error/);
  unchanged(db, () => voidEntry(db, NURSE, 'fluid', 'f-999'), /Unknown entry/);
  unchanged(db, () => voidEntry(db, NURSE, 'note', f.id), /Unknown entry kind/);
});

test('voidEntry refuses entries older than the previous ICU day', () => {
  const { db, p, setNow } = setup();
  startEvent(db, NURSE, p.id, 'intubated');
  const f = recordFluid(db, NURSE, p.id, fluid);
  const v = recordVent(db, NURSE, p.id, vent);
  setNow(at(7, 0, 22));
  unchanged(db, () => voidEntry(db, NURSE, 'fluid', f.id), /current and previous ICU day/);
  unchanged(db, () => voidEntry(db, NURSE, 'ventilator', v.id), /current and previous ICU day/);
  setNow(at(6, 59, 22)); // the 20th is still the previous ICU day; the fluid hour there is 07:00
  assert.ok(voidEntry(db, NURSE, 'fluid', f.id).voidedAt);
  assert.ok(voidEntry(db, NURSE, 'ventilator', v.id).voidedAt);
});

test('voidEntry delegates rate entries to voidRate', () => {
  const { db, p } = setup();
  const o = createOrder(db, DOC, p.id, { type: 'med', details: { drug: 'Noradrenaline', dose: '8 mg in 50 mL', route: 'IV', continuous: true, startRate: 5 } });
  verifyMed(db, PHARM, o.id);
  const r = recordRate(db, NURSE, o.id, 8);
  unchanged(db, () => voidEntry(db, PHARM, 'rate', r.id), /Not permitted/);
  assert.ok(voidEntry(db, NURSE, 'rate', r.id).voidedAt);
  assert.equal(db.state.audit.at(-1).summary, 'Entry marked entered in error: rate');
});

test('recordHourlyObs stores vitals at hour start and urine in one commit', () => {
  const { db, p } = setup();
  const audits = db.state.audit.length;
  recordHourlyObs(db, NURSE, p.id, { hour: at(3, 20), vitals: { hr: 88, sbp: 120, rass: -2, o2: false }, urineMl: 60 });
  assert.equal(db.state.audit.length, audits + 1);
  assert.equal(db.state.audit.at(-1).summary, 'Hourly observations recorded: hr, sbp, rass, urine');
  const [set] = db.state.vitals;
  assert.equal(set.at, iso(3));
  assert.equal(set.rass, -2);
  const [urine] = db.state.fluids;
  assert.deepEqual([urine.hour, urine.dir, urine.category, urine.ml], [iso(3), 'out', 'Urine', 60]);

  recordHourlyObs(db, DOC, p.id, { hour: at(9), vitals: { hr: 90, o2: true } });
  assert.equal(db.state.vitals.at(-1).at, iso(9));
  assert.equal(db.state.audit.at(-1).summary, 'Hourly observations recorded: hr, o2');
  assert.equal(db.state.fluids.length, 1);

  recordHourlyObs(db, NURSE, p.id, { hour: at(8), vitals: { o2: false }, urineMl: 30 }); // unticked box is not a vital
  assert.equal(db.state.audit.at(-1).summary, 'Hourly observations recorded: urine');
  assert.equal(db.state.vitals.length, 2);
});

test('recordHourlyObs times current-hour vitals at now', () => {
  const { db, p } = setup(at(9, 25));
  recordHourlyObs(db, NURSE, p.id, { hour: at(9), vitals: { hr: 90 }, urineMl: 40 });
  assert.equal(db.state.vitals[0].at, iso(9, 25));
  assert.equal(db.state.fluids[0].hour, iso(9));
});

test('recordHourlyObs refuses empty or invalid input without writing anything', () => {
  const { db, p } = setup();
  for (const empty of [{}, { vitals: {} }, { vitals: { hr: null, o2: false }, urineMl: null }]) {
    unchanged(db, () => recordHourlyObs(db, NURSE, p.id, { hour: at(8), ...empty }), /Enter at least one observation/);
  }
  unchanged(db, () => recordHourlyObs(db, NURSE, p.id, { hour: at(8), vitals: { o2: true } }), /valid vital sign/);
  unchanged(db, () => recordHourlyObs(db, NURSE, p.id, { hour: at(8), vitals: { hr: 80 }, urineMl: 5001 }), /Amount must be/);
  unchanged(db, () => recordHourlyObs(db, NURSE, p.id, { hour: at(10), urineMl: 50 }), /future/);
});

test('permissions', () => {
  const { db, p } = setup();
  startEvent(db, NURSE, p.id, 'intubated');
  unchanged(db, () => recordFluid(db, PHARM, p.id, fluid), /Not permitted/);
  unchanged(db, () => recordVent(db, PHARM, p.id, vent), /Not permitted/);
  unchanged(db, () => recordHourlyObs(db, PHARM, p.id, { hour: at(8), vitals: { hr: 80 } }), /Not permitted/);
  unchanged(db, () => recordHourlyObs(db, PHARM, p.id, { hour: at(8), urineMl: 50 }), /Not permitted/);
  const f = recordFluid(db, NURSE, p.id, fluid);
  const v = recordVent(db, NURSE, p.id, vent);
  unchanged(db, () => voidEntry(db, PHARM, 'fluid', f.id), /Not permitted/);
  unchanged(db, () => voidEntry(db, PHARM, 'ventilator', v.id), /Not permitted/);
});

test('discharged patient read-only', () => {
  const { db, p } = setup();
  startEvent(db, NURSE, p.id, 'intubated');
  const f = recordFluid(db, NURSE, p.id, fluid);
  const v = recordVent(db, NURSE, p.id, vent);
  dischargePatient(db, DOC, p.id, 'Summary');
  unchanged(db, () => recordFluid(db, NURSE, p.id, fluid), /discharged/);
  unchanged(db, () => recordVent(db, NURSE, p.id, vent), /discharged/);
  unchanged(db, () => recordHourlyObs(db, NURSE, p.id, { hour: at(8), urineMl: 50 }), /discharged/);
  unchanged(db, () => voidEntry(db, NURSE, 'fluid', f.id), /discharged/);
  unchanged(db, () => voidEntry(db, NURSE, 'ventilator', v.id), /discharged/);
});

test('an anuric hour is chartable: urine accepts 0 mL, other categories do not', () => {
  const { db, p } = setup();
  assert.equal(recordFluid(db, NURSE, p.id, { dir: 'out', category: 'Urine', ml: 0, hour: at(7) }).ml, 0);
  assert.equal(db.state.audit.at(-1).summary, 'Fluid recorded: out, Urine, 0 mL');
  recordHourlyObs(db, NURSE, p.id, { hour: at(8), urineMl: 0 });
  assert.equal(db.state.fluids.at(-1).ml, 0);
  assert.equal(db.state.audit.at(-1).summary, 'Hourly observations recorded: urine');
  unchanged(db, () => recordFluid(db, NURSE, p.id, { ...fluid, ml: 0 }), /from 1 to 5000 mL/);
  unchanged(db, () => recordFluid(db, NURSE, p.id, { dir: 'out', category: 'Drain', ml: 0, hour: at(7) }), /from 1 to 5000 mL/);
  for (const ml of [-1, 0.5, 5001]) {
    unchanged(db, () => recordFluid(db, NURSE, p.id, { dir: 'out', category: 'Urine', ml, hour: at(7) }), /from 0 to 5000 mL/);
    unchanged(db, () => recordHourlyObs(db, NURSE, p.id, { hour: at(8), urineMl: ml }), /from 0 to 5000 mL/);
  }
});

test('recordHourlyObs is refused outside the ICU', () => {
  const { db } = makeDb(at(9));
  for (const [unit, bed] of [['ward', 'W1'], ['er', 'ER-1']]) {
    const p = admitPatient(db, DOC, { name: 'W', sex: 'Female', dob: '1960-04-02', diagnosis: 'x', attending: DOC.name, unit, bed });
    for (const input of [{ vitals: { hr: 80 } }, { urineMl: 50 }]) {
      assert.throws(() => recordHourlyObs(db, NURSE, p.id, { hour: at(9), ...input }), { message: 'Patient is not in the ICU' });
    }
  }
  assert.deepEqual([db.state.vitals, db.state.fluids], [[], []]);
});
