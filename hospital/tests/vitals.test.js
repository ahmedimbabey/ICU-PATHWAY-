import test from 'node:test';
import assert from 'node:assert/strict';
import { VITAL_RANGES, flagVitals, cleanVitals, assertEntryTime, recordVitals, vitalsFor } from '../src/domain/vitals.js';
import { news2 } from '../src/domain/news2.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { makeDb, DOC, NURSE, ADMIN, PHARM } from './helpers.js';

const input = { name: 'A B', sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'icu', bed: 'I1' };

test('VITAL_RANGES values', () => {
  assert.deepEqual(VITAL_RANGES, {
    hr: [60, 100], sbp: [90, 140], dbp: [60, 90], rr: [12, 20], spo2: [94, 100],
    temp: [36.0, 38.0], gcs: [15, 15], pain: [0, 3], uo: [30, null],
  });
});

test('flagVitals: hr 120 → H, spo2 89 → L, uo 10 → L, normal fields absent', () => {
  assert.deepEqual(flagVitals({ hr: 120, spo2: 89, uo: 10, sbp: 120, gcs: 15 }), { hr: 'H', spo2: 'L', uo: 'L' });
  assert.deepEqual(flagVitals({ gcs: 13 }), { gcs: 'L' });
  assert.deepEqual(flagVitals({ uo: 500, hr: 60, pain: 3 }), {});
  assert.deepEqual(flagVitals({ hr: undefined, rr: null }), {});
  assert.deepEqual(flagVitals({ temp: 38.1, pain: 4 }), { temp: 'H', pain: 'H' });
});

test('recordVitals stores, ignores unknown fields, and vitalsFor is oldest first', () => {
  const { db, setNow } = makeDb();
  const p = admitPatient(db, DOC, input);
  const v1 = recordVitals(db, NURSE, p.id, { hr: 88, sbp: 120, foo: 5 });
  setNow(new Date(2026, 11, 20, 9, 0));
  recordVitals(db, DOC, p.id, { hr: 90 });
  assert.equal(v1.hr, 88);
  assert.equal(v1.foo, undefined);
  assert.equal(v1.patientId, p.id);
  assert.equal(v1.by.role, 'nurse');
  assert.equal(v1.at, new Date(2026, 11, 20, 8, 0).toISOString());
  const list = vitalsFor(db, p.id);
  assert.deepEqual(list.map(v => v.hr), [88, 90]);
  list[0].hr = 1;
  assert.equal(vitalsFor(db, p.id)[0].hr, 88);
  assert.equal(db.state.audit.at(-1).action, 'vitals');
});

test('recordVitals rejects empty, NaN, string input', () => {
  const { db } = makeDb();
  const p = admitPatient(db, DOC, input);
  const before = db.state.audit.length;
  for (const bad of [{}, { hr: NaN }, { hr: '88' }, { hr: Infinity }, { foo: 3 }, { hr: 80, spo2: NaN }, { hr: null }]) {
    assert.throws(() => recordVitals(db, NURSE, p.id, bad), /Enter at least one valid vital sign/);
  }
  assert.equal(db.state.audit.length, before);
  assert.equal(db.state.vitals.length, 0);
});

test('recordVitals needs permission', () => {
  const { db } = makeDb();
  const p = admitPatient(db, DOC, input);
  assert.throws(() => recordVitals(db, PHARM, p.id, { hr: 80 }), /Not permitted/);
  assert.throws(() => recordVitals(db, ADMIN, p.id, { hr: 80 }), /Not permitted/);
});

test('recordVitals on discharged patient throws "Patient is discharged" and writes no audit', () => {
  const { db } = makeDb();
  const p = admitPatient(db, DOC, input);
  dischargePatient(db, DOC, p.id, 'Summary');
  const before = db.state.audit.length;
  assert.throws(() => recordVitals(db, NURSE, p.id, { hr: 80 }), /Patient is discharged/);
  assert.equal(db.state.audit.length, before);
  assert.equal(db.state.vitals.length, 0);
});

test('recordVitals stores the oxygen flag', () => {
  const { db } = makeDb();
  const p = admitPatient(db, DOC, input);
  assert.equal(recordVitals(db, NURSE, p.id, { hr: 80, o2: true }).o2, true);
  assert.equal(recordVitals(db, NURSE, p.id, { hr: 80, o2: false }).o2, false);
  assert.equal(recordVitals(db, NURSE, p.id, { hr: 80 }).o2, undefined);
  const before = db.state.audit.length;
  assert.throws(() => recordVitals(db, NURSE, p.id, { hr: 80, o2: 'yes' }), /On oxygen must be true or false/);
  assert.throws(() => recordVitals(db, NURSE, p.id, { o2: true }), /Enter at least one valid vital sign/);
  assert.equal(db.state.audit.length, before);
});

test('audit summary lists o2 only when the patient is on oxygen', () => {
  const { db } = makeDb();
  const p = admitPatient(db, DOC, input);
  recordVitals(db, NURSE, p.id, { hr: 80, o2: false });
  assert.equal(db.state.audit.at(-1).summary, 'Vitals recorded: hr');
  recordVitals(db, NURSE, p.id, { hr: 80, o2: true });
  assert.equal(db.state.audit.at(-1).summary, 'Vitals recorded: hr, o2');
});

test('rass accepted -5..4 integers, rejects 5, -6, 1.5', () => {
  const { db } = makeDb();
  const p = admitPatient(db, DOC, input);
  for (const rass of [-5, 0, 4]) assert.equal(recordVitals(db, NURSE, p.id, { rass }).rass, rass);
  for (const rass of [5, -6, 1.5, NaN, '0']) {
    assert.throws(() => recordVitals(db, NURSE, p.id, { hr: 80, rass }), /RASS must be a whole number from -5 to \+4/);
  }
  assert.deepEqual(cleanVitals({ hr: 80, rass: null }), { hr: 80 });
});

test('rass never flagged', () => {
  assert.deepEqual(flagVitals({ rass: -4 }), {});
});

test('news2 ignores rass', () => {
  const set = { rr: 16, spo2: 97, sbp: 120, hr: 80, temp: 37, gcs: 15 };
  assert.deepEqual(news2({ ...set, rass: -5 }), news2(set));
});

test('recordVitals with at stores that time; refuses future and older than previous ICU day', () => {
  const { db, setNow } = makeDb(new Date(2026, 11, 18, 8, 0));
  const p = admitPatient(db, DOC, input);
  setNow(new Date(2026, 11, 20, 8, 0));
  const at = new Date(2026, 11, 19, 7, 0); // start of the previous ICU day
  assert.equal(recordVitals(db, NURSE, p.id, { hr: 80 }, at).at, at.toISOString());
  const before = db.state.audit.length;
  assert.throws(() => recordVitals(db, NURSE, p.id, { hr: 80 }, new Date(2026, 11, 20, 8, 1)), { message: 'Time cannot be in the future' });
  assert.throws(() => recordVitals(db, NURSE, p.id, { hr: 80 }, new Date(2026, 11, 19, 6, 59)), { message: 'Entries are limited to the current and previous ICU day' });
  assert.throws(() => assertEntryTime(db, new Date('x')), { message: 'Invalid time' });
  assert.equal(db.state.audit.length, before);
});

test('recordVitals refuses a time before the patient arrived', () => {
  const { db } = makeDb(new Date(2026, 11, 20, 8, 0));
  const p = admitPatient(db, DOC, input);
  assert.throws(() => recordVitals(db, NURSE, p.id, { hr: 80 }, new Date(2026, 11, 20, 7, 59)), { message: 'Time cannot be before the patient arrived' });
  assert.equal(db.state.vitals.length, 0);
});
