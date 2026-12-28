import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  anaestheticFor, saveAssessment, recordInduction, addEntry, strikeEntry, canStrike, chartOf, endAnaesthetic,
  addAnaestheticAddendum, anaestheticFlags,
} from '../src/domain/anaesthesia.js';
import { bookCase, cancelCase, linkCaseConsent, setFastingTimes, answerPreop, tickWho } from '../src/domain/theatre.js';
import { signConsent } from '../src/domain/consent.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { PREOP_CHECKLIST, WHO_CHECKLIST } from '../src/data/theatre.js';
import { makeDb, DOC, NURSE, SURGEON, ANAES, THEATRE_NURSE, ADMIN } from './helpers.js';
import * as data from '../src/data/anaesthesia.js';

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

// ---- chart, end, addenda and flags ----

const vitals = (s, input, actor = ANAES) => addEntry(s.db, actor, s.id, 'vitals', { at: at(8, 30), ...input });
const add = (s, kind, input, actor = ANAES) => addEntry(s.db, actor, s.id, kind, { at: at(8, 30), ...input });
const give = (s, input) => add(s, 'drug', { drug: 'Fentanyl', dose: 100, ...input });
const OTHER_ANAES = { id: 'ana-2', name: 'Dr. Other', role: 'anaesthetist' };
const by = { id: ANAES.id, name: ANAES.name, role: ANAES.role };
const ENDED = 'Anaesthetic has ended — add an addendum';
const ending = (s, extra = {}, actor = ANAES) => endAnaesthetic(s.db, actor, s.id, {
  at: at(9, 0), airway: 'Extubated awake', state: 'Awake', handedTo: THEATRE_NURSE.id, ...extra,
});
const theCase = s => s.db.state.cases.find(c => c.id === s.id);
const flags = (s, now = s.db.now()) => anaestheticFlags(s.db, theCase(s), now);
const NONE = { assessmentIncomplete: false, recordOpen: false, vitalsGap: false };
function signOut(s) {
  for (const phase of ['timeOut', 'signOut']) {
    for (const item of WHO_CHECKLIST[phase]) tickWho(s.db, THEATRE_NURSE, s.id, phase, item.id);
  }
  return s;
}

test('entries need an anaesthetist, WHO sign in, no end, a time in range and a known kind', () => {
  const early = setup();
  refused(early, () => vitals(early, { hr: 70 }), 'Complete WHO sign in first');
  const s = signedIn();
  refused(s, () => vitals(s, { hr: 70 }, NURSE), 'Not permitted: nurse cannot anaesthesiaRecord');
  refused(s, () => add(s, 'note', {}), 'Unknown entry kind');
  refused(s, () => vitals(s, { hr: 70, at: at(7, 59) }), 'Time cannot be before WHO sign in');
  refused(s, () => vitals(s, { hr: 70, at: at(9, 1) }), 'Times cannot be in the future');
  refused(s, () => vitals(s, { hr: 70, at: '' }), 'Enter the time');
  assert.equal(addEntry(s.db, ANAES, s.id, 'vitals', { hr: 70 }).at, at(9, 0));
  induce(s);
  ending(s);
  refused(s, () => vitals(s, { hr: 70 }), ENDED);
});

test('a vitals entry is stored with its author and checked against the ranges', () => {
  const s = signedIn();
  const entry = vitals(s, { hr: '70', sbp: 120, dbp: 70, spo2: 99, etco2: 4.8, temp: '36.6' });
  assert.match(entry.id, /^ae-/);
  assert.deepEqual({ ...entry, id: null }, {
    id: null, kind: 'vitals', at: at(8, 30), addedAt: at(9, 0), by,
    values: { hr: 70, sbp: 120, dbp: 70, spo2: 99, etco2: 4.8, temp: 36.6 }, struck: null,
  });
  entry.values.hr = 1;
  assert.equal(anaestheticFor(s.db, s.id).entries[0].values.hr, 70);
  assert.equal(s.db.state.audit.at(-1).summary, 'Anaesthetic chart: vitals');
  for (const input of [
    { hr: 19 }, { hr: 251 }, { hr: 70.5 }, { sbp: 39 }, { sbp: 301 }, { dbp: 19 }, { dbp: 201 }, { spo2: 49 }, { spo2: 101 },
    { etco2: 15.1 }, { etco2: 4.25 }, { temp: 29.9 }, { temp: 43.1 }, { temp: 36.65 },
  ]) {
    const before = JSON.stringify(s.db.state);
    assert.throws(() => vitals(s, input), / must be /, JSON.stringify(input));
    assert.equal(JSON.stringify(s.db.state), before);
  }
  refused(s, () => vitals(s, {}), 'Enter at least one value');
  refused(s, () => vitals(s, { sbp: 80, dbp: 80 }), 'Diastolic must be below systolic');
  vitals(s, { hr: 20, sbp: 300, dbp: 200, spo2: 50, etco2: 0, temp: 43 });
  vitals(s, { hr: 250, spo2: 100, etco2: 15, temp: 30 });
});

test('a drug entry takes its default unit and route and checks the dose', () => {
  const s = signedIn();
  assert.deepEqual(give(s).values, { drug: 'Fentanyl', dose: 100, unit: 'mcg', route: 'IV', allergy: null });
  assert.equal(s.db.state.audit.at(-1).summary, 'Anaesthetic chart: drug given');
  assert.deepEqual(give(s, { drug: 'Bupivacaine 0.5%', dose: '2.75' }).values,
    { drug: 'Bupivacaine 0.5%', dose: 2.75, unit: 'mL', route: 'Spinal', allergy: null });
  assert.equal(give(s, { unit: 'mg', route: 'IM' }).values.unit, 'mg');
  assert.equal(give(s, { dose: 10000 }).values.dose, 10000);
  assert.equal(give(s, { dose: 0.01 }).values.dose, 0.01);
  refused(s, () => give(s, { dose: 0 }), 'Dose must be above 0');
  // Stored rounded to its step: a dose that rounds to 0 is refused.
  refused(s, () => give(s, { dose: 1e-12 }), 'Dose must be above 0');
  assert.equal(give(s, { dose: 0.1 + 0.2 }).values.dose, 0.3);
  assert.equal(vitals(s, { temp: 36.1 + 0.2 }).values.temp, 36.3);
  for (const dose of [0.001, -1, 10000.01, '', null]) {
    assert.throws(() => give(s, { dose }), /^Error: Dose must be /, String(dose));
  }
  refused(s, () => give(s, { drug: 'Aspirin' }), 'Choose the drug');
  refused(s, () => give(s, { unit: 'kg' }), 'Unknown unit');
  refused(s, () => give(s, { route: 'Oral' }), 'Unknown route');
});

test('a drug matching an allergy needs the override and records the allergy', () => {
  const s = signedIn();
  s.db.state.patients.find(p => p.id === s.pid).allergies = ['Penicillins', 'Cefazolin'];
  assert.equal(give(s).values.allergy, null);
  const message = 'Allergy: Cefazolin — tick "Given despite allergy" to record it';
  refused(s, () => give(s, { drug: 'Cefazolin', dose: 2 }), message);
  refused(s, () => give(s, { drug: 'Cefazolin', dose: 2, allergyOverride: 'false' }), message);
  assert.equal(give(s, { drug: 'Cefazolin', dose: 2, allergyOverride: true }).values.allergy, 'Cefazolin');
  assert.doesNotMatch(s.db.state.audit.at(-1).summary, /Cefazolin/);
});

test('fluid, losses, ventilator and event entries are checked and audited', () => {
  const s = signedIn();
  const last = () => s.db.state.audit.at(-1).summary;
  assert.deepEqual(add(s, 'fluid', { fluid: 'Hartmann\'s', volume: '500' }).values, { fluid: 'Hartmann\'s', volume: 500 });
  assert.equal(last(), 'Anaesthetic chart: fluid given');
  add(s, 'fluid', { fluid: 'Platelets', volume: 1 });
  add(s, 'fluid', { fluid: 'Platelets', volume: 5000 });
  refused(s, () => add(s, 'fluid', { fluid: 'Water', volume: 500 }), 'Choose the fluid');
  for (const volume of [0, 5001, 10.5, null]) {
    assert.throws(() => add(s, 'fluid', { fluid: 'Gelatin', volume }), /Volume must be 1 to 5000/);
  }
  assert.deepEqual(add(s, 'losses', { bloodLoss: 200, urine: '' }).values, { bloodLoss: 200, urine: null });
  assert.equal(last(), 'Anaesthetic chart: losses');
  add(s, 'losses', { bloodLoss: 0, urine: 20000 });
  refused(s, () => add(s, 'losses', {}), 'Enter blood loss or urine');
  refused(s, () => add(s, 'losses', { bloodLoss: 0, urine: 0 }), 'Enter blood loss or urine');
  assert.throws(() => add(s, 'losses', { bloodLoss: 20001 }), /Blood loss must be 0 to 20000/);
  assert.throws(() => add(s, 'losses', { urine: -1 }), /Urine must be 0 to 20000/);

  assert.deepEqual(add(s, 'vent', { mode: 'Spontaneous' }).values,
    { mode: 'Spontaneous', fio2: null, vt: null, rate: null, peep: null });
  assert.equal(last(), 'Anaesthetic chart: ventilator settings');
  add(s, 'vent', { mode: 'Volume control', vt: 50, rate: 4, fio2: 21, peep: 0 });
  add(s, 'vent', { mode: 'Volume control', vt: 1500, rate: 40, fio2: 100, peep: 20 });
  refused(s, () => add(s, 'vent', {}), 'Choose the ventilator mode');
  for (const input of [{ vt: 500 }, { rate: 12 }]) {
    refused(s, () => add(s, 'vent', { mode: 'Volume control', ...input }), 'Volume control needs tidal volume and rate');
  }
  for (const input of [{ fio2: 20 }, { fio2: 101 }, { vt: 49 }, { vt: 1501 }, { rate: 3 }, { rate: 41 }, { peep: 21 }, { peep: 2.5 }]) {
    assert.throws(() => add(s, 'vent', { mode: 'Pressure support', ...input }), / must be /, JSON.stringify(input));
  }

  assert.deepEqual(add(s, 'event', { event: 'Tourniquet on' }).values, { event: 'Tourniquet on', note: '' });
  assert.equal(last(), 'Anaesthetic chart: event');
  assert.equal(add(s, 'event', { event: 'Other', note: ` ${'x'.repeat(200)} ` }).values.note.length, 200);
  refused(s, () => add(s, 'event', { event: 'Sneeze' }), 'Choose the event');
  refused(s, () => add(s, 'event', { event: 'Other', note: '  ' }), 'Describe the event');
  refused(s, () => add(s, 'event', { event: 'Desaturation', note: 'x'.repeat(201) }), 'Note must be at most 200 characters');
});

test('the chart sorts late entries by time and totals the fluids and losses', () => {
  const s = signedIn();
  const second = vitals(s, { hr: 80, spo2: 98, at: at(8, 40) });
  s.setNow(new Date(2026, 11, 20, 9, 1));
  const first = vitals(s, { sbp: 110, dbp: 60, etco2: 5, at: at(8, 20) });
  s.setNow(new Date(2026, 11, 20, 9, 2));
  const tie = vitals(s, { hr: 90, at: at(8, 40) });
  const struck = add(s, 'fluid', { fluid: 'Gelatin', volume: 999 });
  const gone = vitals(s, { hr: 200, at: at(8, 50) });
  add(s, 'fluid', { fluid: 'Hartmann\'s', volume: 500 });
  add(s, 'fluid', { fluid: 'Glucose 5%', volume: 100 });
  add(s, 'fluid', { fluid: 'Albumin 4.5%', volume: 250 });
  add(s, 'fluid', { fluid: 'Packed red cells', volume: 300 });
  add(s, 'losses', { bloodLoss: 200 });
  add(s, 'losses', { bloodLoss: 50, urine: 80 });
  strikeEntry(s.db, ANAES, s.id, struck.id);
  strikeEntry(s.db, ANAES, s.id, gone.id);
  const chart = chartOf(anaestheticFor(s.db, s.id));
  assert.deepEqual(chart.entries.filter(e => e.kind === 'vitals').map(e => e.id), [first.id, second.id, tie.id, gone.id]);
  assert.ok(chart.entries.find(e => e.id === struck.id).struck);
  assert.equal(chart.entries.length, 11);
  assert.deepEqual(chart.series, {
    hr: [{ at: at(8, 40), value: 80 }, { at: at(8, 40), value: 90 }],
    sbp: [{ at: at(8, 20), value: 110 }], dbp: [{ at: at(8, 20), value: 60 }],
    spo2: [{ at: at(8, 40), value: 98 }], etco2: [{ at: at(8, 20), value: 5 }],
  });
  assert.deepEqual(chart.totals, { crystalloid: 600, colloid: 250, blood: 300, bloodLoss: 250, urine: 80 });
  assert.deepEqual(chartOf(null), {
    entries: [], series: { hr: [], sbp: [], dbp: [], spo2: [], etco2: [] },
    totals: { crystalloid: 0, colloid: 0, blood: 0, bloodLoss: 0, urine: 0 },
  });
});

test('only the person who added an entry may strike it, once, within 2 hours of adding it', () => {
  const s = signedIn();
  // Timed an hour before it was added: the 2 hours run from 09:00.
  const entry = vitals(s, { hr: 70, at: at(8, 0) });
  const late = vitals(s, { hr: 71 });
  const strike = (id, actor = ANAES) => strikeEntry(s.db, actor, s.id, id);
  refused(s, () => strike(entry.id, OTHER_ANAES), 'Only the person who logged it can reverse it');
  refused(s, () => strike(entry.id, NURSE), 'Not permitted: nurse cannot anaesthesiaRecord');
  refused(s, () => strike('ae-0'), 'Unknown entry');
  assert.equal(canStrike(entry, OTHER_ANAES, s.db.now()), false);
  s.setNow(new Date(2026, 11, 20, 11, 0));
  assert.equal(canStrike(entry, ANAES, s.db.now()), true);
  strike(entry.id);
  const stored = anaestheticFor(s.db, s.id).entries[0];
  assert.deepEqual(stored.struck, { at: at(11, 0), by, reason: 'Entered in error' });
  assert.deepEqual(stored.values, entry.values);
  assert.equal(s.db.state.audit.at(-1).summary, 'Anaesthetic entry struck out');
  assert.equal(canStrike(stored, ANAES, s.db.now()), false);
  refused(s, () => strike(entry.id), 'Already reversed');
  s.setNow(new Date(2026, 11, 20, 11, 0, 1));
  assert.equal(canStrike(late, ANAES, s.db.now()), false);
  refused(s, () => strike(late.id), 'Too late to reverse (2 hours)');
});

test('the end needs induction, a time after the last entry and a theatre nurse, and is signed once', () => {
  const s = signedIn();
  refused(s, () => ending(s), 'Record induction first');
  induce(s);
  const message = 'End cannot be before the last entry';
  refused(s, () => ending(s, { at: at(8, 29) }), message);
  refused(s, () => ending(s, { at: at(9, 1) }), 'Times cannot be in the future');
  const later = vitals(s, { hr: 70, at: at(8, 50) });
  refused(s, () => ending(s, { at: at(8, 49) }), message);
  refused(s, () => ending(s, { handedTo: NURSE.id }), 'Choose the theatre nurse taking over');
  refused(s, () => ending(s, { handedTo: 'nobody' }), 'Choose the theatre nurse taking over');
  refused(s, () => ending(s, { airway: 'Gone' }), 'Choose the airway at the end');
  refused(s, () => ending(s, { state: 'Fine' }), 'Choose the patient state');
  refused(s, () => ending(s, { instructions: ['Tea'] }), 'Unknown recovery instruction');
  refused(s, () => ending(s, { instructionsNote: 'x'.repeat(1001) }), 'Instructions note must be at most 1000 characters');
  refused(s, () => ending(s, { handoverNote: 'x'.repeat(1001) }), 'Handover note must be at most 1000 characters');
  strikeEntry(s.db, ANAES, s.id, later.id);
  ending(s, { at: at(8, 30), instructions: ['Oxygen'], instructionsNote: ' Sit up ', handoverNote: 'Secretword' });
  assert.deepEqual(anaestheticFor(s.db, s.id).end, {
    at: at(8, 30), airway: 'Extubated awake', state: 'Awake', handedTo: THEATRE_NURSE.id, instructions: ['Oxygen'],
    instructionsNote: 'Sit up', handoverNote: 'Secretword', by,
  });
  assert.equal(s.db.state.audit.at(-1).summary, 'Anaesthetic ended');
  assert.doesNotMatch(JSON.stringify(s.db.state.audit), /Secretword|Sit up|Extubated/);
  refused(s, () => ending(s), 'Anaesthetic is already ended');
  refused(s, () => vitals(s, { hr: 70 }), ENDED);
});

test('an entry can still be struck out after the end', () => {
  const s = signedIn();
  induce(s);
  const entry = vitals(s, { hr: 70 });
  ending(s);
  strikeEntry(s.db, ANAES, s.id, entry.id);
  assert.ok(anaestheticFor(s.db, s.id).entries[0].struck);
});

test('addenda need a record and some text, and any anaesthetist may add them', () => {
  const s = signedIn();
  const addendum = (text, actor = ANAES) => addAnaestheticAddendum(s.db, actor, s.id, text);
  refused(s, () => addendum('Late note'), 'Nothing recorded yet');
  induce(s);
  addendum('Before the end');
  ending(s);
  refused(s, () => addendum('  '), 'Enter the addendum');
  refused(s, () => addendum('x'.repeat(1001)), 'Addendum must be at most 1000 characters');
  refused(s, () => addendum('Note', NURSE), 'Not permitted: nurse cannot anaesthesiaRecord');
  addendum(' Secretword ', OTHER_ANAES);
  assert.deepEqual(anaestheticFor(s.db, s.id).addenda[1], {
    at: at(9, 0), text: 'Secretword', by: { id: 'ana-2', name: 'Dr. Other', role: 'anaesthetist' },
  });
  assert.equal(s.db.state.audit.at(-1).summary, 'Anaesthetic addendum');
  assert.doesNotMatch(JSON.stringify(s.db.state.audit), /Secretword|Before the end/);
});

test('new writes are refused once the case is rebooked to local', () => {
  const s = signedIn();
  induce(s);
  const entry = vitals(s, { hr: 70 });
  theCase(s).anaesthesiaType = 'Local';
  const message = 'No anaesthetic record for local anaesthesia';
  refused(s, () => vitals(s, { hr: 70 }), message);
  refused(s, () => strikeEntry(s.db, ANAES, s.id, entry.id), message);
  refused(s, () => ending(s), message);
  refused(s, () => addAnaestheticAddendum(s.db, ANAES, s.id, 'Note'), message);
  assert.equal(anaestheticFor(s.db, s.id).entries.length, 1);
});

test('the assessment flag shows until it is complete or the anaesthetic has ended', () => {
  const s = signedIn();
  assert.deepEqual(flags(s), { ...NONE, assessmentIncomplete: true });
  save(s, {});
  assert.equal(flags(s).assessmentIncomplete, true);
  save(s, full(), { complete: true });
  assert.equal(flags(s).assessmentIncomplete, false);
  const ended = signedIn();
  induce(ended);
  ending(ended);
  assert.equal(flags(ended).assessmentIncomplete, false);
});

test('a signed-out case is flagged open until the end, with or without a record', () => {
  const s = signOut(signedIn());
  assert.equal(flags(s).recordOpen, true);
  induce(s);
  assert.equal(flags(s).recordOpen, true);
  ending(s);
  assert.deepEqual(flags(s), NONE);
});

test('no flags for local, cancelled or discharged cases', () => {
  const local = setup({ anaesthesiaType: 'Local', anaesthetistId: null });
  theCase(local).who.signOut.completeAt = at(8, 0);
  assert.deepEqual(flags(local), NONE);
  const cancelled = setup();
  cancelCase(cancelled.db, SURGEON, cancelled.id, 'Patient unfit');
  assert.deepEqual(flags(cancelled), NONE);
  const gone = signOut(signedIn());
  induce(gone);
  assert.deepEqual(flags(gone), { assessmentIncomplete: true, recordOpen: true, vitalsGap: true });
  dischargePatient(gone.db, DOC, gone.pid, 'Home');
  assert.deepEqual(flags(gone), NONE);
});

test('the vitals reminder shows more than 5 minutes after the latest vitals, or induction', () => {
  const s = signedIn();
  const gap = (h, m, sec = 0) => flags(s, new Date(2026, 11, 20, h, m, sec)).vitalsGap;
  assert.equal(gap(9, 0), false);
  induce(s);
  assert.equal(gap(8, 34), false);
  assert.equal(gap(8, 35), false);
  assert.equal(gap(8, 36), true);
  const entry = vitals(s, { hr: 70, at: at(8, 35) });
  assert.equal(gap(8, 36), false);
  assert.equal(gap(8, 41), true);
  add(s, 'event', { event: 'Position change', at: at(8, 40) });
  assert.equal(gap(8, 41), true);
  strikeEntry(s.db, ANAES, s.id, entry.id);
  assert.equal(gap(8, 36), true);
  ending(s);
  assert.equal(gap(9, 30), false);
});

test('the vitals reminder counts from induction when the latest vitals came before it', () => {
  const s = signedIn();
  const gap = (h, m) => flags(s, new Date(2026, 11, 20, h, m)).vitalsGap;
  vitals(s, { hr: 70, at: at(8, 10) });
  induce(s);
  assert.equal(gap(8, 34), false);
  assert.equal(gap(8, 36), true);
});

test('an entry draws its id inside the commit', () => {
  const s = signedIn();
  const { db } = s;
  const { commit, id } = db;
  let committing = false;
  const drawn = [];
  db.commit = (...args) => {
    committing = true;
    try { return commit.apply(db, args); } finally { committing = false; }
  };
  db.id = prefix => {
    if (prefix === 'ae') drawn.push(committing);
    return id.call(db, prefix);
  };
  vitals(s, { hr: 70 });
  assert.deepEqual(drawn, [true]);
});

test('the device rules follow the lists in the data file', () => {
  const s = signedIn();
  const list = data.IN_PLACE_DEVICES;
  list.push('Laryngeal mask');
  try {
    induce(s, { airway: { device: 'Laryngeal mask', size: 4, inPlace: true } });
  } finally { list.pop(); }
  assert.equal(anaestheticFor(s.db, s.id).induction.airway.inPlace, true);
  const other = signedIn();
  const tubes = data.TUBE_DEVICES;
  tubes.push('Tracheostomy');
  try {
    refused(other, () => induce(other, { airway: { device: 'Tracheostomy', size: 7 } }), 'Choose the laryngoscopy grade');
  } finally { tubes.pop(); }
});

test('inPlace must be true or false', () => {
  const s = signedIn();
  for (const inPlace of ['false', 'true', 1, 0, null]) {
    refused(s, () => induce(s, { airway: tube({ inPlace }) }), 'Say whether the airway was already in place');
  }
  induce(s, { airway: tube({ inPlace: false }) });
});
