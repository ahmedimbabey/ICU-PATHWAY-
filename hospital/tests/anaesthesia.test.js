import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anaestheticFor, saveAssessment, recordInduction } from '../src/domain/anaesthesia.js';
import { bookCase, cancelCase, linkCaseConsent, setFastingTimes, answerPreop, tickWho } from '../src/domain/theatre.js';
import { signConsent } from '../src/domain/consent.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { PREOP_CHECKLIST, WHO_CHECKLIST } from '../src/data/theatre.js';
import { makeDb, DOC, NURSE, SURGEON, ANAES, THEATRE_NURSE, ADMIN } from './helpers.js';

// Sign in is completed at 08:00:30, so 08:00 is the earliest time that can be recorded.
const START = new Date(2026, 11, 20, 8, 0, 30);
const at = (h, m, s = 0) => new Date(2026, 11, 20, h, m, s).toISOString();
const SIG = { w: 300, h: 120, paths: ['M10 10 L20 20'] };

function setup(extra = {}) {
  const { db, setNow } = makeDb(START);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  const pid = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Hernia', attending: DOC.name, unit: 'icu', bed: '1',
  }).id;
  const c = bookCase(db, SURGEON, pid, {
    operationId: 'hernia', side: 'Right', urgency: 'Elective', theatreId: 'or1', date: '2026-12-20', anaesthesiaType: 'General',
    indication: 'Painful hernia', surgeonId: 'sur-1', anaesthetistId: 'ana-1', ...extra,
  });
  return { db, setNow, pid, id: c.id, type: c.anaesthesiaType };
}

function signIn(s) {
  const form = extra => ({
    risks: [], benefits: [], alternatives: [], type: 'Patient', capacity: true, consenter: { name: 'Test Person', signature: SIG },
    witness: { name: 'Wit Ness', signature: SIG }, doctorSignature: SIG, ...extra,
  });
  linkCaseConsent(s.db, SURGEON, s.id, 'surgical',
    signConsent(s.db, SURGEON, s.pid, form({ kind: 'surgical', procedureId: 'hernia', side: 'Right', additional: [] })).id);
  linkCaseConsent(s.db, ANAES, s.id, 'anaesthesia',
    signConsent(s.db, ANAES, s.pid, form({ kind: 'anaesthesia', anaesthesiaType: s.type })).id);
  setFastingTimes(s.db, NURSE, s.id, { lastFood: at(0, 0), lastFluid: at(5, 0) });
  for (const item of PREOP_CHECKLIST) answerPreop(s.db, NURSE, s.id, item.id, 'Yes');
  for (const item of WHO_CHECKLIST.signIn) tickWho(s.db, THEATRE_NURSE, s.id, 'signIn', item.id);
  return s;
}
const signedIn = extra => {
  const s = signIn(setup(extra));
  s.setNow(new Date(2026, 11, 20, 9, 0));
  return s;
};

function refused(s, fn, message) {
  const before = JSON.stringify(s.db.state);
  assert.throws(fn, { message });
  assert.equal(JSON.stringify(s.db.state), before);
}

const full = (extra = {}) => ({
  asa: 2, mallampati: 1, mouthOpening: '3 fingers or more', neckMovement: 'Full', dentition: 'Normal', weight: 72.5,
  height: 170, conditions: ['Diabetes'], conditionsNote: 'Diet controlled', airwayPlan: ['Endotracheal tube'],
  risksDiscussed: ['Sore throat'], ...extra,
});
const save = (s, input, options, actor = ANAES) => saveAssessment(s.db, actor, s.id, input, options);
const tube = (extra = {}) => ({ device: 'Endotracheal tube', size: 7.5, grade: 1, attempts: 1, ...extra });
const spinal = (extra = {}) => ({ site: 'L3–4', gauge: 25, needleType: 'Pencil-point', side: 'Not applicable', ...extra });
const induce = (s, extra = {}, actor = ANAES) =>
  recordInduction(s.db, actor, s.id, { at: at(8, 30), airway: tube(), regional: null, ...extra });

test('only an anaesthetist may write the record', () => {
  const s = setup();
  for (const actor of [NURSE, ADMIN, SURGEON]) {
    const message = `Not permitted: ${actor.role} cannot anaesthesiaRecord`;
    refused(s, () => save(s, {}, {}, actor), message);
    refused(s, () => induce(s, {}, actor), message);
  }
  assert.equal(anaestheticFor(s.db, s.id), null);
});

test('no record for local anaesthesia, a cancelled case, an unknown case or a discharged patient', () => {
  const local = setup({ anaesthesiaType: 'Local', anaesthetistId: null });
  refused(local, () => save(local, {}), 'No anaesthetic record for local anaesthesia');
  refused(local, () => induce(local), 'No anaesthetic record for local anaesthesia');
  const s = setup();
  refused(s, () => saveAssessment(s.db, ANAES, 'cs-0', {}), 'Unknown case');
  cancelCase(s.db, SURGEON, s.id, 'Patient unfit');
  refused(s, () => save(s, {}), 'Case is cancelled');
  refused(s, () => induce(s), 'Case is cancelled');
  const gone = setup();
  dischargePatient(gone.db, DOC, gone.pid, 'Home');
  assert.throws(() => save(gone, {}), /discharged/i);
  assert.equal(gone.db.state.anaesthetics.length, 0);
});

test('an assessment can be saved in progress and the first write creates the record', () => {
  const s = setup();
  save(s, { asa: '3', weight: '', conditions: [] });
  const record = anaestheticFor(s.db, s.id);
  assert.match(record.id, /^an-/);
  assert.deepEqual({ ...record, id: null, assessment: null }, {
    id: null, caseId: s.id, patientId: s.pid, assessment: null, induction: null, entries: [], end: null, addenda: [],
  });
  assert.deepEqual(record.assessment, {
    asa: 3, emergency: false, mallampati: null, mouthOpening: null, neckMovement: null, dentition: null, weight: null,
    height: null, conditions: [], conditionsNote: '', airwayPlan: [], risksDiscussed: [], status: 'in progress',
    at: START.toISOString(), by: { id: ANAES.id, name: ANAES.name, role: ANAES.role },
  });
  assert.equal(s.db.state.audit.at(-1).summary, 'Anaesthetic assessment saved');
  save(s, { asa: 1 });
  assert.equal(s.db.state.anaesthetics.length, 1);
  record.assessment.asa = 6;
  assert.equal(anaestheticFor(s.db, s.id).assessment.asa, 1);
});

test('completing needs every required field', () => {
  const s = setup();
  const message = 'Complete needs ASA, Mallampati, mouth opening, neck movement, dentition, weight and airway plan';
  for (const key of ['asa', 'mallampati', 'mouthOpening', 'neckMovement', 'dentition', 'weight']) {
    refused(s, () => save(s, full({ [key]: null }), { complete: true }), message);
  }
  refused(s, () => save(s, full({ airwayPlan: [] }), { complete: true }), message);
  save(s, full({ height: null, conditions: [], conditionsNote: '', risksDiscussed: [] }), { complete: true });
  assert.equal(anaestheticFor(s.db, s.id).assessment.status, 'complete');
});

test('a complete assessment is audited without any values', () => {
  const s = setup();
  save(s, full(), { complete: true });
  const row = s.db.state.audit.at(-1);
  assert.equal(row.summary, 'Anaesthetic assessment completed');
  assert.equal(row.patientId, s.pid);
  assert.doesNotMatch(JSON.stringify(row).replace(row.at, '').replace(row.id, ''), /Diabetes|Diet|72\.5|170|Endotracheal|Sore/);
  // Before induction, saving again without completing puts it back to in progress.
  save(s, full());
  assert.equal(anaestheticFor(s.db, s.id).assessment.status, 'in progress');
});

test('the emergency flag defaults from the case urgency and can be changed', () => {
  const s = setup({ urgency: 'Emergency' });
  save(s, {});
  assert.equal(anaestheticFor(s.db, s.id).assessment.emergency, true);
  save(s, { emergency: false });
  assert.equal(anaestheticFor(s.db, s.id).assessment.emergency, false);
});

test('assessment values are checked against their lists and ranges', () => {
  const s = setup();
  const bad = [
    { asa: 7 }, { asa: true }, { mallampati: 5 }, { mouthOpening: 'Wide' }, { neckMovement: 'Stiff' }, { dentition: 'Gold' },
    { weight: 0 }, { weight: 400.5 }, { weight: 70.25 }, { height: 29 }, { height: 170.55 }, { conditions: ['Gout'] },
    { conditions: 'Diabetes' }, { conditionsNote: 'x'.repeat(501) }, { airwayPlan: ['Straw'] }, { emergency: 'yes' },
    { risksDiscussed: ['Headache'] },
  ];
  for (const input of bad) {
    const before = JSON.stringify(s.db.state);
    assert.throws(() => save(s, input), Error, JSON.stringify(input));
    assert.equal(JSON.stringify(s.db.state), before);
  }
  refused(s, () => save(s, { airwayPlan: ['Not applicable', 'Laryngeal mask'] }),
    'Not applicable cannot go with another airway plan');
  save(s, { weight: 400, height: 30, airwayPlan: ['Not applicable'] });
  save(s, { airwayPlan: ['Face mask', 'Rapid sequence induction'] });
});

test('induction needs WHO sign in, a time between it and now, and is recorded once', () => {
  const early = setup();
  refused(early, () => induce(early), 'Complete WHO sign in first');
  const s = signedIn();
  refused(s, () => induce(s, { at: '' }), 'Enter the time');
  refused(s, () => induce(s, { at: at(7, 59, 59) }), 'Time cannot be before WHO sign in');
  refused(s, () => induce(s, { at: at(9, 1) }), 'Times cannot be in the future');
  induce(s, { at: at(8, 0, 10) });
  const { induction } = anaestheticFor(s.db, s.id);
  assert.deepEqual(induction, {
    at: at(8, 0), airway: { device: 'Endotracheal tube', size: 7.5, grade: 1, attempts: 1, inPlace: false }, regional: null,
    by: { id: ANAES.id, name: ANAES.name, role: ANAES.role },
  });
  assert.equal(s.db.state.audit.at(-1).summary, 'Induction recorded');
  refused(s, () => induce(s), 'Induction is already recorded');
});

test('the airway is checked for its device', () => {
  const s = signedIn();
  for (const airway of [
    null, { device: 'Straw' }, tube({ grade: null }), tube({ attempts: null }), tube({ grade: 5 }), tube({ attempts: 6 }),
    tube({ attempts: 1.5 }), tube({ size: null }), tube({ size: 4.25 }), tube({ size: 10.5 }), { device: 'Laryngeal mask' },
    { device: 'Tracheostomy' },
  ]) {
    const before = JSON.stringify(s.db.state);
    assert.throws(() => induce(s, { airway }), Error, JSON.stringify(airway));
    assert.equal(JSON.stringify(s.db.state), before);
  }
  induce(s, { airway: tube({ grade: null, attempts: 3, inPlace: true }) });
  assert.deepEqual(anaestheticFor(s.db, s.id).induction.airway,
    { device: 'Endotracheal tube', size: 7.5, grade: null, attempts: null, inPlace: true });
});

test('a fibreoptic tube takes grade Not applicable, and no device needs no size', () => {
  const s = signedIn();
  induce(s, { airway: tube({ grade: 'Not applicable' }) });
  assert.equal(anaestheticFor(s.db, s.id).induction.airway.grade, 'Not applicable');
  const none = signedIn();
  induce(none, { airway: { device: 'None' }, regional: spinal() });
  const { induction } = anaestheticFor(none.db, none.id);
  assert.deepEqual(induction.airway, { device: 'None', size: null, grade: null, attempts: null, inPlace: false });
  assert.equal(induction.regional, null);
});

test('a regional type needs the regional technique', () => {
  const s = signedIn({ anaesthesiaType: 'Spinal' });
  const airway = { device: 'None' };
  refused(s, () => induce(s, { airway }), 'Record the regional technique');
  for (const regional of [
    spinal({ site: 'Femoral' }), spinal({ gauge: 15 }), spinal({ gauge: 25.5 }), spinal({ needleType: 'Blunt' }),
    spinal({ side: 'Up' }),
  ]) {
    assert.throws(() => induce(s, { airway, regional }), Error, JSON.stringify(regional));
  }
  refused(s, () => induce(s, { airway: null, regional: spinal() }), 'Choose an airway device');
  induce(s, { airway, regional: spinal() });
  assert.deepEqual(anaestheticFor(s.db, s.id).induction.regional, spinal());
});

test('an emergency induced before assessment can still be assessed and completed', () => {
  const s = signedIn();
  induce(s);
  save(s, { asa: 3 });
  save(s, full(), { complete: true });
  assert.equal(anaestheticFor(s.db, s.id).assessment.status, 'complete');
  refused(s, () => save(s, full()), 'Assessment is locked — add an addendum');
});

test('a complete assessment is locked by induction, and any assessment by the end', () => {
  const s = signedIn();
  save(s, full(), { complete: true });
  induce(s);
  refused(s, () => save(s, full()), 'Assessment is locked — add an addendum');
  refused(s, () => save(s, full(), { complete: true }), 'Assessment is locked — add an addendum');
  const ended = signedIn();
  induce(ended);
  ended.db.state.anaesthetics[0].end = {};
  refused(ended, () => save(ended, {}), 'Assessment is locked — add an addendum');
});
