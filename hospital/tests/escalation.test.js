import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE } from './helpers.js';
import { escalationStatus, recordInformed, recordReviewed, escalationTriggerLevel } from '../src/domain/escalation.js';
import { activeOverride, setObsOverride, obsStatus } from '../src/domain/obs.js';
import { admitPatient, transferPatient, dischargePatient, getPatient } from '../src/domain/patients.js';
import { recordVitals } from '../src/domain/vitals.js';
import { news2 } from '../src/domain/news2.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';

const START = new Date(2026, 11, 20, 8, 0);
const plus = min => new Date(START.getTime() + min * 60_000);
const iso = min => plus(min).toISOString();

const NORMAL = { rr: 16, spo2: 98, sbp: 120, hr: 70, temp: 37, gcs: 15 };
const FIVE = { ...NORMAL, rr: 22, hr: 115, temp: 38.5 }; // 5
const SINGLE3 = { ...NORMAL, rr: 26 }; // 3, in one parameter
const SEVEN = { ...NORMAL, rr: 26, hr: 135, temp: 38.5 }; // 7

function setup(unit = 'ward', bed = 'W1') {
  const { db, setNow } = makeDb(START);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  const { id } = admitPatient(db, DOC, {
    name: 'Test Patient', sex: 'Female', dob: '1960-04-02', diagnosis: 'Pneumonia', attending: DOC.name, unit, bed,
  });
  const at = min => setNow(plus(min));
  return {
    db, id, at,
    vitals: (min, v) => { at(min); recordVitals(db, NURSE, id, v); },
    status: min => escalationStatus(db, getPatient(db, id), plus(min)),
    inform: (min, over) => { at(min); return recordInformed(db, NURSE, id, { doctorId: DOC.id, ...over }); },
    review: (min, over) => { at(min); return recordReviewed(db, DOC, id, { outcome: 'Continue current plan', ...over }); },
  };
}
const open = s => [s.open, s.level, s.triggerAt];
const lastAudit = db => db.state.audit.at(-1).summary;

test('escalationTriggerLevel', () => {
  const level = v => escalationTriggerLevel(news2(v));
  assert.equal(level(NORMAL), null);
  assert.equal(level({ ...NORMAL, hr: 115, temp: 38.5 }), null); // 3, no single 3
  assert.equal(level(SINGLE3), 'urgent');
  assert.equal(level(FIVE), 'urgent');
  assert.equal(level({ ...FIVE, temp: 39.5 }), 'urgent'); // 6
  assert.equal(level(SEVEN), 'emergency');
  assert.equal(escalationTriggerLevel(null), null);
});

test('NEWS2 5 set on ward opens urgent; informed late after 30 min; review late after 60', () => {
  const t = setup();
  assert.deepEqual(t.status(0), { open: false, lastReviewed: null });
  t.vitals(10, FIVE);
  assert.deepEqual(t.status(10), {
    open: true, level: 'urgent', triggerAt: iso(10), informed: null, reviewed: null,
    informedLate: false, reviewLate: false, minutesOpen: 0,
  });
  assert.equal(t.status(40).informedLate, false);
  assert.equal(t.status(41).informedLate, true);
  assert.equal(t.status(70).reviewLate, false);
  assert.equal(t.status(71).reviewLate, true);
  assert.equal(t.status(71).minutesOpen, 61);
  assert.equal(t.db.state.escalations.length, 0, 'records are created by the first write');
});

test('late is judged by the time informed, not the time looked at', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.inform(100, { at: plus(30) });
  assert.equal(t.status(100).informedLate, false);
  const u = setup();
  u.vitals(0, FIVE);
  u.inform(31);
  assert.equal(u.status(31).informedLate, true);
});

test('single-parameter 3 opens urgent', () => {
  const t = setup();
  t.vitals(0, SINGLE3);
  assert.deepEqual(open(t.status(0)), [true, 'urgent', iso(0)]);
});

test('later triggering and normal sets belong to the open escalation', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.vitals(20, SINGLE3);
  t.vitals(40, NORMAL);
  assert.deepEqual(open(t.status(40)), [true, 'urgent', iso(0)]);
});

test('rise to emergency voids informed and restarts clocks at first ≥7 set', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.inform(10);
  t.vitals(50, SEVEN);
  t.vitals(60, SEVEN);
  t.vitals(65, FIVE);
  const s = t.status(65);
  assert.deepEqual(open(s), [true, 'emergency', iso(50)]);
  assert.equal(s.informed, null);
  assert.equal(s.minutesOpen, 15);
  assert.equal(s.informedLate, false);
  assert.equal(t.status(66).informedLate, true);
  assert.equal(t.status(81).reviewLate, true);
  assert.throws(() => t.inform(66, { at: plus(49) }), { message: 'Time cannot be before the triggering obs' });
  t.inform(66);
  assert.equal(t.db.state.escalations.length, 1);
  const [record] = t.db.state.escalations;
  assert.deepEqual([record.level, record.triggerAt, record.informed.at], ['emergency', iso(50), iso(66)]);
  assert.equal(t.status(66).informed.at, iso(66));
});

test('review without informed closes; record shows informed null', () => {
  const t = setup();
  t.vitals(0, FIVE);
  const record = t.review(20);
  assert.ok(record.id);
  assert.deepEqual({ ...record, id: undefined }, {
    id: undefined, patientId: t.id, level: 'urgent', triggerAt: iso(0), informed: null,
    reviewed: { at: iso(20), recordedAt: iso(20), by: { name: DOC.name, role: 'doctor' }, outcome: 'Continue current plan' },
    voidedInformed: [], endedAt: null, endedReason: null,
  });
  assert.deepEqual(t.status(20), { open: false, lastReviewed: record });
});

test('review after a rise drops the urgent informed step', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.inform(5);
  t.vitals(10, SEVEN);
  const record = t.review(20);
  assert.deepEqual([record.level, record.triggerAt, record.informed], ['emergency', iso(10), null]);
  assert.equal(t.db.state.escalations.length, 1);
});

test('review keeps an informed step at the same level', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.inform(5);
  assert.equal(t.review(20).informed.at, iso(5));
  assert.equal(t.db.state.escalations.length, 1);
});

test('after review: same level within 720 min stays closed; higher level opens; same level after 720 min opens', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.review(20);
  t.vitals(60, FIVE);
  t.vitals(740, FIVE); // exactly 720 min after the review
  assert.equal(t.status(740).open, false);
  t.vitals(741, FIVE);
  assert.deepEqual(open(t.status(741)), [true, 'urgent', iso(741)]);

  const u = setup();
  u.vitals(0, FIVE);
  u.review(20);
  u.vitals(30, FIVE);
  u.vitals(40, SEVEN);
  assert.deepEqual(open(u.status(40)), [true, 'emergency', iso(40)]);
  u.review(50);
  u.vitals(60, SEVEN);
  assert.equal(u.status(60).open, false);
  u.vitals(771, FIVE); // a lower level re-opens only after 720 min
  assert.deepEqual(open(u.status(771)), [true, 'urgent', iso(771)]);
  u.review(772);
  assert.equal(u.status(772).lastReviewed.reviewed.at, iso(772));
  u.vitals(773, SINGLE3);
  assert.equal(u.status(773).open, false, 'the older emergency sets do not re-open it');
});

test('a higher set charted before the review but entered after it opens a new escalation', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.review(30);
  recordVitals(t.db, NURSE, t.id, SEVEN, plus(15));
  assert.deepEqual(open(t.status(30)), [true, 'emergency', iso(15)]);
});

test('informed time >120 min back refused; future refused; nurse cannot review; audit summaries exact, no doctor name', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.at(200);
  const inform = over => () => recordInformed(t.db, NURSE, t.id, { doctorId: DOC.id, ...over });
  const audits = t.db.state.audit.length;
  assert.throws(inform({ at: plus(79) }), { message: 'Time cannot be more than 2 h ago' });
  assert.throws(inform({ at: plus(201) }), { message: 'Time cannot be in the future' });
  assert.throws(inform({ at: 'nonsense' }), { message: 'Invalid time' });
  assert.throws(inform({ doctorId: NURSE.id }), { message: 'Choose a doctor' });
  assert.throws(inform({ doctorId: 'nobody' }), { message: 'Choose a doctor' });
  assert.throws(inform({ doctorId: null }), { message: 'Name the doctor informed' });
  assert.throws(inform({ doctorId: null, doctorOther: '  ' }), { message: 'Name the doctor informed' });
  assert.throws(() => recordReviewed(t.db, NURSE, t.id, { outcome: 'Plan changed' }), { message: 'Not permitted: nurse cannot escalationReview' });
  assert.throws(() => recordReviewed(t.db, DOC, t.id, { outcome: 'Fine' }), { message: 'Unknown outcome' });
  assert.throws(() => recordReviewed(t.db, DOC, t.id, { outcome: 'Plan changed', at: plus(201) }), { message: 'Time cannot be in the future' });
  assert.throws(() => recordReviewed(t.db, DOC, t.id, { outcome: 'Plan changed', at: plus(-1) }), { message: 'Time cannot be before the triggering obs' });
  assert.equal(t.db.state.audit.length, audits);
  assert.equal(t.db.state.escalations.length, 0);

  const record = inform({ at: plus(80), doctorId: null, doctorOther: ' Dr. Secret Name ' })();
  assert.deepEqual(record.informed, { at: iso(80), by: { name: NURSE.name, role: 'nurse' }, doctorId: null, doctorOther: 'Dr. Secret Name' });
  assert.equal(lastAudit(t.db), 'Escalation: doctor informed');
  assert.throws(inform(), { message: 'Doctor already informed' });
  t.review(210, { outcome: 'Refer to critical care' });
  assert.equal(lastAudit(t.db), 'Escalation reviewed: Refer to critical care');
  assert.ok(t.db.state.audit.every(a => !a.summary.includes('Secret') && !a.summary.includes('Quill')));
});

test('a chosen doctor is stored by id only', () => {
  const t = setup();
  t.vitals(0, FIVE);
  const record = t.inform(1, { doctorOther: 'ignored' });
  assert.deepEqual([record.informed.doctorId, record.informed.doctorOther], [DOC.id, null]);
});

test('writes are refused with no open escalation, off the ward and after discharge', () => {
  const t = setup();
  assert.throws(() => t.inform(0), { message: 'No open escalation' });
  assert.throws(() => t.review(0), { message: 'No open escalation' });
  t.vitals(0, FIVE);
  t.review(1);
  assert.throws(() => t.inform(2), { message: 'No open escalation' });
  transferPatient(t.db, DOC, t.id, { unit: 'icu', bed: 'ICU-1' });
  assert.throws(() => t.review(3), { message: 'Patient is not on the ward' });
  dischargePatient(t.db, DOC, t.id, 'Home');
  assert.throws(() => t.inform(4), { message: 'Patient is discharged' });
});

test('leaving the ward ends an open escalation', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.inform(5);
  t.at(30);
  transferPatient(t.db, DOC, t.id, { unit: 'icu', bed: 'ICU-1' });
  const [record] = t.db.state.escalations;
  assert.deepEqual([record.endedAt, record.endedReason], [iso(30), 'left ward']);
  assert.equal(t.status(30), null);
  t.at(60);
  transferPatient(t.db, DOC, t.id, { unit: 'ward', bed: 'W1' });
  assert.deepEqual(t.status(60), { open: false, lastReviewed: null });
});

test('a reviewed escalation is history after a return to the ward, and discharge ends an open one', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.review(5);
  t.at(10);
  transferPatient(t.db, DOC, t.id, { unit: 'icu', bed: 'ICU-1' });
  t.at(20);
  transferPatient(t.db, DOC, t.id, { unit: 'ward', bed: 'W1' });
  assert.deepEqual(t.status(20), { open: false, lastReviewed: null });
  assert.equal(t.db.state.escalations[0].endedAt, null);
  t.vitals(30, FIVE);
  assert.deepEqual(open(t.status(30)), [true, 'urgent', iso(30)]);
  t.inform(31);
  t.at(40);
  dischargePatient(t.db, DOC, t.id, 'Home');
  assert.equal(t.db.state.escalations[1].endedReason, 'left ward');
  assert.equal(t.status(40), null);
});

test('ER/ICU sets do not open ward escalations', () => {
  for (const [unit, bed] of [['er', 'ER-1'], ['icu', 'ICU-1']]) {
    const t = setup(unit, bed);
    t.vitals(0, SEVEN);
    assert.equal(t.status(0), null);
    t.at(10);
    transferPatient(t.db, DOC, t.id, { unit: 'ward', bed: 'W1' });
    assert.deepEqual(t.status(10), { open: false, lastReviewed: null });
  }
});

const override = (t, intervalMin) => setObsOverride(t.db, DOC, t.id, { intervalMin, durationMin: null });
const ENDED = 'Obs frequency override ended: deterioration';
const endedAudits = t => t.db.state.audit.filter(a => a.summary === ENDED);

test("relaxed override (480) ended by a NEWS2 7 set with audit 'Obs frequency override ended: deterioration'", () => {
  const t = setup();
  override(t, 480);
  t.vitals(30, SEVEN);
  const [o] = t.db.state.obsOverrides;
  assert.deepEqual([o.endedAt, o.endedReason], [iso(30), 'deterioration']);
  assert.equal(obsStatus(t.db, getPatient(t.db, t.id), t.db.now()).intervalMin, 15);
  assert.equal(endedAudits(t).length, 1);
  const [entry] = endedAudits(t);
  assert.deepEqual([entry.patientId, entry.actor, entry.at], [t.id, { name: 'System', role: 'system' }, iso(30)]);
  // The system's entry follows the vitals entry that caused it.
  const [vitals, ended] = t.db.state.audit.slice(-2);
  assert.deepEqual([vitals.action, vitals.actor.name, ended.action], ['vitals', NURSE.name, 'obs-frequency-ended']);
  assert.equal(new Set(t.db.state.audit.map(a => a.id)).size, t.db.state.audit.length);
});

test('a 15-min override survives', () => {
  const t = setup();
  override(t, 15);
  t.vitals(30, SEVEN);
  assert.equal(activeOverride(t.db, getPatient(t.db, t.id), t.db.now()).intervalMin, 15);
  assert.equal(endedAudits(t).length, 0);
});

test('the override ends on a rise, not on a set that neither opens nor raises', () => {
  const t = setup();
  t.vitals(0, FIVE);
  override(t, 120);
  t.vitals(10, FIVE); // already open at this level
  t.vitals(20, NORMAL);
  assert.equal(endedAudits(t).length, 0);
  t.vitals(30, SEVEN);
  assert.equal(endedAudits(t).length, 1);
});

test('a set within 12 h of review, at the reviewed level, leaves the override', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.review(5);
  override(t, 480);
  t.vitals(60, FIVE);
  assert.equal(endedAudits(t).length, 0);
});

test('an override no longer than the new interval survives', () => {
  const t = setup();
  override(t, 60);
  t.vitals(0, FIVE);
  assert.equal(endedAudits(t).length, 0);
});

test('off the ward, a triggering set ends nothing', () => {
  const t = setup('icu', 'ICU-1');
  t.vitals(0, SEVEN);
  assert.equal(endedAudits(t).length, 0);
});

test('a higher set typed in after the review opens an escalation and ends a relaxed override', () => {
  const t = setup();
  t.vitals(30, FIVE);
  t.review(40);
  override(t, 480);
  t.at(45);
  recordVitals(t.db, NURSE, t.id, SEVEN, plus(15));
  assert.deepEqual(open(t.status(45)), [true, 'emergency', iso(15)]);
  assert.equal(t.db.state.obsOverrides[0].endedReason, 'deterioration');
  assert.equal(endedAudits(t).length, 1);
  const set = t.db.state.vitals.at(-1);
  assert.deepEqual([set.at, set.recordedAt], [iso(15), iso(45)]);
  t.review(50);
  assert.equal(t.status(50).open, false, 'the new review covers it');
});

test('entry order, not the backdated review time, decides what a review has covered', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.at(60);
  recordReviewed(t.db, DOC, t.id, { outcome: 'Plan changed', at: plus(10) });
  t.at(70);
  recordVitals(t.db, NURSE, t.id, SEVEN, plus(5));
  assert.deepEqual(open(t.status(70)), [true, 'emergency', iso(5)]);
});

test('a set without an entry time counts as entered when charted', () => {
  const t = setup();
  t.vitals(30, FIVE);
  t.review(40);
  t.at(45);
  recordVitals(t.db, NURSE, t.id, SEVEN, plus(15));
  delete t.db.state.vitals.at(-1).recordedAt;
  assert.equal(t.status(45).open, false);
});

test('an informed step voided by a rise is kept in voidedInformed', () => {
  const t = setup();
  t.vitals(0, FIVE);
  const first = t.inform(5).informed;
  t.vitals(10, SEVEN);
  const second = t.inform(15);
  assert.deepEqual(second.voidedInformed, [{ ...first, level: 'urgent' }]);
  assert.equal(second.informed.at, iso(15));
  const reviewed = t.review(20);
  assert.deepEqual(reviewed.voidedInformed, [{ ...first, level: 'urgent' }]);
  assert.equal(reviewed.informed.at, iso(15));

  const u = setup();
  u.vitals(0, FIVE);
  const informed = u.inform(5).informed;
  u.vitals(10, SEVEN);
  const record = u.review(20);
  assert.deepEqual([record.informed, record.voidedInformed], [null, [{ ...informed, level: 'urgent' }]]);
});

test('review cannot be before the doctor was informed', () => {
  const t = setup();
  t.vitals(0, FIVE);
  t.inform(20);
  t.at(30);
  assert.throws(() => recordReviewed(t.db, DOC, t.id, { outcome: 'Plan changed', at: plus(19) }),
    { message: 'Review cannot be before the doctor was informed' });
  assert.equal(t.db.state.escalations[0].reviewed, null);
  recordReviewed(t.db, DOC, t.id, { outcome: 'Plan changed', at: plus(20) });
});

test('emergency review is late only after 30 min', () => {
  const t = setup();
  t.vitals(0, SEVEN);
  assert.equal(t.status(30).reviewLate, false);
  assert.equal(t.status(31).reviewLate, true);
});

test('a failed vitals save rolls back the override end and its audit entry', () => {
  const t = setup();
  override(t, 480);
  const before = structuredClone(t.db.state);
  const log = t.db.log;
  t.db.log = (actor, action, ...rest) => {
    if (action === 'vitals') throw new Error('boom');
    log(actor, action, ...rest);
  };
  assert.throws(() => t.vitals(30, SEVEN), { message: 'boom' });
  assert.deepEqual(t.db.state, before);
});

test('a surgeon or anaesthetist can be the doctor informed; a theatre nurse cannot', () => {
  for (const doctorId of ['sur-1', 'ana-1']) {
    const t = setup();
    t.vitals(10, FIVE);
    assert.throws(() => t.inform(12, { doctorId: 'thn-1' }), { message: 'Choose a doctor' });
    t.inform(12, { doctorId });
    assert.equal(t.status(12).informed.doctorId, doctorId);
  }
});
