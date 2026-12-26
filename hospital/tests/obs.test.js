import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, emptyState, DOC, NURSE } from './helpers.js';
import { createDb } from '../src/db.js';
import {
  wardStayStart, news2Interval, activeOverride, setObsOverride, cancelObsOverride, obsStatus,
} from '../src/domain/obs.js';
import { admitPatient, transferPatient, dischargePatient, getPatient } from '../src/domain/patients.js';
import { recordVitals } from '../src/domain/vitals.js';
import { news2 } from '../src/domain/news2.js';
import {
  OVERRIDE_INTERVALS, OVERRIDE_DURATIONS, OVERRIDE_REASONS, ESCALATION, RISK_TOOLS, RISK_FIRST_DUE_MIN,
  RISK_OVERDUE_MIN, DISCHARGE_CHECKLIST, EDD_MAX_DAYS, intervalLabel,
} from '../src/data/ward.js';

const START = new Date(2026, 11, 20, 8, 0);
const plus = min => new Date(START.getTime() + min * 60_000);
const iso = min => plus(min).toISOString();

// NEWS2 0; change one value to raise the score.
const NORMAL = { rr: 16, spo2: 98, sbp: 120, hr: 70, temp: 37, gcs: 15 };

const admit = (db, unit = 'ward', bed = 'W1') => admitPatient(db, DOC, {
  name: 'Test Patient', sex: 'Female', dob: '1960-04-02', diagnosis: 'Pneumonia', attending: DOC.name, unit, bed,
});
const override = (over = {}) => ({ intervalMin: 60, durationMin: 480, reason: 'Clinical concern', ...over });
const lastAudit = db => db.state.audit.at(-1).summary;

test('ward constants', () => {
  assert.deepEqual(OVERRIDE_INTERVALS, [15, 30, 60, 120, 240, 360, 480, 720]);
  assert.deepEqual(OVERRIDE_DURATIONS, [240, 480, 720, 1440, null]);
  assert.deepEqual(OVERRIDE_REASONS, ['Post-procedure', 'Clinical concern', 'End of life care', 'Stable — reduce frequency', 'Other']);
  assert.deepEqual([ESCALATION.levels.urgent.informedMin, ESCALATION.levels.urgent.reviewedMin], [30, 60]);
  assert.deepEqual([ESCALATION.levels.emergency.informedMin, ESCALATION.levels.emergency.reviewedMin], [15, 30]);
  assert.deepEqual(ESCALATION.REVIEW_OUTCOMES, ['Plan changed', 'Continue current plan', 'Refer to critical care', 'Treatment escalation plan / limits agreed']);
  assert.equal(ESCALATION.REOPEN_AFTER_MIN, 720);
  assert.equal(ESCALATION.INFORMED_BACK_MIN, 120);
  assert.equal(RISK_FIRST_DUE_MIN, 1440);
  assert.equal(RISK_OVERDUE_MIN, 120);
  assert.equal(EDD_MAX_DAYS, 60);
  assert.deepEqual(DISCHARGE_CHECKLIST.map(c => c.label), ['Medicines reconciled', 'Discharge prescription ready',
    'Follow-up arranged', 'Transport arranged', 'Patient and family education', 'Equipment / home support arranged']);
});

test('risk tools carry the items, points, levels and redo intervals of the design', () => {
  const points = id => RISK_TOOLS[id].items.map(i => i.options.map(o => o.points));
  const levels = id => RISK_TOOLS[id].levels.map(l => [l.min, l.max, l.label]);
  assert.deepEqual(Object.keys(RISK_TOOLS), ['morse', 'braden', 'padua', 'must']);
  assert.deepEqual(Object.values(RISK_TOOLS).map(t => t.redoMin), [1440, 1440, 4320, 10080]);
  assert.deepEqual(points('morse'), [[0, 25], [0, 15], [0, 15, 30], [0, 20], [0, 10, 20], [0, 15]]);
  assert.deepEqual(levels('morse'), [[0, 24, 'Low'], [25, 44, 'Moderate'], [45, Infinity, 'High']]);
  assert.deepEqual(points('braden'), [...Array(5).fill([1, 2, 3, 4]), [1, 2, 3]]);
  assert.deepEqual(levels('braden'), [[0, 9, 'Very high'], [10, 12, 'High'], [13, 14, 'Moderate'], [15, 18, 'Mild'], [19, Infinity, 'No risk']]);
  assert.deepEqual(points('padua'), [3, 3, 3, 3, 2, 1, 1, 1, 1, 1, 1].map(n => [0, n]));
  assert.deepEqual(levels('padua'), [[0, 3, 'Low'], [4, Infinity, 'High']]);
  assert.deepEqual(points('must'), [[0, 1, 2], [0, 1, 2], [0, 2]]);
  assert.deepEqual(levels('must'), [[0, 0, 'Low'], [1, 1, 'Medium'], [2, Infinity, 'High']]);
  for (const [id, tool] of Object.entries(RISK_TOOLS)) {
    assert.equal(tool.id, id);
    assert.equal(new Set(tool.items.map(i => i.id)).size, tool.items.length, id);
    assert.ok(tool.items.every(i => i.label && i.options.every(o => o.label)), id);
  }
});

test('intervalLabel', () => {
  assert.deepEqual(OVERRIDE_INTERVALS.map(intervalLabel),
    ['Continuous', 'Every 30 min', 'Hourly', '2-hourly', '4-hourly', '6-hourly', '8-hourly', '12-hourly']);
});

test('news2Interval', () => {
  const interval = over => news2Interval(news2({ ...NORMAL, ...over }));
  assert.equal(interval({}), 720);
  assert.equal(interval({ hr: 115, temp: 38.5 }), 240); // 3, no single 3
  assert.equal(interval({ rr: 26 }), 60); // single 3, total 3
  assert.equal(interval({ rr: 22, hr: 115, temp: 38.5 }), 60); // 5
  assert.equal(interval({ rr: 26, hr: 135, temp: 38.5 }), 15); // 7
  assert.equal(interval({ hr: 95 }), 240); // 1
  assert.equal(interval({ rr: 22, hr: 115 }), 240); // 4, no single 3
  assert.equal(interval({ rr: 26, hr: 95 }), 60); // single 3, total 4
  assert.equal(interval({ rr: 22, hr: 115, temp: 39.5 }), 60); // 6
});

test('wardStayStart: the ward arrival, unchanged by a bed move within the ward', () => {
  const { db, setNow } = makeDb(START);
  const { id } = admit(db, 'icu', 'ICU-1');
  assert.equal(wardStayStart(getPatient(db, id)), null);
  setNow(plus(60));
  transferPatient(db, DOC, id, { unit: 'ward', bed: 'W1' });
  setNow(plus(120));
  transferPatient(db, DOC, id, { unit: 'ward', bed: 'W2' });
  assert.equal(wardStayStart(getPatient(db, id)), iso(60));
});

test('obs due at ward arrival with no ward vitals', () => {
  const { db, setNow } = makeDb(START);
  const { id } = admit(db, 'er', 'ER-1');
  recordVitals(db, NURSE, id, NORMAL);
  setNow(plus(60));
  transferPatient(db, DOC, id, { unit: 'ward', bed: 'W1' });
  setNow(plus(70));
  assert.deepEqual(obsStatus(db, getPatient(db, id), db.now()), {
    lastAt: null, score: null, intervalMin: null, source: 'news2', override: null, dueAt: iso(60), flag: 'red', minutesToDue: -10,
  });
});

test('a set charted at the moment of arrival counts', () => {
  const { db } = makeDb(START);
  const { id } = admit(db);
  recordVitals(db, NURSE, id, NORMAL);
  const s = obsStatus(db, getPatient(db, id), db.now());
  assert.equal(s.lastAt, iso(0));
  assert.equal(s.score.total, 0);
  assert.equal(s.intervalMin, 720);
  assert.equal(s.dueAt, iso(720));
});

test('partial set does not reset the clock', () => {
  const { db, setNow } = makeDb(START);
  const { id } = admit(db);
  recordVitals(db, NURSE, id, { ...NORMAL, hr: 95 });
  setNow(plus(30));
  recordVitals(db, NURSE, id, { hr: 130 });
  const s = obsStatus(db, getPatient(db, id), db.now());
  assert.equal(s.lastAt, iso(0));
  assert.equal(s.score.total, 1);
  assert.equal(s.dueAt, iso(240));
});

test('flags: ok, amber within 30 min and at the due time, red once past it', () => {
  const { db } = makeDb(START);
  const { id } = admit(db);
  recordVitals(db, NURSE, id, { ...NORMAL, rr: 26 }); // hourly
  const at = min => { const s = obsStatus(db, getPatient(db, id), plus(min)); return [s.flag, s.minutesToDue]; };
  assert.deepEqual(at(29), ['ok', 31]);
  assert.deepEqual(at(30), ['amber', 30]);
  assert.deepEqual(at(60), ['amber', 0]);
  assert.deepEqual(at(61), ['red', -1]);
});

test('override replaces the interval while active, and expires at until', () => {
  const { db, setNow } = makeDb(START);
  const { id } = admit(db);
  recordVitals(db, NURSE, id, NORMAL);
  setNow(plus(10));
  const record = setObsOverride(db, DOC, id, override());
  assert.equal(lastAudit(db), 'Obs frequency: Hourly for 8 h');
  assert.ok(record.id);
  assert.deepEqual({ ...record, id: undefined }, {
    id: undefined, patientId: id, intervalMin: 60, durationMin: 480, reason: 'Clinical concern', setAt: iso(10),
    setBy: { name: DOC.name, role: 'doctor' }, until: iso(490), endedAt: null, endedReason: null,
  });
  const patient = getPatient(db, id);
  const during = obsStatus(db, patient, plus(489));
  assert.deepEqual([during.source, during.intervalMin, during.dueAt], ['override', 60, iso(60)]);
  assert.deepEqual(during.override, record);
  assert.equal(activeOverride(db, patient, plus(490)), null);
  const after = obsStatus(db, patient, plus(490));
  assert.deepEqual([after.source, after.intervalMin, after.override, after.dueAt], ['news2', 720, null, iso(720)]);
});

test('every duration is audited in hours, or until cancelled', () => {
  const { db } = makeDb(START);
  const { id } = admit(db);
  for (const [durationMin, text] of [[240, 'for 4 h'], [480, 'for 8 h'], [720, 'for 12 h'], [1440, 'for 24 h']]) {
    setObsOverride(db, DOC, id, override({ durationMin }));
    assert.equal(lastAudit(db), `Obs frequency: Hourly ${text}`);
  }
  const open = setObsOverride(db, DOC, id, override({ intervalMin: 480, durationMin: null, reason: undefined }));
  assert.equal(lastAudit(db), 'Obs frequency: 8-hourly until cancelled');
  assert.equal(open.until, null);
  assert.equal(open.reason, null);
  assert.equal(activeOverride(db, getPatient(db, id), plus(100_000)).intervalMin, 480);
});

test('a new override replaces the active one', () => {
  const { db } = makeDb(START);
  const { id } = admit(db);
  setObsOverride(db, DOC, id, override());
  setObsOverride(db, DOC, id, override({ intervalMin: 30 }));
  assert.deepEqual(db.state.obsOverrides.map(o => [o.intervalMin, o.endedReason]), [[60, 'replaced'], [30, null]]);
});

test('cancel ends the override', () => {
  const { db, setNow } = makeDb(START);
  const { id } = admit(db);
  setObsOverride(db, DOC, id, override());
  assert.throws(() => cancelObsOverride(db, NURSE, id), { message: 'Not permitted: nurse cannot obsFrequency' });
  setNow(plus(5));
  cancelObsOverride(db, DOC, id);
  assert.equal(lastAudit(db), 'Obs frequency override cancelled');
  assert.equal(activeOverride(db, getPatient(db, id), db.now()), null);
  assert.deepEqual([db.state.obsOverrides[0].endedAt, db.state.obsOverrides[0].endedReason], [iso(5), 'cancelled']);
  assert.throws(() => cancelObsOverride(db, DOC, id), { message: 'No obs frequency override to cancel' });
});

test('cancel judges the override at a single instant', () => {
  let clock = START;
  let step = 0;
  const db = createDb({ storage: null, now: () => { const t = clock; clock = new Date(t.getTime() + step); return t; }, seed: emptyState });
  const { id } = admit(db);
  setObsOverride(db, DOC, id, override({ durationMin: 240 }));
  clock = plus(239);
  step = 60_000; // the override runs out on the second look at the clock
  cancelObsOverride(db, DOC, id);
  assert.equal(db.state.obsOverrides[0].endedReason, 'cancelled');
});

test('override refusals leave nothing behind', () => {
  const { db } = makeDb(START);
  const { id } = admit(db);
  const icu = admit(db, 'icu', 'ICU-1');
  const audits = db.state.audit.length;
  assert.throws(() => setObsOverride(db, NURSE, id, override()), { message: 'Not permitted: nurse cannot obsFrequency' });
  assert.throws(() => setObsOverride(db, DOC, icu.id, override()), { message: 'Patient is not on the ward' });
  assert.throws(() => setObsOverride(db, DOC, id, override({ intervalMin: 45 })), { message: 'Unknown obs interval' });
  assert.throws(() => setObsOverride(db, DOC, id, override({ durationMin: 60 })), { message: 'Unknown duration' });
  assert.throws(() => setObsOverride(db, DOC, id, override({ durationMin: undefined })), { message: 'Unknown duration' });
  assert.throws(() => setObsOverride(db, DOC, id, override({ reason: 'Because' })), { message: 'Unknown reason' });
  assert.equal(db.state.obsOverrides.length, 0);
  assert.equal(db.state.audit.length, audits);
  dischargePatient(db, DOC, id, 'Home');
  assert.throws(() => setObsOverride(db, DOC, id, override()), { message: 'Patient is discharged' });
});

test('a bed move within the ward keeps the override', () => {
  const { db } = makeDb(START);
  const { id } = admit(db);
  setObsOverride(db, DOC, id, override());
  transferPatient(db, DOC, id, { unit: 'ward', bed: 'W2' });
  assert.equal(activeOverride(db, getPatient(db, id), db.now()).intervalMin, 60);
});

test('transfer to ICU ends the override; obsStatus is null off the ward', () => {
  const { db, setNow } = makeDb(START);
  const { id } = admit(db);
  setObsOverride(db, DOC, id, override({ durationMin: null }));
  setNow(plus(30));
  transferPatient(db, DOC, id, { unit: 'icu', bed: 'ICU-1' });
  const [o] = db.state.obsOverrides;
  assert.deepEqual([o.endedAt, o.endedReason], [iso(30), 'left ward']);
  assert.equal(obsStatus(db, getPatient(db, id), db.now()), null);
  setNow(plus(60));
  transferPatient(db, DOC, id, { unit: 'ward', bed: 'W1' });
  const back = obsStatus(db, getPatient(db, id), db.now());
  assert.deepEqual([back.override, back.dueAt], [null, iso(60)]);
  assert.equal(db.state.obsOverrides.length, 1);
});

test('discharge ends the override; an expired one is left as it ran out', () => {
  const { db, setNow } = makeDb(START);
  const { id } = admit(db);
  setObsOverride(db, DOC, id, override({ durationMin: 240 }));
  setNow(plus(300));
  setObsOverride(db, DOC, id, override());
  dischargePatient(db, DOC, id, 'Home');
  assert.deepEqual(db.state.obsOverrides.map(o => [o.endedAt, o.endedReason]), [[null, null], [iso(300), 'left ward']]);
  assert.equal(obsStatus(db, getPatient(db, id), db.now()), null);
});
