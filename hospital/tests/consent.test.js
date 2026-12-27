import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSignature, squiggle, signConsent, withdrawConsent, consentValid, consentState, consentsFor, useConsent,
} from '../src/domain/consent.js';
import {
  PROCEDURES, procedureInfo, CONSENT_TYPES, EMERGENCY_REASONS, WITHDRAW_REASONS, URGENCY, ABANDON_REASONS,
  COMPLICATIONS, SIDES, TIMEOUT_CHECKLIST, CONSENT_VALID_DAYS,
} from '../src/data/procedures.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { DEVICES } from '../src/data/bundles.js';
import { makeDb, DOC, NURSE, SURGEON, ANAES, THEATRE_NURSE } from './helpers.js';

const START = new Date(2026, 11, 20, 8, 0);
const DAY = 86_400_000;
const later = ms => new Date(START.getTime() + ms);
const SIG = { w: 300, h: 120, paths: ['M10 10 L20 20'] };
const INVALID = { message: 'Invalid signature' };

function setup() {
  const { db, setNow } = makeDb(START);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  const patient = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Sepsis', attending: DOC.name, unit: 'icu', bed: '1',
  });
  return { db, setNow, patient, pid: patient.id };
}

const written = (extra = {}) => ({
  procedureId: 'cvc', side: 'Right', risks: ['Bleeding'], benefits: ['Access'], alternatives: ['Peripheral line'],
  type: 'Patient', capacity: true, decisionMaker: null, interpreter: null, unableToSign: false,
  consenter: { name: 'Test Person', signature: SIG }, witness: { name: 'Wit Ness', staffId: null, signature: SIG },
  doctorSignature: SIG, ...extra,
});
const verbal = (extra = {}) => written({ procedureId: 'urinary_catheter', side: null, consenter: null, witness: null, ...extra });

function refused(input, message) {
  const { db, pid } = setup();
  const before = JSON.stringify(db.state);
  assert.throws(() => signConsent(db, DOC, pid, input), message ? { message } : Error);
  assert.equal(JSON.stringify(db.state), before);
}

test('catalogue and lists', () => {
  const rows = Object.values(PROCEDURES).map(p => [p.name, p.consent, p.createsEvent ?? null, !!p.sides]);
  assert.deepEqual(rows, [
    ['Central venous catheter', 'written', 'central_line', true],
    ['Arterial line', 'written', 'arterial_line', true],
    ['Urinary catheter', 'verbal', 'urinary_catheter', false],
    ['Nasogastric / orogastric tube', 'verbal', 'feeding_tube', false],
    ['Endotracheal intubation', 'written', 'intubated', false],
    ['Lumbar puncture', 'written', null, false],
    ['Chest drain', 'written', null, true],
    ['Paracentesis', 'written', null, false],
    ['Thoracentesis', 'written', null, true],
    ['Bone marrow biopsy', 'written', null, true],
    ['Blood transfusion', 'written', null, false],
    ['Peripheral IV cannula', 'none', null, false],
  ]);
  for (const [id, p] of Object.entries(PROCEDURES)) {
    assert.equal(p.id, id);
    assert.equal(procedureInfo(id), p);
    if (p.createsEvent) assert.ok(DEVICES[p.createsEvent], id);
    for (const key of ['risks', 'benefits', 'alternatives']) assert.ok(p[key].length && p[key].every(s => typeof s === 'string' && s), `${id} ${key}`);
  }
  for (const bad of ['nope', 'toString']) assert.throws(() => procedureInfo(bad), { message: 'Unknown procedure' });
  assert.deepEqual(CONSENT_TYPES, ['Patient', 'Parent / guardian', 'Substitute decision-maker', 'Emergency — consent not possible']);
  assert.deepEqual(EMERGENCY_REASONS, ['Life-threatening emergency', 'Patient lacks capacity and no decision-maker available', 'Other']);
  assert.deepEqual(WITHDRAW_REASONS, ['Patient withdrew', 'Procedure no longer indicated', 'Entered in error']);
  assert.deepEqual(URGENCY, ['Elective', 'Urgent', 'Emergency']);
  assert.deepEqual(ABANDON_REASONS, ['Patient declined', 'Unable to complete', 'No longer indicated', 'Patient deteriorated', 'Entered in error']);
  assert.deepEqual(COMPLICATIONS, ['None', 'Bleeding', 'Pneumothorax', 'Arterial puncture', 'Infection', 'Failed attempt', 'Malposition', 'Vasovagal', 'Other']);
  assert.deepEqual(SIDES, ['Left', 'Right', 'Bilateral']);
  assert.deepEqual(TIMEOUT_CHECKLIST.map(i => i.label), ['Correct patient (2 identifiers)', 'Procedure and side confirmed', 'Consent confirmed',
    'Allergies checked', 'Anticoagulation / bleeding risk reviewed', 'Equipment and imaging ready', 'Team introduced']);
  assert.equal(new Set(TIMEOUT_CHECKLIST.map(i => i.id)).size, 7);
  assert.equal(CONSENT_VALID_DAYS, 30);
});

test('cleanSignature accepts a stroke and returns a copy', () => {
  const out = cleanSignature({ ...SIG, extra: 'dropped' });
  assert.deepEqual(out, SIG);
  assert.notEqual(out.paths, SIG.paths);
  for (const path of ['M10 10L20.5 -3', 'M1 1 L2 2 3 3 M5 5 L6 6']) assert.deepEqual(cleanSignature({ ...SIG, paths: [path] }).paths, [path]);
  assert.deepEqual(cleanSignature({ ...SIG, paths: ['M1 1', 'M2 2 L3 3'] }).paths.length, 2);
});

test('cleanSignature refuses anything else', () => {
  const paths = list => ({ ...SIG, paths: list });
  const bad = [
    null, undefined, 'M1 1 L2 2', {}, paths([]), paths(''), paths([5]),
    paths(['<script>alert(1)</script>']), paths(['M1 1 L2 2<script>']),
    paths(['M10 10 A5 5 0 0 1 20 20']), paths(['M10 10 C1 1 2 2 3 3']), paths(['L1 1 L2 2']),
    paths(['M10 10']), paths(['M10 10 L20.25 20']), paths(['M10 10 L20']), paths(['M L']), paths(['M10 10 L--2 3']),
    paths([`M1 1${' L100 100'.repeat(1000)}`]),
    { ...SIG, w: 0 }, { ...SIG, h: '120' }, { ...SIG, w: Infinity },
  ];
  for (const sig of bad) assert.throws(() => cleanSignature(sig), INVALID, JSON.stringify(sig)?.slice(0, 80));
});

test('cleanSignature size limit is 8192 characters of JSON', () => {
  const base = `M1 1${' L100 100'.repeat(900)}`;
  const size = paths => JSON.stringify({ w: 300, h: 120, paths }).length;
  const pad = n => [base, ...Array(n).fill('M1 1')];
  let n = 0;
  while (size(pad(n + 1)) <= 8192) n++;
  assert.doesNotThrow(() => cleanSignature({ w: 300, h: 120, paths: pad(n) }));
  assert.throws(() => cleanSignature({ w: 300, h: 120, paths: pad(n + 1) }), INVALID);
});

test('squiggle is a valid signature, the same for the same seed', () => {
  for (const seed of [0, 1, 7, 'c-1', 'doctor:doc-2']) {
    const sig = squiggle(seed);
    assert.deepEqual(cleanSignature(sig), sig);
    assert.deepEqual([sig.w, sig.h], [300, 120]);
    assert.deepEqual(squiggle(seed), sig);
  }
  assert.notDeepEqual(squiggle(1), squiggle(2));
});

test('signConsent written stores the record and audits fixed words only', () => {
  const { db, pid } = setup();
  const c = signConsent(db, DOC, pid, written({ witness: { name: ' Nurse Brindle Fenn ', staffId: 'nur-1', signature: SIG }, risks: [' Bleeding ', ''] }));
  assert.deepEqual(c, {
    id: c.id, patientId: pid, kind: 'procedure', procedureId: 'cvc', side: 'Right', type: 'Patient', capacity: true,
    risks: ['Bleeding'], benefits: ['Access'], alternatives: ['Peripheral line'], decisionMaker: null, interpreter: null,
    unableToSign: false, consenter: { name: 'Test Person', signature: SIG },
    witness: { name: 'Nurse Brindle Fenn', staffId: 'nur-1', signature: SIG },
    doctor: { id: DOC.id, name: DOC.name, signature: SIG }, secondDoctor: null, emergencyReason: null, emergencyOther: null,
    signedAt: START.toISOString(), withdrawn: null, usedBy: null, usedAt: null,
  });
  assert.equal(db.state.audit.at(-1).summary, 'Consent signed: Central venous catheter (Patient)');
  assert.equal(db.state.audit.at(-1).patientId, pid);
  assert.deepEqual(consentsFor(db, pid), [c]);
  assert.deepEqual(consentsFor(db, 'p-none'), []);
  c.risks.push('x');
  assert.deepEqual(db.state.consents[0].risks, ['Bleeding']);
});

test('written consent requires consenter, witness and doctor signatures', () => {
  refused(written({ consenter: null }), 'Consenter name and signature are required');
  refused(written({ consenter: { name: ' ', signature: SIG } }), 'Consenter name and signature are required');
  refused(written({ consenter: { name: 'A', signature: null } }), 'Invalid signature');
  refused(written({ witness: null }), 'Witness name and signature are required');
  refused(written({ witness: { name: '', signature: SIG } }), 'Witness name and signature are required');
  refused(written({ witness: { name: 'W', signature: { ...SIG, paths: [] } } }), 'Invalid signature');
  refused(written({ witness: { name: 'W', staffId: 'nope', signature: SIG } }), 'Unknown staff member');
  refused(written({ doctorSignature: null }), 'Invalid signature');
});

test('unableToSign swaps in the witness', () => {
  const { db, pid } = setup();
  const c = signConsent(db, DOC, pid, written({ unableToSign: true }));
  assert.equal(c.unableToSign, true);
  assert.equal(c.consenter, null);
  assert.ok(c.witness.signature);
  refused(written({ unableToSign: true, witness: null }), 'Witness name and signature are required');
  refused(verbal({ unableToSign: true }), 'Witness name and signature are required');
  refused(written({ unableToSign: true, type: 'Parent / guardian' }), 'Only a patient with capacity can be recorded as unable to sign');
});

test('verbal consent needs only the doctor; the witness is optional', () => {
  const { db, pid } = setup();
  for (const witness of [null, { name: '', staffId: null, signature: null }]) {
    const c = signConsent(db, DOC, pid, verbal({ witness }));
    assert.deepEqual([c.consenter, c.witness], [null, null]);
  }
  assert.ok(signConsent(db, DOC, pid, verbal({ witness: { name: 'W', signature: SIG } })).witness);
  refused(verbal({ witness: { name: 'W', signature: null } }), 'Invalid signature');
  refused(verbal({ doctorSignature: undefined }), 'Invalid signature');
});

test('an interpreter must give a name, language and signature', () => {
  const { db, pid } = setup();
  const interpreter = { name: 'Inter Preter', language: 'Arabic', signature: SIG };
  assert.deepEqual(signConsent(db, DOC, pid, written({ interpreter })).interpreter, interpreter);
  for (const build of [written, verbal]) {
    refused(build({ interpreter: { ...interpreter, name: '' } }), 'Interpreter name and language are required');
    refused(build({ interpreter: { ...interpreter, language: ' ' } }), 'Interpreter name and language are required');
    refused(build({ interpreter: { ...interpreter, signature: null } }), 'Invalid signature');
  }
});

test('type, capacity and decision-maker rules', () => {
  refused(written({ capacity: false }), 'A patient without capacity cannot consent');
  refused(written({ capacity: 'yes' }), 'Say whether the patient has capacity');
  refused(written({ type: 'Friend' }), 'Unknown consent type');
  const sdm = written({ type: 'Substitute decision-maker', capacity: false, decisionMaker: { name: 'Sib Person', relationship: 'Sibling' } });
  const { db, pid } = setup();
  assert.deepEqual(signConsent(db, DOC, pid, sdm).decisionMaker, sdm.decisionMaker);
  for (const decisionMaker of [null, { name: '', relationship: 'Sibling' }, { name: 'S', relationship: ' ' }]) {
    refused({ ...sdm, decisionMaker }, 'Decision-maker name and relationship are required');
  }
});

test('side, procedure and text lists are validated', () => {
  refused(written({ side: null }), 'Choose a side');
  refused(written({ side: 'Up' }), 'Choose a side');
  refused(verbal({ side: 'Left' }), 'No side for this procedure or operation');
  refused(written({ procedureId: 'nope' }), 'Unknown procedure');
  refused(written({ procedureId: 'iv_cannula', side: null }), 'This procedure does not need consent');
  refused(written({ risks: 'Bleeding' }), 'risks must be a list of text');
  refused(written({ benefits: [1] }), 'benefits must be a list of text');
});

test('emergency type refused in signConsent', () => {
  refused(written({ type: 'Emergency — consent not possible', capacity: false }), 'Emergency consent is recorded from the emergency procedure');
});

test('only a doctor signs consent, and not for a discharged patient', () => {
  const { db, pid } = setup();
  assert.throws(() => signConsent(db, NURSE, pid, written()), { message: 'Not permitted: nurse cannot consent' });
  assert.throws(() => signConsent(db, DOC, 'p-none', written()), { message: 'Unknown patient' });
  dischargePatient(db, DOC, pid, 'Home');
  assert.throws(() => signConsent(db, DOC, pid, written()), { message: 'Patient is discharged' });
  assert.equal(db.state.consents.length, 0);
});

test('valid until 30 days have passed', () => {
  const { db, pid } = setup();
  const c = signConsent(db, DOC, pid, written());
  const last = later(30 * DAY - 3_600_000);
  assert.equal(consentState(db, c, last), 'valid');
  assert.equal(consentValid(db, c, last), true);
  assert.equal(consentState(db, c, later(30 * DAY - 1)), 'valid');
  assert.equal(consentState(db, c, later(30 * DAY)), 'expired');
  assert.equal(consentValid(db, c, later(30 * DAY)), false);
});

test('an emergency consent does not expire', () => {
  const { db, pid } = setup();
  const c = { ...signConsent(db, DOC, pid, written()), type: 'Emergency — consent not possible', forProcedureRecord: 'pr-e' };
  db.state.procedures.push({ id: 'pr-e', status: 'planned', consentId: c.id });
  assert.equal(consentState(db, c, later(60 * DAY)), 'valid');
});

test('withdraw: audit, refusals and state', () => {
  const { db, pid } = setup();
  const c = signConsent(db, DOC, pid, written());
  assert.throws(() => withdrawConsent(db, NURSE, c.id, 'Patient withdrew'), { message: 'Not permitted: nurse cannot consent' });
  assert.throws(() => withdrawConsent(db, DOC, c.id, 'Changed mind'), { message: 'Unknown reason' });
  assert.throws(() => withdrawConsent(db, DOC, 'nope', 'Patient withdrew'), { message: 'Unknown consent' });
  const w = withdrawConsent(db, DOC, c.id, 'Patient withdrew');
  assert.deepEqual(w.withdrawn, { at: START.toISOString(), by: { name: DOC.name, role: 'doctor' }, reason: 'Patient withdrew' });
  assert.equal(db.state.audit.at(-1).summary, 'Consent withdrawn: Patient withdrew');
  assert.equal(db.state.audit.at(-1).patientId, pid);
  assert.equal(consentState(db, w, START), 'withdrawn');
  assert.equal(consentValid(db, w, START), false);
  assert.throws(() => withdrawConsent(db, DOC, c.id, 'Entered in error'), { message: 'Consent already withdrawn' });
});

test('useConsent marks a consent used, once', () => {
  const { db, pid } = setup();
  const c = signConsent(db, DOC, pid, written());
  const use = id => db.commit(DOC, 'x', pid, 'x', st => useConsent(st, id, 'pr-1', START.toISOString()));
  use(c.id);
  const used = consentsFor(db, pid)[0];
  assert.deepEqual([used.usedBy, used.usedAt], ['pr-1', START.toISOString()]);
  assert.equal(consentState(db, used, START), 'used');
  assert.throws(() => use(c.id), { message: 'Consent is not available' });
  assert.throws(() => use('nope'), { message: 'Unknown consent' });
  const d = signConsent(db, DOC, pid, written());
  withdrawConsent(db, DOC, d.id, 'Patient withdrew');
  assert.throws(() => use(d.id), { message: 'Consent is not available' });
});

test('discharge, and an earlier admission, invalidate consent', () => {
  const { db, pid } = setup();
  const c = signConsent(db, DOC, pid, written());
  db.state.patients[0].admittedAt = later(1000).toISOString();
  assert.equal(consentState(db, c, later(2000)), 'expired');
  db.state.patients[0].admittedAt = c.signedAt;
  assert.equal(consentState(db, c, later(2000)), 'valid');
  dischargePatient(db, DOC, pid, 'Home');
  assert.equal(consentState(db, c, later(2000)), 'discharged');
  assert.equal(consentValid(db, c, later(2000)), false);
});

test('state precedence: withdrawn, used, discharged, expired', () => {
  const { db, pid } = setup();
  const c = signConsent(db, DOC, pid, written());
  const far = later(40 * DAY);
  assert.equal(consentState(db, c, far), 'expired');
  dischargePatient(db, DOC, pid, 'Home');
  assert.equal(consentState(db, c, far), 'discharged');
  assert.equal(consentState(db, { ...c, usedBy: 'pr-1' }, far), 'used');
  assert.equal(consentState(db, { ...c, usedBy: 'pr-1', withdrawn: {} }, far), 'withdrawn');
});

test('a used consent cannot be withdrawn', () => {
  const { db, pid } = setup();
  const c = signConsent(db, DOC, pid, written());
  db.commit(DOC, 'x', pid, 'x', st => useConsent(st, c.id, 'pr-1', START.toISOString()));
  assert.throws(() => withdrawConsent(db, DOC, c.id, 'Patient withdrew'), { message: 'Consent already used by a procedure' });
  assert.equal(db.state.consents[0].withdrawn, null);
});

test('a staff witness takes the staff name, and cannot be the consenting doctor', () => {
  const { db, pid } = setup();
  for (const name of ['', 'Someone Else']) {
    const c = signConsent(db, DOC, pid, written({ witness: { name, staffId: 'nur-1', signature: SIG } }));
    assert.equal(c.witness.name, 'Nurse Brindle Fenn');
  }
  refused(written({ witness: { name: 'Me', staffId: DOC.id, signature: SIG } }), 'The consenting doctor cannot be the witness');
});

test('stored signatures are the cleaned copy', () => {
  const { db, pid } = setup();
  const dirty = { ...SIG, extra: '<script>' };
  const c = signConsent(db, DOC, pid, written({
    consenter: { name: 'A', signature: dirty }, witness: { name: 'W', signature: dirty }, doctorSignature: dirty,
  }));
  assert.deepEqual([c.consenter.signature, c.witness.signature, c.doctor.signature], [SIG, SIG, SIG]);
});

test('no withdrawal for a discharged patient', () => {
  const { db, pid } = setup();
  const c = signConsent(db, DOC, pid, written());
  dischargePatient(db, DOC, pid, 'Home');
  assert.throws(() => withdrawConsent(db, DOC, c.id, 'Patient withdrew'), { message: 'Patient is discharged' });
});

test('a line or arterial line cannot be consented as Bilateral', () => {
  for (const procedureId of ['cvc', 'arterial_line']) refused(written({ procedureId, side: 'Bilateral' }), 'Choose Left or Right for this procedure');
  const { db, pid } = setup();
  assert.equal(signConsent(db, DOC, pid, written({ procedureId: 'chest_drain', side: 'Bilateral' })).side, 'Bilateral');
});

// Surgical and anaesthesia consent.
const surgical = (extra = {}) => written({
  kind: 'surgical', procedureId: 'hernia', side: 'Right', additional: [' Mesh repair ', '', 'Bowel resection if strangulated'], ...extra,
});
const anaesthesia = (extra = {}) => written({
  kind: 'anaesthesia', procedureId: undefined, side: undefined, anaesthesiaType: 'General', ...extra,
});

function refusedBy(actor, input, message) {
  const { db, pid } = setup();
  const before = JSON.stringify(db.state);
  assert.throws(() => signConsent(db, actor, pid, input), { message });
  assert.equal(JSON.stringify(db.state), before);
}

test('a surgeon signs surgical consent, with the possible additional procedures', () => {
  const { db, pid } = setup();
  const c = signConsent(db, SURGEON, pid, surgical());
  assert.equal(c.kind, 'surgical');
  assert.equal(c.procedureId, 'hernia');
  assert.equal(c.side, 'Right');
  assert.deepEqual(c.additional, ['Mesh repair', 'Bowel resection if strangulated']);
  assert.deepEqual(c.doctor, { id: SURGEON.id, name: SURGEON.name, signature: SIG });
  assert.equal(db.state.audit.at(-1).summary, 'Consent signed: Inguinal hernia repair (Patient)');
  assert.equal(consentValid(db, c, START), true);
});

test('surgical consent: Left, Right or Bilateral when the operation has sides, otherwise none', () => {
  const { db, pid } = setup();
  assert.equal(signConsent(db, SURGEON, pid, surgical({ side: 'Bilateral' })).side, 'Bilateral');
  assert.equal(signConsent(db, SURGEON, pid, surgical({ procedureId: 'lap_chole', side: null, additional: [] })).side, null);
  refusedBy(SURGEON, surgical({ side: null }), 'Choose a side');
  refusedBy(SURGEON, surgical({ procedureId: 'lap_chole' }), 'No side for this procedure or operation');
});

test('surgical consent is refused for others, for unknown operations and for bad input', () => {
  for (const actor of [DOC, ANAES, NURSE, THEATRE_NURSE]) {
    refusedBy(actor, surgical(), `Not permitted: ${actor.role} cannot surgicalConsent`);
  }
  refusedBy(SURGEON, surgical({ procedureId: 'cvc' }), 'Unknown operation');
  refusedBy(SURGEON, surgical({ additional: undefined }), 'additional must be a list of text');
  refusedBy(SURGEON, surgical({ consenter: null }), 'Consenter name and signature are required');
  refusedBy(SURGEON, surgical({ witness: null }), 'Witness name and signature are required');
  refusedBy(SURGEON, surgical({ type: CONSENT_TYPES[3] }), 'Emergency consent is recorded from the theatre case');
});

test('an anaesthetist signs anaesthesia consent', () => {
  const { db, pid } = setup();
  const c = signConsent(db, ANAES, pid, anaesthesia({ side: 'Left', procedureId: 'hernia' }));
  assert.equal(c.kind, 'anaesthesia');
  assert.equal(c.anaesthesiaType, 'General');
  assert.equal(c.procedureId, null);
  assert.equal(c.side, null);
  assert.equal(db.state.audit.at(-1).summary, 'Consent signed: Anaesthesia — General (Patient)');
  assert.equal(consentValid(db, c, START), true);
});

test('anaesthesia consent: not for Local, an unknown type, or anyone but an anaesthetist', () => {
  refusedBy(ANAES, anaesthesia({ anaesthesiaType: 'Local' }), 'Local anaesthesia does not need consent');
  refusedBy(ANAES, anaesthesia({ anaesthesiaType: 'toString' }), 'Unknown anaesthesia type');
  refusedBy(ANAES, anaesthesia({ anaesthesiaType: undefined }), 'Unknown anaesthesia type');
  for (const actor of [DOC, SURGEON, THEATRE_NURSE]) {
    refusedBy(actor, anaesthesia(), `Not permitted: ${actor.role} cannot anaesthesiaConsent`);
  }
});

test('procedure consent: stored with its kind, open to any doctor role; an unknown kind is refused', () => {
  const { db, pid } = setup();
  assert.equal(signConsent(db, DOC, pid, written()).kind, 'procedure');
  assert.equal(signConsent(db, SURGEON, pid, written({ kind: 'procedure' })).kind, 'procedure');
  assert.equal(signConsent(db, ANAES, pid, written({ procedureId: 'transfusion', side: null })).kind, 'procedure');
  for (const kind of ['blood', 'toString', '']) refusedBy(DOC, written({ kind }), 'Unknown consent kind');
});

test('consent states work for every kind, and for records saved without one', () => {
  const { db, setNow, pid } = setup();
  const all = [signConsent(db, DOC, pid, written()), signConsent(db, SURGEON, pid, surgical()), signConsent(db, ANAES, pid, anaesthesia())];
  delete db.state.consents[0].kind;
  for (const c of consentsFor(db, pid)) {
    assert.equal(consentState(db, c, later(CONSENT_VALID_DAYS * DAY - 1)), 'valid');
    assert.equal(consentState(db, c, later(CONSENT_VALID_DAYS * DAY)), 'expired');
  }
  setNow(later(DAY));
  for (const c of all) withdrawConsent(db, DOC, c.id, 'Patient withdrew');
  for (const c of consentsFor(db, pid)) assert.equal(consentState(db, c, later(DAY)), 'withdrawn');
});

// An emergency surgical consent belongs to a theatre case, not to a bedside procedure record.
test('an emergency surgical consent is not judged by the procedure records', () => {
  const { db, pid } = setup();
  const c = signConsent(db, SURGEON, pid, surgical());
  Object.assign(db.state.consents[0], { type: CONSENT_TYPES[3] });
  assert.equal(consentState(db, db.state.consents.find(x => x.id === c.id), later(CONSENT_VALID_DAYS * DAY)), 'valid');
});

test('emergency type refused with the wording for its kind', () => {
  const emergency = { type: CONSENT_TYPES[3], capacity: false };
  refusedBy(SURGEON, surgical(emergency), 'Emergency consent is recorded from the theatre case');
  refusedBy(ANAES, anaesthesia(emergency), 'Emergency consent is recorded from the theatre case');
});
