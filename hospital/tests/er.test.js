import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';
import { triagePatient, erStatus } from '../src/domain/er.js';
import { admitPatient, currentStay, bedText } from '../src/domain/patients.js';
import { vitalsFor, recordVitals } from '../src/domain/vitals.js';
import { BUNDLES } from '../src/data/bundles.js';
import { buildDischargeSummary } from '../src/domain/summary.js';
import { CTAS, LOS_AMBER_MIN, LOS_RED_MIN, ARRIVAL_MODES, COMPLAINTS, ctasInfo } from '../src/data/er.js';

const START = new Date(2026, 11, 20, 8, 0);
const plus = min => new Date(START.getTime() + min * 60_000);
const input = (over = {}) => ({
  name: 'Test Patient', sex: 'Female', dob: '1960-04-02', arrivalMode: 'Walk-in', complaint: 'Fever',
  level: 3, arrivedAt: START.toISOString(), bed: null, ...over,
});

test('ER constants', () => {
  assert.deepEqual(CTAS.map(c => [c.level, c.name, c.colour, c.targetMin]), [
    [1, 'Resuscitation', 'blue', 0], [2, 'Emergent', 'red', 15], [3, 'Urgent', 'yellow', 30],
    [4, 'Less urgent', 'green', 60], [5, 'Non-urgent', 'white', 120]]);
  assert.equal(LOS_AMBER_MIN, 240);
  assert.equal(LOS_RED_MIN, 360);
  assert.deepEqual(ARRIVAL_MODES, ['Walk-in', 'Ambulance', 'Referral', 'Other']);
  assert.deepEqual(COMPLAINTS, ['Chest pain', 'Shortness of breath', 'Abdominal pain', 'Fever', 'Headache',
    'Weakness / stroke symptoms', 'Trauma / injury', 'Altered consciousness', 'Syncope', 'Back pain',
    'Vomiting / diarrhoea', 'Allergic reaction', 'Bleeding', 'Psychiatric / behavioural', 'Other']);
  assert.equal(ctasInfo(2).name, 'Emergent');
});

test('triagePatient creates waiting patient with er record and vitals', () => {
  const { db } = makeDb(START);
  const p = triagePatient(db, NURSE, input({ allergies: ['Penicillin'], vitals: { hr: 110, temp: 38.9 }, suspectedInfection: true }));
  assert.match(p.mrn, /^MRN\d{6}$/);
  assert.equal(p.diagnosis, 'Fever');
  assert.equal(p.attending, null);
  assert.deepEqual(p.allergies, ['Penicillin']);
  assert.equal(currentStay(p).unit, 'er');
  assert.equal(currentStay(p).bed, null);
  assert.deepEqual(p.er, {
    arrivedAt: START.toISOString(), arrivalMode: 'Walk-in', complaint: 'Fever', complaintOther: null, unidentified: false,
    triages: [{ at: START.toISOString(), by: { name: NURSE.name, role: 'nurse' }, level: 3 }],
    suspectedInfection: true, seenAt: null, seenBy: null, decision: null, leftAt: null, outcome: null,
  });
  const [set] = vitalsFor(db, p.id);
  assert.equal(set.hr, 110);
  assert.equal(set.temp, 38.9);
  assert.equal(set.at, START.toISOString());
  assert.equal(db.state.audit.length, 1);
  assert.equal(db.state.audit[0].summary, 'Triaged: CTAS 3, Fever');
  assert.equal(db.state.audit[0].patientId, p.id);
});

test('triage starts the ER admission bundles as admit does', () => {
  // No real ER bundle starts on admission, so add one for this test.
  BUNDLES.push({ id: 'test-er-adm', name: 'Test', units: ['er'], trigger: 'admission', frequency: 'shift', status: 'draft', items: [{ id: 'a', text: 'A' }] });
  try {
    const { db } = makeDb(START);
    const p = triagePatient(db, NURSE, input({ arrivedAt: plus(-180).toISOString() }));
    const mine = db.state.bundleInstances.filter(i => i.patientId === p.id);
    assert.deepEqual(mine.map(i => [i.bundleId, i.startedAt, i.endedAt]), [['test-er-adm', START.toISOString(), null]]);
  } finally {
    BUNDLES.splice(BUNDLES.findIndex(b => b.id === 'test-er-adm'), 1);
  }
});

test('a back-dated arrival back-dates the admission and first stay', () => {
  const { db } = makeDb(START);
  const p = triagePatient(db, NURSE, input({ arrivedAt: plus(-180).toISOString() }));
  assert.equal(p.admittedAt, plus(-180).toISOString());
  assert.equal(p.stays[0].from, plus(-180).toISOString());
  assert.equal(p.er.triages[0].at, START.toISOString());
  assert.ok(recordVitals(db, NURSE, p.id, { hr: 90 }, plus(-120)));
});

test('a date of birth after now is refused', () => {
  const { db } = makeDb(START);
  const before = structuredClone(db.state);
  for (const over of [{ dob: '2026-12-21' }, { dob: '2030-01-01', unidentified: true }]) {
    assert.throws(() => triagePatient(db, NURSE, input(over)), { message: 'Date of birth cannot be in the future' });
    assert.deepEqual(db.state, before);
  }
  assert.ok(triagePatient(db, NURSE, input({ dob: '2026-12-20' })));
});

test('triage: no vitals set when none are given; Other text is kept out of the audit', () => {
  const { db } = makeDb(START);
  const p = triagePatient(db, DOC, input({ complaint: 'Other', complaintOther: ' Hiccups ', vitals: {}, bed: 'ER2' }));
  assert.equal(p.diagnosis, 'Other: Hiccups');
  assert.equal(p.er.complaintOther, 'Hiccups');
  assert.equal(currentStay(p).bed, 'ER2');
  assert.equal(db.state.vitals.length, 0);
  assert.equal(db.state.audit.at(-1).summary, 'Triaged: CTAS 3, Other');
});

test('triage validates and leaves the state unchanged', () => {
  const { db } = makeDb(START);
  const before = structuredClone(db.state);
  for (const [over, message] of [
    [{ complaint: 'Sneezing' }, /Unknown complaint/],
    [{ complaint: 'Other', complaintOther: '  ' }, /Describe the complaint/],
    [{ level: 6 }, /CTAS level/],
    [{ arrivedAt: plus(-13 * 60).toISOString() }, /12 hours/],
    [{ arrivedAt: plus(1).toISOString() }, /future/],
    [{ arrivedAt: 'nonsense' }, /Invalid arrival time/],
    [{ name: ' ' }, /name is required/],
    [{ sex: '' }, /sex is required/],
    [{ sex: 'Unknown' }, /sex is required/],
    [{ dob: null }, /date of birth/],
    [{ dob: '2026-02-31' }, /date of birth/],
    [{ arrivalMode: 'Teleport' }, /Unknown arrival mode/],
    [{ vitals: { hr: 'fast' } }, /valid vital sign/],
  ]) {
    assert.throws(() => triagePatient(db, NURSE, input(over)), message, JSON.stringify(over));
    assert.deepEqual(db.state, before);
  }
  assert.throws(() => triagePatient(db, ADMIN, input()), /Not permitted: admin cannot triage/);
  assert.deepEqual(db.state, before);
});

test('arrival exactly 12 h back is accepted', () => {
  const { db } = makeDb(START);
  assert.ok(triagePatient(db, NURSE, input({ arrivedAt: plus(-12 * 60).toISOString() })));
});

test('unidentified patient', () => {
  const { db } = makeDb(START);
  const anon = () => triagePatient(db, NURSE, input({ unidentified: true, name: '', sex: 'Unknown', dob: null }));
  const a = anon();
  assert.equal(a.name, 'Unknown patient 1');
  assert.equal(a.sex, 'Unknown');
  assert.equal(a.dob, null);
  assert.equal(a.er.unidentified, true);
  assert.equal(anon().name, 'Unknown patient 2');
});

test('two waiting patients do not conflict; a bed already taken is refused', () => {
  const { db } = makeDb(START);
  triagePatient(db, NURSE, input());
  triagePatient(db, NURSE, input({ name: 'B' }));
  triagePatient(db, NURSE, input({ name: 'C', bed: 'ER1' }));
  assert.throws(() => triagePatient(db, NURSE, input({ name: 'D', bed: 'ER1' })), /Bed ER1 in er is occupied/);
  assert.equal(db.state.patients.length, 3);
});

test('erStatus is null without an er record', () => {
  const { db } = makeDb(START);
  const p = admitPatient(db, ADMIN, { name: 'A', sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'er', bed: 'ER1' });
  assert.equal(erStatus(p, START), null);
});

test('erStatus wait flags', () => {
  const { db } = makeDb(START);
  const p = triagePatient(db, NURSE, input());
  const flag = min => erStatus(p, plus(min)).waitFlag;
  assert.deepEqual([22, 23, 30, 31].map(flag), ['ok', 'amber', 'amber', 'red']);
  const s = erStatus(p, new Date(plus(23).getTime() + 59_000));
  assert.equal(s.waitedMin, 23);
  assert.equal(s.level, 3);
  assert.equal(s.info.name, 'Urgent');
  assert.equal(s.arrivedAt, START.toISOString());
  assert.equal(s.seen, false);
  assert.equal(erStatus(triagePatient(db, NURSE, input({ level: 1 })), START).waitFlag, 'red');
  p.er.seenAt = plus(10).toISOString();
  p.er.seenBy = { name: DOC.name, role: 'doctor' };
  const seen = erStatus(p, plus(90));
  assert.equal(seen.seen, true);
  assert.equal(seen.waitFlag, null);
  assert.equal(seen.waitedMin, 10);
  assert.equal(seen.losMin, 90);
  assert.equal(seen.seenAt, plus(10).toISOString());
  assert.deepEqual(seen.seenBy, { name: DOC.name, role: 'doctor' });
});

test('erStatus los flags', () => {
  const { db } = makeDb(START);
  const p = triagePatient(db, NURSE, input());
  assert.deepEqual([239, 240, 359, 360].map(m => erStatus(p, plus(m)).losFlag), ['ok', 'amber', 'amber', 'red']);
});

test('boarding', () => {
  const { db } = makeDb(START);
  const p = triagePatient(db, NURSE, input());
  assert.equal(erStatus(p, plus(5)).decision, null);
  assert.equal(erStatus(p, plus(5)).boarding, null);
  assert.equal(erStatus(p, plus(5)).boardingMin, null);
  p.er.decision = { kind: 'icu', at: plus(60).toISOString(), by: { name: DOC.name, role: 'doctor' } };
  const s = erStatus(p, plus(130));
  assert.equal(s.boarding, 'icu');
  assert.equal(s.boardingMin, 70);
  assert.equal(s.decision.kind, 'icu');
  p.er.decision.kind = 'home';
  assert.equal(erStatus(p, plus(130)).boarding, null);
});

test('a waiting patient is labelled Waiting, not "bed null"', () => {
  const { db } = makeDb(START);
  const p = triagePatient(db, NURSE, input());
  assert.equal(bedText(null), 'Waiting');
  assert.equal(bedText('ER3'), 'bed ER3');
  const summary = buildDischargeSummary(db, p.id);
  assert.match(summary, /ER \(Waiting\) from/);
  assert.doesNotMatch(summary, /null/);
});
