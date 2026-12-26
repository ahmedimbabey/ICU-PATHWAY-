import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';
import { setEdd, setMedicallyFit, setChecklistItem, dischargePlanStatus } from '../src/domain/discharge-plan.js';
import { admitPatient, transferPatient, dischargePatient, getPatient } from '../src/domain/patients.js';
import { DISCHARGE_CHECKLIST } from '../src/data/ward.js';

// Sunday 20 December 2026.
const START = new Date(2026, 11, 20, 8, 0);
const day = (n, hour = 8, min = 0) => new Date(2026, 11, 20 + n, hour, min);
const LABELS = DISCHARGE_CHECKLIST.map(c => c.label);

const admit = (db, unit = 'ward', bed = 'W1') => admitPatient(db, DOC, {
  name: 'Test Patient', sex: 'Female', dob: '1960-04-02', diagnosis: 'Pneumonia', attending: DOC.name, unit, bed,
});
const setup = () => {
  const made = makeDb(START);
  const { id } = admit(made.db);
  const status = (now = made.db.now()) => dischargePlanStatus(getPatient(made.db, id), now);
  const lastAudit = () => made.db.state.audit.at(-1).summary;
  return { ...made, id, status, lastAudit };
};

test('an untouched ward patient has an empty plan', () => {
  const { status } = setup();
  assert.deepEqual(status(), { edd: null, eddLabel: null, fit: false, done: 0, total: 6, missing: LABELS });
});

test('setEdd: today to 60 days ahead, with an audit line', () => {
  const { db, id, status, lastAudit } = setup();
  setEdd(db, DOC, id, '2026-12-20');
  assert.equal(status().edd, '2026-12-20');
  assert.equal(lastAudit(), 'EDD set: 2026-12-20');
  setEdd(db, DOC, id, '2027-02-18'); // +60
  assert.equal(lastAudit(), 'EDD set: 2027-02-18');
  const audits = db.state.audit.length;
  assert.throws(() => setEdd(db, DOC, id, '2026-12-19'), /past/);
  assert.throws(() => setEdd(db, DOC, id, '2027-02-19'), /60 days/);
  assert.throws(() => setEdd(db, DOC, id, '2027-02-18'), /already/);
  for (const bad of ['2026-12-32', '', undefined, 'tomorrow']) assert.throws(() => setEdd(db, DOC, id, bad), /date/);
  assert.equal(db.state.audit.length, audits);
  assert.equal(status().edd, '2027-02-18');
});

test('setEdd judges today by the local calendar date, late in the evening too', () => {
  const { db, setNow, id } = setup();
  setNow(day(0, 23, 59));
  assert.throws(() => setEdd(db, DOC, id, '2026-12-19'), /past/);
  setEdd(db, DOC, id, '2026-12-20');
});

test('eddLabel: Today, Tomorrow, weekday date, Overdue N d', () => {
  const { db, id, status } = setup();
  setEdd(db, DOC, id, '2027-01-01');
  assert.equal(status(day(12, 0, 1)).eddLabel, 'Today');
  assert.equal(status(day(11, 23, 59)).eddLabel, 'Tomorrow');
  assert.equal(status(day(10)).eddLabel, 'Fri 1 Jan');
  assert.equal(status(day(13, 0, 1)).eddLabel, 'Overdue 1 d');
  assert.equal(status(day(14)).eddLabel, 'Overdue 2 d');
  setEdd(db, DOC, id, '2027-01-02');
  assert.equal(status().eddLabel, 'Sat 2 Jan');
});

test('setMedicallyFit: toggle with audit lines; no-op refused', () => {
  const { db, id, status, lastAudit } = setup();
  assert.throws(() => setMedicallyFit(db, DOC, id, false), /already/);
  setMedicallyFit(db, DOC, id, true);
  assert.equal(status().fit, true);
  assert.equal(lastAudit(), 'Medically fit for discharge');
  const plan = getPatient(db, id).dischargePlan;
  assert.deepEqual([plan.fitAt, plan.fitBy], [START.toISOString(), { name: DOC.name, role: 'doctor' }]);
  assert.throws(() => setMedicallyFit(db, DOC, id, true), /already/);
  assert.throws(() => setMedicallyFit(db, DOC, id, 'no'), /true or false/);
  setMedicallyFit(db, DOC, id, false);
  assert.equal(status().fit, false);
  assert.equal(lastAudit(), 'Medically fit removed');
  assert.deepEqual([getPatient(db, id).dischargePlan.fitAt, getPatient(db, id).dischargePlan.fitBy], [null, null]);
});

test('setChecklistItem: tick and untick with audit lines, done/total and missing', () => {
  const { db, id, status, lastAudit } = setup();
  assert.throws(() => setChecklistItem(db, NURSE, id, 'transport', false), /already/);
  setChecklistItem(db, NURSE, id, 'transport', true);
  assert.equal(lastAudit(), 'Discharge checklist: Transport arranged');
  assert.deepEqual(getPatient(db, id).dischargePlan.checks.transport,
    { at: START.toISOString(), by: { name: NURSE.name, role: 'nurse' } });
  assert.deepEqual([status().done, status().total], [1, 6]);
  assert.deepEqual(status().missing, LABELS.filter(l => l !== 'Transport arranged'));
  assert.throws(() => setChecklistItem(db, NURSE, id, 'transport', true), /already/);
  assert.throws(() => setChecklistItem(db, NURSE, id, 'parking', true), /Unknown checklist item/);
  assert.throws(() => setChecklistItem(db, NURSE, id, 'medicines', 1), /true or false/);
  setChecklistItem(db, DOC, id, 'transport', false);
  assert.equal(lastAudit(), 'Discharge checklist unticked: Transport arranged');
  assert.equal(status().done, 0);
});

test('roles: a nurse ticks but cannot set the EDD or fit flag', () => {
  const { db, id } = setup();
  assert.throws(() => setEdd(db, NURSE, id, '2026-12-21'), /Not permitted/);
  assert.throws(() => setMedicallyFit(db, NURSE, id, true), /Not permitted/);
  assert.throws(() => setChecklistItem(db, ADMIN, id, 'transport', true), /Not permitted/);
  setChecklistItem(db, NURSE, id, 'transport', true);
});

test('refused off the ward and after discharge', () => {
  const { db, id, status } = setup();
  const icu = admit(db, 'icu', 'ICU-1');
  assert.equal(dischargePlanStatus(getPatient(db, icu.id), START), null);
  assert.throws(() => setEdd(db, DOC, icu.id, '2026-12-21'), /not on the ward/);
  assert.throws(() => setMedicallyFit(db, DOC, icu.id, true), /not on the ward/);
  assert.throws(() => setChecklistItem(db, NURSE, icu.id, 'transport', true), /not on the ward/);
  dischargePatient(db, DOC, id, 'Home');
  assert.equal(status(), null);
  assert.throws(() => setEdd(db, DOC, id, '2026-12-21'), /discharged/);
});

test('leaving the ward clears the plan; a bed move keeps it and the audit keeps history', () => {
  const { db, id, status } = setup();
  const fill = () => {
    setEdd(db, DOC, id, '2026-12-22');
    setMedicallyFit(db, DOC, id, true);
    setChecklistItem(db, NURSE, id, 'transport', true);
  };
  fill();
  transferPatient(db, DOC, id, { unit: 'ward', bed: 'W2' });
  assert.equal(status().done, 1);
  transferPatient(db, DOC, id, { unit: 'icu', bed: 'ICU-1' });
  assert.equal(getPatient(db, id).dischargePlan, null);
  transferPatient(db, DOC, id, { unit: 'ward', bed: 'W1' });
  assert.deepEqual(status(), { edd: null, eddLabel: null, fit: false, done: 0, total: 6, missing: LABELS });
  assert.ok(db.state.audit.some(a => a.summary === 'EDD set: 2026-12-22'));
  fill();
  dischargePatient(db, DOC, id, 'Home');
  assert.equal(getPatient(db, id).dischargePlan, null);
});
