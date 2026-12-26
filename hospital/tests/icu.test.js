import test from 'node:test';
import assert from 'node:assert/strict';
import { icuDay, icuSummary } from '../src/domain/icu.js';
import { recordFluid, recordVent, voidEntry } from '../src/domain/icu-entries.js';
import { recordRate } from '../src/domain/infusions.js';
import { recordVitals } from '../src/domain/vitals.js';
import { admitPatient, transferPatient } from '../src/domain/patients.js';
import { startEvent, endEvent } from '../src/domain/bundles.js';
import { createOrder } from '../src/domain/orders.js';
import { verifyMed, discontinueMed } from '../src/domain/pharmacy.js';
import { makeDb, DOC, NURSE, PHARM } from './helpers.js';

const at = (h, m = 0, d = 20) => new Date(2026, 11, d, h, m);
const iso = (h, m = 0, d = 20) => at(h, m, d).toISOString();
const DAY = at(7);
const zeros = () => Array(24).fill(0);
const vent = { mode: 'SIMV', fio2: 40, peep: 8, vt: 450, rate: 14 };

// Admitted to the ICU at `admitted`; `clock(t)` moves time on.
function setup(admitted = at(7), unit = 'icu') {
  const h = makeDb(admitted);
  const p = admitPatient(h.db, DOC, { name: 'A B', sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit, bed: 'B1' });
  const clock = t => h.setNow(t);
  const fluid = (category, ml, hour, dir = 'in') => recordFluid(h.db, NURSE, p.id, { dir, category, ml, hour });
  const infusion = (drug = 'Noradrenaline', dose = '8 mg in 50 mL', startRate = 5) => {
    const o = createOrder(h.db, DOC, p.id, { type: 'med', details: { drug, dose, route: 'IV', continuous: true, startRate } });
    return verifyMed(h.db, PHARM, o.id);
  };
  const day = (start = DAY) => icuDay(h.db, p.id, start, h.db.now());
  return { ...h, p, clock, fluid, infusion, day };
}

test('day frame: 24 hours from 07:00, empty when nothing recorded', () => {
  const { day, clock } = setup();
  clock(at(9));
  const d = day();
  assert.deepEqual([d.start, d.end], [at(7), at(7, 0, 21)]);
  assert.equal(d.hours.length, 24);
  assert.deepEqual([d.hours[0], d.hours[17], d.hours[23]], [at(7), at(0, 0, 21), at(6, 0, 21)]);
  assert.deepEqual(Object.keys(d.vitals), ['hr', 'sbp', 'dbp', 'rr', 'spo2', 'temp', 'gcs', 'rass']);
  assert.deepEqual(d.vitals.hr, Array(24).fill(null));
  assert.deepEqual(Object.keys(d.intake), ['IV fluids', 'Enteral feed', 'Oral', 'Blood products', 'Other in', 'Infusions']);
  assert.deepEqual(Object.keys(d.output), ['Urine', 'Drain', 'NG / gastric', 'Stool', 'Other out']);
  assert.deepEqual(d.infusions, []);
  assert.deepEqual([d.totalIn, d.totalOut, d.balance], [zeros(), zeros(), zeros()]);
  assert.deepEqual(d.entries, { fluid: [], vent: [], rate: [] });
});

test('hour bucketing across midnight', () => {
  const { day, clock, fluid } = setup();
  clock(at(3, 0, 21));
  fluid('IV fluids', 100, at(2, 30, 21));
  const d = day();
  assert.equal(d.intake['IV fluids'][19], 100);
  assert.equal(d.totals.intake['IV fluids'], 100);
  assert.equal(d.entries.fluid.length, 1);
  const next = day(at(7, 0, 21));
  assert.equal(next.totals.in, 0);
  assert.deepEqual(next.entries.fluid, []);
});

test('vitals latest per hour, field by field', () => {
  const { db, p, day, clock } = setup();
  clock(at(9));
  recordVitals(db, NURSE, p.id, { hr: 110, sbp: 100, rass: -1 }, at(8, 50));
  recordVitals(db, NURSE, p.id, { hr: 90, sbp: 95, temp: 37.2 }, at(8, 10));
  const d = day();
  assert.deepEqual([d.vitals.hr[1], d.vitals.sbp[1], d.vitals.temp[1], d.vitals.rass[1]], [110, 100, 37.2, -1]);
  assert.equal(d.vitals.hr[0], null);
  assert.equal(d.vitals.gcs[1], null);
});

test('infusion intake per hour rounded half up over the summed volume', () => {
  const { db, day, clock, infusion } = setup();
  const o = infusion();
  clock(at(7, 30));
  recordRate(db, NURSE, o.id, 8);
  clock(at(9));
  const d = day();
  assert.equal(d.intake.Infusions[0], 7); // 2.5 + 4 = 6.5
  assert.equal(d.intake.Infusions[1], 8);
  assert.equal(d.totals.intake.Infusions, 15);
  assert.equal(d.totalIn[0], 7);

  infusion('Propofol', '1%', 1); // verified 09:00
  infusion('Fentanyl', '10 mcg/mL', 1);
  clock(at(9, 30));
  assert.equal(day().intake.Infusions[2], 5); // 4 + 0.5 + 0.5, rounded once
});

test('infusion rows: label, rate at hour end, changes, blank outside the run', () => {
  const { db, day, clock, infusion } = setup();
  clock(at(8, 10));
  const o = infusion();
  clock(at(9, 20));
  recordRate(db, NURSE, o.id, 8);
  clock(at(11, 30));
  discontinueMed(db, DOC, o.id, 'done');
  clock(at(13));
  const [row, ...rest] = day().infusions;
  assert.equal(rest.length, 0);
  assert.equal(row.orderId, o.id);
  assert.equal(row.label, 'Noradrenaline 8 mg in 50 mL');
  assert.deepEqual(row.cells.slice(0, 7), [null, 5, 8, 8, null, null, null]);
  assert.deepEqual(row.changed.slice(0, 5), [false, true, true, false, false]);
  assert.deepEqual(row.stopped.slice(0, 7), [false, false, false, false, true, false, false]);
  assert.deepEqual(day(at(7, 0, 21)).infusions, []);
});

test('an infusion started and stopped within an hour marks it stopped and keeps its volume', () => {
  const { db, day, clock, infusion } = setup();
  clock(at(8, 10));
  const o = infusion('Noradrenaline', '8 mg in 50 mL', 12);
  clock(at(8, 40));
  discontinueMed(db, DOC, o.id);
  clock(at(10));
  const d = day();
  assert.deepEqual(d.infusions[0].cells.slice(0, 3), [null, null, null]);
  assert.deepEqual(d.infusions[0].stopped.slice(0, 3), [false, true, false]);
  assert.equal(d.intake.Infusions[1], 6);
});

test('an infusion stopped on the hour is not marked stopped in the hour it never ran', () => {
  const { db, day, clock, infusion } = setup();
  const o = infusion();
  clock(at(9));
  discontinueMed(db, DOC, o.id);
  clock(at(10));
  assert.deepEqual(day().infusions[0].cells.slice(0, 3), [5, 5, null]);
  assert.ok(day().infusions[0].stopped.every(x => !x));
});

test('infusion label does not repeat a drug name the dose text already carries', () => {
  const { day, infusion } = setup();
  infusion('Noradrenaline', 'Noradrenaline 8 mg in 50 mL');
  assert.equal(day().infusions[0].label, 'Noradrenaline 8 mg in 50 mL');
});

test('running balance and totals', () => {
  const { day, clock, fluid } = setup();
  clock(at(9));
  fluid('IV fluids', 250, at(7));
  fluid('Urine', 80, at(8), 'out');
  const d = day();
  assert.equal(d.totalIn[0], 250);
  assert.equal(d.totalOut[1], 80);
  assert.deepEqual(d.balance.slice(0, 3), [250, 170, 170]);
  assert.equal(d.totals.in, 250);
  assert.equal(d.totals.out, 80);
  assert.equal(d.totals.balance, 170);
  assert.equal(d.totals.output.Urine, 80);
});

test('voided fluid excluded everywhere but listed', () => {
  const { db, p, day, clock, fluid } = setup();
  clock(at(9));
  fluid('IV fluids', 250, at(7));
  const urine = fluid('Urine', 80, at(8), 'out');
  voidEntry(db, NURSE, 'fluid', urine.id);
  const d = day();
  assert.equal(d.output.Urine[1], 0);
  assert.equal(d.totalOut[1], 0);
  assert.equal(d.totals.out, 0);
  assert.equal(d.totals.balance, 250);
  assert.equal(d.missing.urine[1], true);
  assert.deepEqual(d.entries.fluid.map(f => [f.ml, !!f.voidedAt]), [[250, false], [80, true]]);
  assert.equal(icuSummary(db, p.id, db.now()).balanceToday, 250);
});

test('voided rate drops out of cells, marks and volume, and stays listed', () => {
  const { db, day, clock, infusion } = setup();
  const o = infusion();
  clock(at(7, 30));
  const r = recordRate(db, NURSE, o.id, 20);
  clock(at(9));
  voidEntry(db, NURSE, 'rate', r.id);
  const d = day();
  assert.equal(d.infusions[0].cells[0], 5);
  assert.equal(d.intake.Infusions[0], 5);
  assert.deepEqual(d.entries.rate.map(e => [e.rate, !!e.voidedAt]), [[5, false], [20, true]]);
});

test('future hours empty; the current hour runs to now', () => {
  const { day, clock, fluid, infusion } = setup();
  infusion('Noradrenaline', '8 mg in 50 mL', 8);
  clock(at(9, 15));
  fluid('IV fluids', 100, at(9));
  const d = day();
  assert.equal(d.intake.Infusions[2], 2);
  assert.equal(d.totalIn[2], 102);
  assert.deepEqual(d.totalIn.slice(3), Array(21).fill(0));
  assert.deepEqual(d.totalOut.slice(3), Array(21).fill(0));
  assert.deepEqual(d.balance.slice(3), Array(21).fill(0));
  assert.equal(d.totals.in, 8 + 8 + 2 + 100);
  assert.equal(d.infusions[0].cells[2], 8);
  assert.deepEqual(d.infusions[0].cells.slice(3), Array(21).fill(null));
});

test('missing hours: finished hours in the ICU with no vitals or no urine', () => {
  const { db, p, day, clock, fluid } = setup();
  clock(at(10, 20));
  recordVitals(db, NURSE, p.id, { hr: 80 }, at(7, 5));
  recordVitals(db, NURSE, p.id, { hr: 80 }, at(9, 5));
  fluid('Urine', 0, at(7), 'out'); // 0 mL is a recorded hour
  fluid('Drain', 10, at(8), 'out');
  const { missing } = day();
  assert.deepEqual(missing.vitals.slice(0, 4), [false, true, false, false]);
  assert.deepEqual(missing.urine.slice(0, 4), [false, true, true, false]);
  assert.deepEqual(missing.vitals.slice(4), Array(20).fill(false));
});

test('missing hours: none before the ICU stay began or after it ended', () => {
  const { db, p, day, clock } = setup(at(8, 30));
  clock(at(11, 30));
  transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'W1' });
  clock(at(14));
  const { missing } = day();
  assert.deepEqual(missing.vitals.slice(0, 7), [false, false, true, true, true, false, false]);
  assert.deepEqual(missing.urine, missing.vitals);
  assert.ok(day(at(7, 0, 19)).missing.vitals.every(x => !x));
});

test('vent is null when never ventilated that day', () => {
  const { day } = setup();
  assert.equal(day().vent, null);
});

test('vent cells show settings in force at hour end', () => {
  const { db, p, day, clock } = setup();
  clock(at(8));
  const event = startEvent(db, NURSE, p.id, 'intubated');
  assert.deepEqual(day().vent.cells, Array(24).fill(null), 'intubated, nothing recorded yet');
  recordVent(db, NURSE, p.id, vent);
  clock(at(10, 30));
  recordVent(db, NURSE, p.id, { ...vent, fio2: 60 });
  const wrong = recordVent(db, NURSE, p.id, { ...vent, fio2: 100 });
  voidEntry(db, NURSE, 'ventilator', wrong.id);
  clock(at(11, 15));
  recordVent(db, NURSE, p.id, { ...vent, fio2: 60 }); // same settings: not a change
  clock(at(12, 30));
  endEvent(db, NURSE, event.id);
  clock(at(14));
  const d = day();
  assert.deepEqual(d.vent.cells.slice(0, 7).map(c => c?.fio2 ?? null), [null, 40, 40, 60, 60, null, null]);
  assert.deepEqual(d.vent.changed.slice(0, 6), [false, true, false, true, false, false]);
  assert.equal(d.entries.vent.length, 4);
  assert.equal(day(at(7, 0, 21)).vent, null);
});

test('vent cell takes an entry on the next hour in that next hour', () => {
  const { db, p, day, clock } = setup();
  startEvent(db, NURSE, p.id, 'intubated');
  recordVent(db, NURSE, p.id, vent);
  clock(at(8));
  recordVent(db, NURSE, p.id, { ...vent, fio2: 60 });
  clock(at(9));
  assert.deepEqual(day().vent.cells.slice(0, 2).map(c => c.fio2), [40, 60]);
});

test('icuSummary', () => {
  const { db, p, clock, fluid, infusion } = setup();
  const summary = () => icuSummary(db, p.id, db.now());
  assert.deepEqual([summary().vent, summary().drips, summary().devices, summary().rass, summary().balanceToday], [null, [], [], null, 0]);
  const nor = infusion();
  const prop = infusion('Propofol', '1%', 10);
  startEvent(db, NURSE, p.id, 'intubated', { site: 'Oral' });
  recordVitals(db, NURSE, p.id, { rass: -3 });
  clock(at(9));
  recordVent(db, NURSE, p.id, vent);
  recordRate(db, NURSE, prop.id, 0);
  recordVitals(db, NURSE, p.id, { hr: 80 });
  fluid('IV fluids', 250, at(8));
  fluid('Urine', 80, at(8), 'out');
  clock(at(9, 30));
  const s = summary();
  assert.deepEqual(s.vent, { text: 'SIMV 40% P8', at: iso(9) });
  assert.deepEqual(s.drips, [
    { label: 'Noradrenaline', rate: 5, paused: false, at: nor.verifiedAt },
    { label: 'Propofol', rate: 0, paused: true, at: iso(9) },
  ]);
  assert.deepEqual(s.devices.map(d => [d.short, d.site, d.day]), [['ETT', 'Oral', 1]]);
  assert.deepEqual(s.rass, { value: -3, at: iso(7) });
  const d = icuDay(db, p.id, DAY, db.now());
  assert.equal(s.balanceToday, d.totals.balance);
  assert.equal(s.balanceToday, 250 - 80 + 5 + 5 + 3 + 10 + 10);
  assert.equal(s.balanceBetween(at(8), at(9)), 250 - 80 + 15);
  assert.equal(s.balanceBetween(at(7), at(19)), s.balanceToday);
});

test('icuSummary balanceBetween covers a shift that crosses the ICU day start', () => {
  const { db, p, clock, fluid } = setup(at(7, 0, 19));
  clock(at(9));
  fluid('IV fluids', 500, at(19, 0, 19));
  fluid('Urine', 100, at(6, 0, 20), 'out');
  fluid('IV fluids', 50, at(7));
  const s = icuSummary(db, p.id, db.now());
  assert.equal(s.balanceBetween(at(19, 0, 19), at(7)), 400);
  assert.equal(s.balanceToday, 50);
});
