import test from 'node:test';
import assert from 'node:assert/strict';
import { isRunning, recordRate, voidRate, rateAt, infusionVolume, infusionsFor, rateHistory } from '../src/domain/infusions.js';
import { createOrder, getOrder } from '../src/domain/orders.js';
import { verifyMed, rejectMed, discontinueMed } from '../src/domain/pharmacy.js';
import { admitPatient } from '../src/domain/patients.js';
import { makeDb, DOC, NURSE, PHARM } from './helpers.js';

const at = (h, m = 0, d = 20) => new Date(2026, 11, d, h, m);
const details = { drug: 'Noradrenaline', dose: '8 mg in 50 mL', route: 'IV', continuous: true, startRate: 5 };

function setup() {
  const h = makeDb(at(7));
  const p = admitPatient(h.db, DOC, { name: 'A B', sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'icu', bed: 'ICU1' });
  const order = (over = {}) => createOrder(h.db, DOC, p.id, { type: 'med', details: { ...details, ...over } });
  return { ...h, p, order };
}
// Verified at 07:00 at 5 mL/h.
function running() {
  const h = setup();
  const o = h.order();
  verifyMed(h.db, PHARM, o.id);
  return { ...h, o };
}

test('continuous order requires startRate; frequency is stored as continuous', () => {
  const { order } = setup();
  for (const startRate of [undefined, 0, -1, 1000, '5', NaN]) {
    assert.throws(() => order({ startRate }), /Start rate/, String(startRate));
  }
  const o = order({ frequency: 'QDS', startRate: 999 });
  assert.equal(o.details.frequency, 'continuous');
  assert.equal(o.details.continuous, true);
  assert.equal(o.details.startRate, 999);
});

test('non-continuous order stores neither continuous nor startRate', () => {
  const { order } = setup();
  const o = order({ continuous: false, frequency: 'QDS' });
  assert.equal(o.details.frequency, 'QDS');
  assert.ok(!('continuous' in o.details) && !('startRate' in o.details));
});

test('verify writes initial rate at verifiedAt', () => {
  const h = setup();
  const o = h.order();
  assert.equal(h.db.state.infusionRates.length, 0);
  h.setNow(at(7, 10));
  const v = verifyMed(h.db, PHARM, o.id);
  const [r, ...rest] = h.db.state.infusionRates;
  assert.equal(rest.length, 0);
  assert.equal(r.at, v.verifiedAt);
  assert.equal(r.rate, 5);
  assert.equal(r.orderId, o.id);
  assert.equal(r.patientId, h.p.id);
  assert.deepEqual(r.by, { name: PHARM.name, role: 'pharmacist' });
  assert.equal(isRunning(v, at(7, 9)), false);
  assert.equal(isRunning(v, at(7, 10)), true);
});

test('rejected continuous order never runs', () => {
  const h = setup();
  const o = h.order();
  rejectMed(h.db, PHARM, o.id, 'no');
  assert.deepEqual(infusionsFor(h.db, h.p.id, h.db.now()), []);
  assert.equal(rateAt(h.db, o.id, at(8)), null);
  assert.equal(h.db.state.infusionRates.length, 0);
});

test('rateAt follows changes; void restores previous rate', () => {
  const h = running();
  h.setNow(at(7, 45));
  const r = recordRate(h.db, NURSE, h.o.id, 8, at(7, 30));
  assert.equal(h.db.state.audit.at(-1).summary, 'Infusion rate changed: Noradrenaline');
  assert.equal(rateAt(h.db, h.o.id, at(7, 29)), 5);
  assert.equal(rateAt(h.db, h.o.id, at(7, 45)), 8);
  assert.equal(rateAt(h.db, h.o.id, at(6, 59)), null);
  const [inf] = infusionsFor(h.db, h.p.id, h.db.now());
  assert.equal(inf.order.id, h.o.id);
  assert.equal(inf.rate, 8);
  assert.equal(inf.since, at(7, 30).toISOString());
  assert.equal(inf.paused, false);

  voidRate(h.db, NURSE, r.id);
  assert.equal(h.db.state.audit.at(-1).summary, 'Entry marked entered in error: rate');
  assert.equal(rateAt(h.db, h.o.id, at(7, 45)), 5);
  assert.equal(infusionVolume(h.db, h.o.id, at(7), at(7, 45)), 3.75);
  const kept = rateHistory(h.db, h.o.id).find(x => x.id === r.id);
  assert.equal(kept.voidedAt, at(7, 45).toISOString());
  assert.deepEqual(kept.voidedBy, { name: NURSE.name, role: 'nurse' });
  assert.throws(() => voidRate(h.db, NURSE, r.id), /already/);
});

test('voidRate refuses initial rate, unknown rate, wrong role and older days', () => {
  const h = running();
  const initial = h.db.state.infusionRates[0];
  assert.throws(() => voidRate(h.db, NURSE, initial.id), /starting rate/);
  assert.throws(() => voidRate(h.db, NURSE, 'r-999'), /Unknown rate/);
  h.setNow(at(8));
  const r = recordRate(h.db, DOC, h.o.id, 6);
  assert.throws(() => voidRate(h.db, PHARM, r.id), /Not permitted/);
  h.setNow(at(8, 0, 22));
  assert.throws(() => voidRate(h.db, NURSE, r.id), /current and previous ICU day/);
});

test('infusionVolume mid-hour change', () => {
  const h = running();
  h.setNow(at(9));
  recordRate(h.db, NURSE, h.o.id, 8, at(7, 30));
  assert.equal(infusionVolume(h.db, h.o.id, at(7), at(7, 45)), 4.5);
  assert.equal(infusionVolume(h.db, h.o.id, at(6), at(8)), 6.5); // nothing before verification
});

test('infusionVolume counts only time up to now', () => {
  const h = running();
  h.setNow(at(7, 30));
  assert.equal(infusionVolume(h.db, h.o.id, at(7), at(8)), 2.5);
  assert.equal(infusionVolume(h.db, h.o.id, at(8), at(9)), 0);
});

test('paused adds nothing', () => {
  const h = running();
  h.setNow(at(9));
  recordRate(h.db, NURSE, h.o.id, 0, at(8));
  assert.equal(infusionVolume(h.db, h.o.id, at(8), at(9)), 0);
  assert.equal(rateAt(h.db, h.o.id, at(8, 30)), 0);
  assert.equal(infusionsFor(h.db, h.p.id, h.db.now())[0].paused, true);
});

test('discontinue stops volume', () => {
  const h = running();
  h.setNow(at(8));
  discontinueMed(h.db, DOC, h.o.id);
  h.setNow(at(10));
  assert.equal(infusionVolume(h.db, h.o.id, at(7), at(10)), 5);
  assert.equal(rateAt(h.db, h.o.id, at(8)), null);
  assert.equal(rateAt(h.db, h.o.id, at(7, 59)), 5);
  assert.equal(isRunning(getOrder(h.db, h.o.id), at(8)), false);
  assert.deepEqual(infusionsFor(h.db, h.p.id, h.db.now()), []);
  assert.throws(() => recordRate(h.db, NURSE, h.o.id, 3), /not running/);
});

test('recordRate refuses bad time, order, rate and role', () => {
  const h = running();
  const plain = h.order({ continuous: false, frequency: 'OD' });
  verifyMed(h.db, PHARM, plain.id);
  const pending = h.order();
  h.setNow(at(8));
  const before = h.db.state.infusionRates.length;
  assert.throws(() => recordRate(h.db, NURSE, h.o.id, 8, at(8, 1)), /future/);
  assert.throws(() => recordRate(h.db, NURSE, h.o.id, 8, at(6, 59)), /before the infusion was verified/);
  assert.throws(() => recordRate(h.db, NURSE, plain.id, 8), /not a continuous infusion/);
  assert.throws(() => recordRate(h.db, NURSE, pending.id, 8), /not running/);
  for (const rate of [1000, -1, NaN, '8', undefined]) {
    assert.throws(() => recordRate(h.db, NURSE, h.o.id, rate), /Rate must be/, String(rate));
  }
  assert.throws(() => recordRate(h.db, PHARM, h.o.id, 8), /Not permitted/);
  h.setNow(at(8, 0, 22));
  assert.throws(() => recordRate(h.db, NURSE, h.o.id, 8, at(8, 0, 20)), /current and previous ICU day/);
  assert.equal(h.db.state.infusionRates.length, before);
});

test('the verification minute is accepted', () => {
  const h = setup();
  const o = h.order();
  h.setNow(new Date(2026, 11, 20, 7, 10, 30));
  verifyMed(h.db, PHARM, o.id);
  h.setNow(at(8));
  assert.throws(() => recordRate(h.db, NURSE, o.id, 8, at(7, 9)), /before the infusion was verified/);
  recordRate(h.db, NURSE, o.id, 8, at(7, 10));
  assert.equal(rateAt(h.db, o.id, new Date(2026, 11, 20, 7, 10, 30)), 8);
  assert.equal(infusionVolume(h.db, o.id, at(7), at(8)), 8 * (49.5 / 60));
});

test('two rates in the same minute: the later recorded one wins', () => {
  const h = running();
  h.setNow(new Date(2026, 11, 20, 7, 30, 40));
  const first = recordRate(h.db, NURSE, h.o.id, 8); // timed now, 07:30:40
  h.setNow(at(8));
  const second = recordRate(h.db, NURSE, h.o.id, 10, at(7, 30));
  assert.deepEqual(rateHistory(h.db, h.o.id).slice(1).map(r => r.id), [first.id, second.id]);
  assert.equal(rateAt(h.db, h.o.id, at(7, 30)), 10);
  assert.equal(rateAt(h.db, h.o.id, at(7, 45)), 10);
  assert.equal(infusionVolume(h.db, h.o.id, at(7), at(8)), 7.5);
});

test('recordRate refuses a time before the patient arrived', () => {
  const h = running();
  h.setNow(at(8));
  // Verified before arrival cannot happen through the app; force it to reach the arrival check.
  h.db.state.orders.find(o => o.id === h.o.id).verifiedAt = at(6).toISOString();
  assert.throws(() => recordRate(h.db, NURSE, h.o.id, 8, at(6, 59)), { message: 'Time cannot be before the patient arrived' });
});
