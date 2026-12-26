import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE, ADMIN, PHARM } from './helpers.js';
import {
  triagePatient, erStatus, triageExisting, retriage, setSuspectedInfection, markSeen, setDecision,
  assignErBed, leaveWithoutBeingSeen, updateIdentity, sepsisScreen, timeInEr, erCounts,
} from '../src/domain/er.js';
import { createOrder } from '../src/domain/orders.js';
import { startEvent } from '../src/domain/bundles.js';
import { saveDraft } from '../src/domain/drafts.js';
import { notesFor } from '../src/domain/notes.js';
import { admitPatient, transferPatient, dischargePatient, getPatient, listUnit, currentStay, bedText } from '../src/domain/patients.js';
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
    arrivedAt: START.toISOString(), arrivalMode: 'Walk-in', complaint: 'Fever', complaintOther: null, unidentified: false, identifiedAt: null,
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

// A fresh db, clock and one triaged patient.
function arrival(over = {}) {
  const env = makeDb(START);
  return { ...env, p: triagePatient(env.db, NURSE, input(over)) };
}
const oldStyle = (db, over = {}) => admitPatient(db, ADMIN, {
  name: 'Old Style', sex: 'Female', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'er', bed: 'ER1', ...over,
});

// State must not change when an action is refused.
function refused(db, fn, message) {
  const before = structuredClone(db.state);
  assert.throws(fn, message);
  assert.deepEqual(db.state, before);
}

test('re-triage target applies from arrival', () => {
  const { db, setNow, p } = arrival({ level: 4 });
  setNow(plus(10));
  retriage(db, NURSE, p.id, 2);
  const s = min => erStatus(getPatient(db, p.id), plus(min));
  assert.equal(s(12).level, 2);
  assert.equal(s(12).waitFlag, 'amber');
  assert.equal(s(16).waitFlag, 'red');
});

test("retriage keeps history, audits 'Re-triaged: CTAS 4 → 2' and refuses the same level", () => {
  const { db, setNow, p } = arrival({ level: 4 });
  setNow(plus(10));
  const after = retriage(db, DOC, p.id, 2);
  assert.deepEqual(after.er.triages[1], { at: plus(10).toISOString(), by: { name: DOC.name, role: 'doctor' }, level: 2 });
  assert.equal(db.state.audit.at(-1).summary, 'Re-triaged: CTAS 4 → 2');
  refused(db, () => retriage(db, NURSE, p.id, 2), /already CTAS 2/);
  refused(db, () => retriage(db, NURSE, p.id, 0), /CTAS level/);
  refused(db, () => retriage(db, ADMIN, p.id, 3), /Not permitted/);
  transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'W1' });
  refused(db, () => retriage(db, NURSE, p.id, 3), /left the ER/);
});

test('setSuspectedInfection', () => {
  const { db, p } = arrival();
  assert.equal(setSuspectedInfection(db, NURSE, p.id, true).er.suspectedInfection, true);
  assert.equal(db.state.audit.at(-1).summary, 'Suspected infection: yes');
  assert.equal(setSuspectedInfection(db, DOC, p.id, false).er.suspectedInfection, false);
  assert.equal(db.state.audit.at(-1).summary, 'Suspected infection: no');
  refused(db, () => setSuspectedInfection(db, ADMIN, p.id, true), /Not permitted/);
  refused(db, () => setSuspectedInfection(db, NURSE, p.id, 'yes'), /true or false/);
  const old = oldStyle(db);
  refused(db, () => setSuspectedInfection(db, NURSE, old.id, true), /not been triaged/);
});

test('markSeen once; sets attending if empty; nurse refused', () => {
  const { db, setNow, p } = arrival();
  setNow(plus(20));
  refused(db, () => markSeen(db, NURSE, p.id), /Not permitted: nurse cannot seen/);
  const after = markSeen(db, DOC, p.id);
  assert.equal(after.er.seenAt, plus(20).toISOString());
  assert.deepEqual(after.er.seenBy, { name: DOC.name, role: 'doctor' });
  assert.equal(after.attending, DOC.name);
  assert.equal(db.state.audit.at(-1).summary, 'Seen by doctor');
  refused(db, () => markSeen(db, DOC, p.id), /already been seen/);
  const other = triagePatient(db, NURSE, input({ name: 'B' }));
  db.commit(ADMIN, 'test', other.id, 'set attending', st => { st.patients.find(x => x.id === other.id).attending = 'Dr Q'; });
  assert.equal(markSeen(db, DOC, other.id).attending, 'Dr Q');
});

test('setDecision changes until leftAt; boarding reflects latest', () => {
  const { db, setNow, p } = arrival();
  const status = min => erStatus(getPatient(db, p.id), plus(min));
  refused(db, () => setDecision(db, NURSE, p.id, 'ward'), /Not permitted/);
  refused(db, () => setDecision(db, DOC, p.id, 'morgue'), /Unknown decision/);
  setNow(plus(30));
  setDecision(db, DOC, p.id, 'ward');
  assert.equal(db.state.audit.at(-1).summary, 'ER decision: Admit to Ward');
  assert.equal(status(40).boarding, 'ward');
  refused(db, () => setDecision(db, DOC, p.id, 'ward'), /unchanged/);
  setNow(plus(50));
  const after = setDecision(db, DOC, p.id, 'icu');
  assert.deepEqual(after.er.decision, { kind: 'icu', at: plus(50).toISOString(), by: { name: DOC.name, role: 'doctor' } });
  assert.equal(db.state.audit.at(-1).summary, 'ER decision: Admit to ICU');
  assert.equal(status(70).boarding, 'icu');
  assert.equal(status(70).boardingMin, 20);
  setDecision(db, DOC, p.id, 'home');
  assert.equal(db.state.audit.at(-1).summary, 'ER decision: Discharge home');
  assert.equal(status(70).boarding, null);
  dischargePatient(db, DOC, p.id, 'Home.');
  refused(db, () => setDecision(db, DOC, p.id, 'ward'), /discharged/);
  const moved = triagePatient(db, NURSE, input({ name: 'B' }));
  transferPatient(db, DOC, moved.id, { unit: 'ward', bed: 'W1' });
  refused(db, () => setDecision(db, DOC, moved.id, 'icu'), /left the ER/);
});

test('assignErBed from waiting; refuses taken bed and non-waiting patient; nurse allowed', () => {
  const { db, setNow, p } = arrival();
  triagePatient(db, NURSE, input({ name: 'B', bed: 'ER1' }));
  refused(db, () => assignErBed(db, NURSE, p.id, 'ER1'), /occupied/);
  refused(db, () => assignErBed(db, NURSE, p.id, 'ER99'), { message: 'Unknown ER bed' });
  refused(db, () => assignErBed(db, NURSE, p.id, null), { message: 'Unknown ER bed' });
  refused(db, () => assignErBed(db, PHARM, p.id, 'ER3'), /Not permitted/);
  setNow(plus(15));
  const after = assignErBed(db, NURSE, p.id, 'ER3');
  assert.deepEqual(after.stays, [
    { unit: 'er', bed: null, from: START.toISOString(), to: plus(15).toISOString() },
    { unit: 'er', bed: 'ER3', from: plus(15).toISOString(), to: null },
  ]);
  assert.equal(after.er.leftAt, null);
  assert.equal(db.state.audit.at(-1).summary, 'Bed assigned: ER3');
  refused(db, () => assignErBed(db, NURSE, p.id, 'ER4'), /not waiting/);
});

test('triagePatient refuses a bed outside the ER', () => {
  const { db } = makeDb(START);
  refused(db, () => triagePatient(db, NURSE, input({ bed: 'W1' })), { message: 'Unknown ER bed' });
});

test('leaveWithoutBeingSeen ends the visit like discharge, without a summary', () => {
  const { db, setNow, p } = arrival();
  startEvent(db, NURSE, p.id, 'sepsis');
  const order = createOrder(db, DOC, p.id, { type: 'lab', details: { panel: 'CBC' } });
  saveDraft(db, DOC, p.id, { kind: 'doctor', type: 'progress', text: 'draft' });
  assert.ok(db.state.bundleInstances.some(i => i.patientId === p.id && i.endedAt === null));
  setNow(plus(45));
  refused(db, () => leaveWithoutBeingSeen(db, ADMIN, p.id), /Not permitted/);
  const after = leaveWithoutBeingSeen(db, NURSE, p.id);
  const at = plus(45).toISOString();
  assert.equal(after.dischargedAt, at);
  assert.equal(after.er.leftAt, at);
  assert.equal(after.er.outcome, 'lwbs');
  assert.equal(currentStay(after), null);
  assert.equal(after.stays.at(-1).to, at);
  assert.deepEqual(listUnit(db, 'discharged').map(x => x.id), [p.id]);
  assert.equal(db.state.orders.find(o => o.id === order.id).status, 'cancelled');
  assert.ok(db.state.events.every(e => e.endedAt === at));
  assert.ok(db.state.bundleInstances.every(i => i.endedAt === at));
  assert.deepEqual(db.state.drafts, []);
  assert.deepEqual(notesFor(db, p.id, 'doctor'), []);
  assert.equal(db.state.audit.at(-1).summary, 'Left without being seen');
  assert.equal(erStatus(after, plus(50)), null);
  refused(db, () => leaveWithoutBeingSeen(db, NURSE, p.id), /discharged/);
});

test('leaveWithoutBeingSeen is refused after seen, and without a triage record', () => {
  const { db, p } = arrival();
  markSeen(db, DOC, p.id);
  refused(db, () => leaveWithoutBeingSeen(db, NURSE, p.id), /already been seen/);
  const old = oldStyle(db);
  refused(db, () => leaveWithoutBeingSeen(db, NURSE, old.id), /not been triaged/);
});

test('updateIdentity clears unidentified; audit has no name; numbers never repeat', () => {
  const unknown = { unidentified: true, name: '', sex: 'Unknown', dob: null };
  const { db, setNow, p } = arrival(unknown);
  const real = { name: ' Real Name ', sex: 'Male', dob: '1980-05-06' };
  refused(db, () => updateIdentity(db, NURSE, p.id, real), /Not permitted/);
  refused(db, () => updateIdentity(db, DOC, p.id, { ...real, name: ' ' }), /name is required/);
  refused(db, () => updateIdentity(db, DOC, p.id, { ...real, sex: 'Unknown' }), /sex is required/);
  refused(db, () => updateIdentity(db, DOC, p.id, { ...real, dob: null }), /date of birth/);
  refused(db, () => updateIdentity(db, DOC, p.id, { ...real, dob: '2026-12-21' }), /future/);
  setNow(plus(5));
  const after = updateIdentity(db, ADMIN, p.id, real);
  assert.equal(after.name, 'Real Name');
  assert.equal(after.sex, 'Male');
  assert.equal(after.dob, '1980-05-06');
  assert.equal(after.er.unidentified, false);
  assert.equal(after.er.identifiedAt, plus(5).toISOString());
  assert.equal(db.state.audit.at(-1).summary, 'Identity updated');
  assert.doesNotMatch(JSON.stringify(db.state.audit), /Real Name/);
  refused(db, () => updateIdentity(db, DOC, p.id, real), /not unidentified/);
  assert.equal(triagePatient(db, NURSE, input({ ...unknown, arrivedAt: plus(5).toISOString() })).name, 'Unknown patient 2');
});

test('triageExisting for old-style ER patient', () => {
  const { db, setNow } = makeDb(START);
  const old = oldStyle(db);
  const fields = { arrivalMode: 'Ambulance', complaint: 'Chest pain', level: 2 };
  setNow(plus(30));
  refused(db, () => triageExisting(db, ADMIN, old.id, fields), /Not permitted/);
  refused(db, () => triageExisting(db, NURSE, old.id, { ...fields, complaint: 'Other' }), /Describe the complaint/);
  refused(db, () => triageExisting(db, NURSE, old.id, { ...fields, arrivedAt: plus(31).toISOString() }), /future/);
  const after = triageExisting(db, NURSE, old.id, { ...fields, suspectedInfection: true });
  assert.deepEqual(after.er, {
    arrivedAt: START.toISOString(), arrivalMode: 'Ambulance', complaint: 'Chest pain', complaintOther: null,
    unidentified: false, identifiedAt: null,
    triages: [{ at: plus(30).toISOString(), by: { name: NURSE.name, role: 'nurse' }, level: 2 }],
    suspectedInfection: true, seenAt: null, seenBy: null, decision: null, leftAt: null, outcome: null,
  });
  assert.equal(after.diagnosis, 'x');
  assert.equal(db.state.audit.at(-1).summary, 'Triaged: CTAS 2, Chest pain');
  refused(db, () => triageExisting(db, NURSE, old.id, fields), /already triaged/);
  const ward = oldStyle(db, { unit: 'ward', bed: 'W1' });
  refused(db, () => triageExisting(db, NURSE, ward.id, fields), /not in the ER/);
});

test('triageExisting defaults arrival to the start of the ER stay, however long ago', () => {
  const { db, setNow } = makeDb(START);
  const old = oldStyle(db, { unit: 'ward', bed: 'W1' });
  setNow(plus(60));
  transferPatient(db, DOC, old.id, { unit: 'er', bed: 'ER1' });
  setNow(plus(90));
  transferPatient(db, DOC, old.id, { unit: 'er', bed: 'ER2' });
  setNow(plus(20 * 60));
  const after = triageExisting(db, NURSE, old.id, { arrivalMode: 'Walk-in', complaint: 'Fever', level: 3 });
  assert.equal(after.er.arrivedAt, plus(60).toISOString());
});

test('sepsisScreen results', () => {
  const screen = (vitals, over = {}) => {
    const { db, p } = arrival({ suspectedInfection: true, vitals, ...over });
    return sepsisScreen(db, p, START);
  };
  const normal = { hr: 80, sbp: 120, rr: 16, spo2: 98, temp: 37, gcs: 15 };
  assert.deepEqual(screen({ rr: 24, sbp: 95 }), { result: 'positive', qsofa: 2, news2: null });
  assert.deepEqual(screen({ ...normal, rr: 22, spo2: 92, hr: 95 }), { result: 'positive', qsofa: 1, news2: 5 });
  assert.deepEqual(screen({ ...normal, rr: 21, sbp: 101, gcs: 15 }), { result: 'negative', qsofa: 0, news2: 3 });
  assert.deepEqual(screen({ rr: 16, sbp: 100, gcs: 14 }), { result: 'positive', qsofa: 2, news2: null });
  assert.deepEqual(screen({ rr: 24, sbp: 95 }, { suspectedInfection: false }), { result: 'negative', qsofa: 2, news2: null });
  assert.deepEqual(screen({ hr: 130 }), { result: 'incomplete', qsofa: null, news2: null });
  assert.deepEqual(screen({ rr: 24 }), { result: 'incomplete', qsofa: 1, news2: null });
  assert.equal(screen({ rr: 16, sbp: 120, gcs: 15 }).result, 'negative');
});

test('sepsisScreen takes each value from its latest reading; NEWS2 >= 5 wins over missing values', () => {
  const { db, setNow, p } = arrival({ suspectedInfection: true, vitals: { rr: 24 } });
  setNow(plus(10));
  recordVitals(db, NURSE, p.id, { sbp: 95 });
  assert.equal(sepsisScreen(db, p, plus(10)).result, 'positive');
  setNow(plus(20));
  recordVitals(db, NURSE, p.id, { rr: 16 });
  assert.deepEqual(sepsisScreen(db, p, plus(20)), { result: 'incomplete', qsofa: 1, news2: null });

  const high = arrival({ suspectedInfection: true, vitals: { rr: 25, hr: 135, sbp: 120, spo2: 98, temp: 37, gcs: 15 } });
  assert.equal(sepsisScreen(high.db, high.p, START).result, 'positive');
});

test('sepsisScreen is not valid for age under a known 16; an unknown age is screened and marked', () => {
  const { db } = makeDb(START);
  const make = over => triagePatient(db, NURSE, input({ suspectedInfection: true, vitals: { rr: 24, sbp: 95 }, ...over }));
  const result = over => sepsisScreen(db, make(over), START).result;
  assert.equal(result({ dob: '2010-12-21' }), 'not valid for age'); // 15
  assert.equal(result({ dob: '2010-12-20' }), 'positive'); // 16 today
  assert.deepEqual(sepsisScreen(db, make({ unidentified: true, dob: null }), START), { result: 'positive', qsofa: 2, news2: null, ageUnknown: true });
  assert.equal(sepsisScreen(db, make({}), START).ageUnknown, undefined);
});

test('sepsisScreen is shown only while the patient is in the ER', () => {
  const { db, p } = arrival({ suspectedInfection: true });
  assert.ok(sepsisScreen(db, p, START));
  assert.equal(sepsisScreen(db, transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'W1' }), START), null);
  // Back in the ER it is a new, untriaged visit: the old infection tick does not carry over.
  assert.equal(sepsisScreen(db, transferPatient(db, DOC, p.id, { unit: 'er', bed: 'ER1' }), START).result, 'negative');
  assert.equal(sepsisScreen(db, leaveWithoutBeingSeen(db, NURSE, triagePatient(db, NURSE, input()).id), START), null);
  assert.equal(sepsisScreen(db, oldStyle(db, { bed: 'ER2' }), START).result, 'negative');
});

test('discharge is refused while the patient is boarding in the ER', () => {
  for (const kind of ['ward', 'icu']) {
    const { db, p } = arrival();
    setDecision(db, DOC, p.id, kind);
    refused(db, () => dischargePatient(db, DOC, p.id, 'Home.'), { message: 'Change the ER decision to discharge home first' });
    setDecision(db, DOC, p.id, 'home');
    assert.ok(dischargePatient(db, DOC, p.id, 'Home.').dischargedAt);
  }
  const undecided = arrival();
  assert.ok(dischargePatient(undecided.db, DOC, undecided.p.id, 'Home.').dischargedAt);
  // Once on the ward, the old ER decision no longer matters.
  const { db, p } = arrival();
  setDecision(db, DOC, p.id, 'ward');
  transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'W1' });
  assert.ok(dischargePatient(db, DOC, p.id, 'Home.').dischargedAt);
});

test('coming back to the ER archives the old visit and can be triaged again', () => {
  const { db, setNow, p } = arrival({ suspectedInfection: true });
  setNow(plus(30));
  const onWard = transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'W1' });
  setNow(plus(90));
  const back = transferPatient(db, DOC, p.id, { unit: 'er', bed: 'ER1' });
  assert.equal(back.er, null);
  assert.deepEqual(back.erVisits, [onWard.er]);
  assert.equal(erStatus(back, plus(90)), null);
  const again = triageExisting(db, NURSE, p.id, { arrivalMode: 'Referral', complaint: 'Syncope', level: 2 });
  assert.equal(again.er.arrivedAt, plus(90).toISOString());
  assert.equal(again.er.suspectedInfection, false);
  assert.equal(erStatus(again, plus(95)).level, 2);
  // A second round keeps both visits, and a bed change inside the ER archives nothing.
  assert.equal(transferPatient(db, DOC, p.id, { unit: 'er', bed: 'ER2' }).erVisits.length, 1);
  transferPatient(db, DOC, p.id, { unit: 'icu', bed: 'ICU1' });
  assert.equal(transferPatient(db, DOC, p.id, { unit: 'er', bed: 'ER1' }).erVisits.length, 2);
});

test('an unidentified patient stays unidentified across a return visit', () => {
  const unknown = { unidentified: true, name: '', sex: 'Unknown', dob: null };
  const { db, p } = arrival(unknown);
  transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'W1' });
  transferPatient(db, DOC, p.id, { unit: 'er', bed: 'ER1' });
  assert.equal(triagePatient(db, NURSE, input(unknown)).name, 'Unknown patient 2');
  const real = { name: 'Real Name', sex: 'Male', dob: '1980-05-06' };
  const again = triageExisting(db, NURSE, p.id, { arrivalMode: 'Walk-in', complaint: 'Fever', level: 3 });
  assert.equal(again.er.unidentified, true);
  const named = updateIdentity(db, DOC, p.id, real);
  assert.equal(named.er.unidentified, false);
  assert.equal(triagePatient(db, NURSE, input(unknown)).name, 'Unknown patient 3');
});

test('identity can be updated after a return to the ER, before triaging again', () => {
  const { db, p } = arrival({ unidentified: true, name: '', sex: 'Unknown', dob: null });
  transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'W1' });
  transferPatient(db, DOC, p.id, { unit: 'er', bed: 'ER1' });
  const named = updateIdentity(db, DOC, p.id, { name: 'Real Name', sex: 'Male', dob: '1980-05-06' });
  assert.equal(named.name, 'Real Name');
  assert.equal(named.erVisits[0].unidentified, false);
  refused(db, () => updateIdentity(db, DOC, p.id, { name: 'B', sex: 'Male', dob: '1980-05-06' }), /not unidentified/);
});

test('setSuspectedInfection refuses a no-op', () => {
  const { db, p } = arrival();
  refused(db, () => setSuspectedInfection(db, NURSE, p.id, false), /unchanged/);
  setSuspectedInfection(db, NURSE, p.id, true);
  refused(db, () => setSuspectedInfection(db, NURSE, p.id, true), /unchanged/);
});

test('leaveWithoutBeingSeen is refused once a decision exists', () => {
  const { db, p } = arrival();
  setDecision(db, DOC, p.id, 'home');
  refused(db, () => leaveWithoutBeingSeen(db, NURSE, p.id), { message: 'Patient has already been seen' });
});

test('ER actions are refused on a discharged patient', () => {
  const { db, p } = arrival();
  const old = oldStyle(db);
  dischargePatient(db, DOC, p.id, 'Home.');
  dischargePatient(db, DOC, old.id, 'Home.');
  const gone = { message: 'Patient is discharged' };
  refused(db, () => retriage(db, NURSE, p.id, 2), gone);
  refused(db, () => markSeen(db, DOC, p.id), gone);
  refused(db, () => assignErBed(db, NURSE, p.id, 'ER3'), gone);
  refused(db, () => triageExisting(db, NURSE, old.id, { arrivalMode: 'Walk-in', complaint: 'Fever', level: 3 }), gone);
});

test('untriaged ER patient: time counts from the start of the ER stay, and towards the longest stay', () => {
  const { db, setNow } = makeDb(START);
  const untriaged = admitPatient(db, ADMIN, {
    name: 'Untriaged', sex: 'Male', dob: '1970-01-01', diagnosis: 'Test', attending: DOC.name, unit: 'er', bed: 'ER1',
  });
  for (const [min, losFlag] of [[0, 'ok'], [LOS_AMBER_MIN - 1, 'ok'], [LOS_AMBER_MIN, 'amber'], [LOS_RED_MIN, 'red']]) {
    assert.deepEqual(timeInEr(untriaged, plus(min)), { losMin: min, losFlag }, `${min}`);
  }
  setNow(plus(300));
  const waiting = triagePatient(db, NURSE, input({ arrivedAt: plus(270).toISOString() }));
  assert.deepEqual(erCounts(listUnit(db, 'er'), plus(300)), { waiting: 1, notSeen: 1, boarding: 0, longestMin: 300 });
  setDecision(db, DOC, waiting.id, 'ward');
  assert.equal(erCounts(listUnit(db, 'er'), plus(300)).boarding, 1);
  assert.deepEqual(erCounts([], plus(300)), { waiting: 0, notSeen: 0, boarding: 0, longestMin: null });
});

test('a decision before Seen marks the patient seen in the same commit', () => {
  const { db, setNow, p } = arrival();
  setNow(plus(10));
  const after = setDecision(db, DOC, p.id, 'icu');
  const status = erStatus(after, plus(40));
  assert.deepEqual([status.seen, status.seenAt, status.waitFlag, status.waitedMin, status.boarding], [true, plus(10).toISOString(), null, 10, 'icu']);
  assert.deepEqual(after.er.seenBy, { name: DOC.name, role: 'doctor' });
  assert.equal(after.attending, DOC.name);
  assert.deepEqual(db.state.audit.slice(-2).map(a => [a.action, a.summary, a.patientId]),
    [['seen', 'Seen by doctor', p.id], ['er-decision', 'ER decision: Admit to ICU', p.id]]);
  assert.equal(new Set(db.state.audit.map(a => a.id)).size, db.state.audit.length);
  // Changing the decision later neither repeats the entry nor moves the time seen.
  setNow(plus(20));
  assert.equal(setDecision(db, DOC, p.id, 'ward').er.seenAt, plus(10).toISOString());
  assert.equal(db.state.audit.filter(a => a.action === 'seen').length, 1);
});

test('oxygen alone records no vitals set', () => {
  const { db } = makeDb(START);
  for (const o2 of [true, false]) {
    const p = triagePatient(db, NURSE, input({ vitals: { o2 } }));
    assert.deepEqual(vitalsFor(db, p.id), []);
  }
});

test('triageExisting refuses an arrival before the patient came back to the ER', () => {
  const { db, setNow, p } = arrival();
  setNow(plus(30));
  transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'W1' });
  setNow(new Date(plus(90).getTime() + 30_000));
  transferPatient(db, DOC, p.id, { unit: 'er', bed: 'ER1' });
  const fields = { arrivalMode: 'Walk-in', complaint: 'Fever', level: 3 };
  refused(db, () => triageExisting(db, NURSE, p.id, { ...fields, arrivedAt: plus(89).toISOString() }),
    { message: 'Arrival cannot be before the patient came to the ER' });
  // The form's times are to the minute, so the minute the stay began is accepted.
  assert.equal(triageExisting(db, NURSE, p.id, { ...fields, arrivedAt: plus(90).toISOString() }).er.arrivedAt, plus(90).toISOString());
});
