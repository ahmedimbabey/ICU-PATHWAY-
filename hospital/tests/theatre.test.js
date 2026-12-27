import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bookCase, moveCase, reorderCase, cancelCase, linkCaseConsent, linkableCaseConsents, recordCaseEmergencyConsent,
  requiredConsents, answerPreop, setFastingTimes, skipPreop, tickWho, caseStatus, casesOn, casesFor, listStartTimes, isInTheatre,
} from '../src/domain/theatre.js';
import { signConsent, withdrawConsent, consentState, consentsFor } from '../src/domain/consent.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { recordOperationNote, arriveRecovery, consentedAdditional } from '../src/domain/surgery-note.js';
import { planProcedure, linkConsent, linkableConsents, abandonProcedure } from '../src/domain/procedures.js';
import { logSpecimen } from '../src/domain/histology.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { PREOP_CHECKLIST, WHO_CHECKLIST, CANCEL_REASONS } from '../src/data/theatre.js';
import { makeDb, DOC, NURSE, SURGEON, ANAES, THEATRE_NURSE } from './helpers.js';

const START = new Date(2026, 11, 20, 8, 0);
const DAY = 86_400_000;
const later = ms => new Date(START.getTime() + ms);
const SIG = { w: 300, h: 120, paths: ['M10 10 L20 20'] };
const EMERGENCY = 'Emergency — consent not possible';
const TODAY = '2026-12-20';
const TOMORROW = '2026-12-21';

function setup() {
  const { db, setNow } = makeDb(START);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  const admit = (name, bed) => admitPatient(db, DOC, {
    name, sex: 'F', dob: '1960-01-01', diagnosis: 'Hernia', attending: DOC.name, unit: 'icu', bed,
  }).id;
  return { db, setNow, pid: admit('Test Person', '1'), other: admit('Other Person', '2') };
}

const booking = (extra = {}) => ({
  operationId: 'hernia', side: 'Right', urgency: 'Elective', theatreId: 'or1', date: TODAY, anaesthesiaType: 'General',
  indication: 'Painful hernia', surgeonId: 'sur-1', anaesthetistId: 'ana-1', ...extra,
});
const book = (s, extra, pid = s.pid) => bookCase(s.db, SURGEON, pid, booking(extra));
const get = (s, c) => s.db.state.cases.find(x => x.id === c.id);
const status = (s, c, now = s.db.now()) => caseStatus(s.db, get(s, c), now);
const lastAudit = s => s.db.state.audit.at(-1).summary;

const form = extra => ({
  risks: [], benefits: [], alternatives: [], type: 'Patient', capacity: true, consenter: { name: 'Test Person', signature: SIG },
  witness: { name: 'Wit Ness', signature: SIG }, doctorSignature: SIG, ...extra,
});
const surgical = (s, extra, pid = s.pid) => signConsent(s.db, SURGEON, pid,
  form({ kind: 'surgical', procedureId: 'hernia', side: 'Right', additional: [], ...extra })).id;
const anaesthetic = (s, anaesthesiaType = 'General', pid = s.pid) =>
  signConsent(s.db, ANAES, pid, form({ kind: 'anaesthesia', anaesthesiaType })).id;
const blood = (s, extra, pid = s.pid) => signConsent(s.db, DOC, pid, form({ procedureId: 'transfusion', ...extra })).id;

const link = (s, c, slot, id) =>
  linkCaseConsent(s.db, slot === 'anaesthesia' ? ANAES : slot === 'blood' ? DOC : SURGEON, c.id, slot, id);
function consentAll(s, c) {
  link(s, c, 'surgical', surgical(s, { procedureId: c.operationId, side: c.side }));
  if (c.anaesthesiaType !== 'Local') link(s, c, 'anaesthesia', anaesthetic(s, c.anaesthesiaType));
  if (c.bloodLikely) link(s, c, 'blood', blood(s));
}
function preop(s, c) {
  setFastingTimes(s.db, NURSE, c.id, { lastFood: later(-8 * 3_600_000).toISOString(), lastFluid: later(-3 * 3_600_000).toISOString() });
  for (const item of PREOP_CHECKLIST) answerPreop(s.db, NURSE, c.id, item.id, 'Yes');
}
function phase(s, c, name) {
  for (const item of WHO_CHECKLIST[name]) tickWho(s.db, THEATRE_NURSE, c.id, name, item.id);
}
const signInFirst = (s, c) => tickWho(s.db, THEATRE_NURSE, c.id, 'signIn', WHO_CHECKLIST.signIn[0].id);
function ready(s, extra) {
  const c = book(s, extra);
  consentAll(s, c);
  preop(s, c);
  return get(s, c);
}
function refused(s, fn, message) {
  const before = JSON.stringify(s.db.state);
  assert.throws(fn, message ? { message } : Error);
  assert.equal(JSON.stringify(s.db.state), before);
}
const emergencyInput = (extra = {}) => ({
  reason: 'Life-threatening emergency', additional: ['Bowel resection'], doctorSignature: SIG,
  secondDoctorId: 'doc-2', secondDoctorSignature: SIG, ...extra,
});

// ---- booking and lists ----

test('bookCase stores the record with catalogue defaults and audits the operation only', () => {
  const s = setup();
  const c = book(s, { indication: '  Painful hernia ' });
  assert.deepEqual(c, {
    id: c.id, patientId: s.pid, operationId: 'hernia', side: 'Right', urgency: 'Elective', theatreId: 'or1', date: TODAY,
    position: 1, anaesthesiaType: 'General', bloodLikely: false, minutes: 60, indication: 'Painful hernia',
    surgeonId: 'sur-1', anaesthetistId: 'ana-1', bookedAt: START.toISOString(), bookedBy: { name: SURGEON.name, role: 'surgeon' },
    consents: { surgical: null, anaesthesia: null, blood: null }, emergencyConsentId: null,
    preop: { answers: {}, lastFood: null, lastFluid: null, completeAt: null, skipped: null },
    who: { signIn: { ticks: {}, completeAt: null }, timeOut: { ticks: {}, completeAt: null }, signOut: { ticks: {}, completeAt: null } },
    note: null, recovery: null, cancelled: null,
  });
  assert.equal(lastAudit(s), 'Case booked: Inguinal hernia repair');
  assert.equal(s.db.state.audit.at(-1).patientId, s.pid);
  c.consents.surgical = 'x';
  assert.equal(get(s, c).consents.surgical, null);
  const d = book(s, { operationId: 'laparotomy', side: null, bloodLikely: false, minutes: 90, anaesthesiaType: 'Local', anaesthetistId: null });
  assert.deepEqual([d.bloodLikely, d.minutes, d.anaesthetistId], [false, 90, null]);
  assert.equal(book(s, { operationId: 'laparotomy', side: null }).bloodLikely, true);
});

test('booking validation: role, patient, operation, side and lists', () => {
  const s = setup();
  for (const actor of [DOC, ANAES, NURSE, THEATRE_NURSE]) {
    refused(s, () => bookCase(s.db, actor, s.pid, booking()), `Not permitted: ${actor.role} cannot bookCase`);
  }
  const bad = [
    [{ operationId: 'nope' }, 'Unknown operation'], [{ side: null }, 'Choose a side'],
    [{ operationId: 'lap_chole' }, 'No side for this procedure or operation'], [{ urgency: 'Soon' }, 'Unknown urgency'],
    [{ theatreId: 'or9' }, 'Unknown theatre'], [{ anaesthesiaType: 'Gas' }, 'Unknown anaesthesia type'],
    [{ bloodLikely: 'no' }, 'Say whether blood is likely'], [{ minutes: 0 }, 'Minutes must be a whole number, 1 or more'],
    [{ minutes: 1.5 }, 'Minutes must be a whole number, 1 or more'], [{ indication: ' ' }, 'Indication is required'],
    [{ surgeonId: 'ana-1' }, 'Choose a surgeon'], [{ surgeonId: null }, 'Choose a surgeon'],
    [{ anaesthetistId: null }, 'Choose an anaesthetist'], [{ anaesthetistId: 'sur-1' }, 'Choose an anaesthetist'],
    [{ anaesthesiaType: 'Local', anaesthetistId: 'doc-1' }, 'Choose an anaesthetist'],
  ];
  for (const [extra, message] of bad) refused(s, () => book(s, extra), message);
  dischargePatient(s.db, DOC, s.pid, 'Home');
  refused(s, () => book(s), 'Patient is discharged');
});

test('booking date is today to 60 days ahead, by the local calendar', () => {
  const s = setup();
  for (const date of ['2026-12-19', '2027-02-19', '2026-02-30', '', null]) {
    refused(s, () => book(s, { date }), 'Choose a date from today to 60 days ahead');
  }
  assert.ok(book(s, { date: '2027-02-18' }));
  s.setNow(new Date(2026, 11, 20, 23, 59));
  assert.ok(book(s, { date: TODAY }));
  s.setNow(new Date(2026, 11, 21, 0, 1));
  refused(s, () => book(s, { date: TODAY }), 'Choose a date from today to 60 days ahead');
});

test('a new case goes to the end of its list, an Emergency to the top', () => {
  const s = setup();
  const a = book(s);
  const b = book(s, { urgency: 'Urgent' });
  const e = book(s, { urgency: 'Emergency' });
  book(s, { theatreId: 'or2' });
  book(s, { date: TOMORROW });
  assert.deepEqual(casesOn(s.db, 'or1', TODAY).map(c => [c.id, c.position]), [[e.id, 1], [a.id, 2], [b.id, 3]]);
  assert.equal(casesOn(s.db, 'or2', TODAY)[0].position, 1);
  assert.equal(casesFor(s.db, s.pid).length, 5);
  assert.deepEqual(casesFor(s.db, s.other), []);
});

test('reorder swaps neighbours, and is refused at the edges', () => {
  const s = setup();
  const [a, b, c] = [book(s), book(s), book(s)];
  const order = () => casesOn(s.db, 'or1', TODAY).map(x => x.id);
  refused(s, () => reorderCase(s.db, SURGEON, a.id, 'up'), 'Cannot move further');
  refused(s, () => reorderCase(s.db, SURGEON, c.id, 'down'), 'Cannot move further');
  refused(s, () => reorderCase(s.db, SURGEON, a.id, 'left'), 'Unknown direction');
  refused(s, () => reorderCase(s.db, SURGEON, 'nope', 'up'), 'Unknown case');
  refused(s, () => reorderCase(s.db, ANAES, b.id, 'up'), 'Not permitted: anaesthetist cannot bookCase');
  reorderCase(s.db, SURGEON, b.id, 'up');
  assert.deepEqual(order(), [b.id, a.id, c.id]);
  assert.equal(lastAudit(s), 'Case reordered');
  reorderCase(s.db, SURGEON, a.id, 'down');
  assert.deepEqual(order(), [b.id, c.id, a.id]);
});

test('reorder steps over cancelled cases, which keep their position', () => {
  const s = setup();
  const [a, b, c] = [book(s), book(s), book(s)];
  cancelCase(s.db, SURGEON, b.id, 'Patient unfit');
  assert.deepEqual(casesOn(s.db, 'or1', TODAY).map(x => x.position), [1, 2, 3]);
  refused(s, () => reorderCase(s.db, SURGEON, b.id, 'up'), 'Case is cancelled');
  reorderCase(s.db, SURGEON, c.id, 'up');
  assert.deepEqual(casesOn(s.db, 'or1', TODAY).map(x => x.id), [c.id, b.id, a.id]);
  refused(s, () => reorderCase(s.db, SURGEON, a.id, 'down'), 'Cannot move further');
});

test('moveCase goes to the end of the new list and renumbers both', () => {
  const s = setup();
  const [a, b, c] = [book(s), book(s), book(s, { date: TOMORROW })];
  const e = book(s, { urgency: 'Emergency' });
  moveCase(s.db, SURGEON, e.id, { theatreId: 'or1', date: TOMORROW });
  assert.deepEqual(casesOn(s.db, 'or1', TOMORROW).map(x => [x.id, x.position]), [[c.id, 1], [e.id, 2]]);
  assert.deepEqual(casesOn(s.db, 'or1', TODAY).map(x => [x.id, x.position]), [[a.id, 1], [b.id, 2]]);
  assert.equal(lastAudit(s), 'Case moved');
  moveCase(s.db, SURGEON, a.id, { theatreId: 'or2', date: TODAY });
  assert.deepEqual(casesOn(s.db, 'or1', TODAY).map(x => [x.id, x.position]), [[b.id, 1]]);
  assert.equal(get(s, a).position, 1);
  refused(s, () => moveCase(s.db, SURGEON, a.id, { theatreId: 'or2', date: TODAY }), 'Case is already on that list');
  refused(s, () => moveCase(s.db, SURGEON, a.id, { theatreId: 'or9', date: TODAY }), 'Unknown theatre');
  refused(s, () => moveCase(s.db, SURGEON, a.id, { theatreId: 'or2', date: '2026-12-19' }), 'Choose a date from today to 60 days ahead');
  refused(s, () => moveCase(s.db, NURSE, a.id, { theatreId: 'or1', date: TODAY }), 'Not permitted: nurse cannot bookCase');
});

test('nothing moves after sign in', () => {
  const s = setup();
  const a = book(s);
  const b = ready(s);
  phase(s, b, 'signIn');
  const c = book(s);
  refused(s, () => moveCase(s.db, SURGEON, b.id, { theatreId: 'or2', date: TODAY }), 'Case is already signed in');
  refused(s, () => reorderCase(s.db, SURGEON, b.id, 'up'), 'Case is already signed in');
  refused(s, () => reorderCase(s.db, SURGEON, a.id, 'down'), 'Case is already signed in');
  refused(s, () => reorderCase(s.db, SURGEON, c.id, 'up'), 'Case is already signed in');
  refused(s, () => cancelCase(s.db, SURGEON, b.id, 'Patient unfit'), 'Case is already signed in');
});

test('listStartTimes counts from 08:00, and cancelled cases take no time', () => {
  const of = (minutes, cancelled = null) => ({ minutes, cancelled });
  assert.deepEqual(listStartTimes([of(60), of(90), of(30)]), ['08:00', '09:00', '10:30']);
  assert.deepEqual(listStartTimes([of(60), of(45, {}), of(90), of(30)]), ['08:00', '09:00', '09:00', '10:30']);
  assert.deepEqual(listStartTimes([]), []);
});

// ---- consent ----

test('required consents follow the anaesthetic and blood', () => {
  assert.deepEqual(requiredConsents({ anaesthesiaType: 'General', bloodLikely: false }), ['surgical', 'anaesthesia']);
  assert.deepEqual(requiredConsents({ anaesthesiaType: 'Local', bloodLikely: false }), ['surgical']);
  assert.deepEqual(requiredConsents({ anaesthesiaType: 'Spinal', bloodLikely: true }), ['surgical', 'anaesthesia', 'blood']);
});

test('linkCaseConsent links a matching consent for each slot and audits it', () => {
  const s = setup();
  const c = book(s, { bloodLikely: true });
  const ids = { surgical: surgical(s), anaesthesia: anaesthetic(s), blood: blood(s) };
  for (const [slot, id] of Object.entries(ids)) {
    assert.deepEqual(linkableCaseConsents(s.db, get(s, c), slot, s.db.now()).map(x => x.id), [id]);
    link(s, c, slot, id);
    assert.equal(lastAudit(s), 'Consent linked: Inguinal hernia repair');
    assert.deepEqual(linkableCaseConsents(s.db, get(s, c), slot, s.db.now()), []);
  }
  assert.deepEqual(get(s, c).consents, ids);
  refused(s, () => link(s, c, 'surgical', ids.surgical), 'Consent already linked');
  link(s, c, 'surgical', surgical(s));
  assert.notEqual(get(s, c).consents.surgical, ids.surgical);
});

test('linking is refused by role, slot and need', () => {
  const s = setup();
  const c = book(s, { anaesthesiaType: 'Local', anaesthetistId: null });
  const id = surgical(s);
  refused(s, () => linkCaseConsent(s.db, ANAES, c.id, 'surgical', id), 'Not permitted: anaesthetist cannot surgicalConsent');
  refused(s, () => linkCaseConsent(s.db, SURGEON, c.id, 'anaesthesia', id), 'Not permitted: surgeon cannot anaesthesiaConsent');
  refused(s, () => linkCaseConsent(s.db, NURSE, c.id, 'blood', id), 'Not permitted: nurse cannot consent');
  refused(s, () => linkCaseConsent(s.db, SURGEON, c.id, 'toString', id), 'Unknown consent slot');
  const spare = anaesthetic(s);
  refused(s, () => link(s, c, 'anaesthesia', spare), 'This consent is not needed');
  refused(s, () => link(s, c, 'blood', id), 'This consent is not needed');
  assert.deepEqual(linkableCaseConsents(s.db, get(s, c), 'blood', s.db.now()), []);
});

test('every mismatched consent is refused for linking', () => {
  const s = setup();
  const c = book(s, { bloodLikely: true });
  const used = surgical(s);
  s.db.state.consents.find(x => x.id === used).usedBy = 'cs-x';
  const withdrawn = surgical(s);
  withdrawConsent(s.db, DOC, withdrawn, 'Patient withdrew');
  const expired = surgical(s);
  s.db.state.consents.find(x => x.id === expired).signedAt = later(-31 * DAY).toISOString();
  s.db.state.patients.find(p => p.id === s.pid).admittedAt = later(-40 * DAY).toISOString();
  const mismatch = 'Consent does not match this case';
  const cases = [
    ['surgical', 'nope', 'Unknown consent'],
    ['surgical', surgical(s, { procedureId: 'knee_scope' }), mismatch],
    ['surgical', surgical(s, { side: 'Left' }), mismatch],
    ['surgical', surgical(s, {}, s.other), mismatch],
    ['surgical', anaesthetic(s), mismatch],
    ['surgical', used, 'Consent is used'],
    ['surgical', withdrawn, 'Consent is withdrawn'],
    ['surgical', expired, 'Consent is expired'],
    ['anaesthesia', anaesthetic(s, 'Spinal'), mismatch],
    ['anaesthesia', surgical(s), mismatch],
    ['anaesthesia', anaesthetic(s, 'General', s.other), mismatch],
    ['blood', surgical(s), mismatch],
    ['blood', blood(s, { procedureId: 'lumbar_puncture' }), mismatch],
    ['blood', blood(s, {}, s.other), mismatch],
  ];
  for (const [slot, id, message] of cases) refused(s, () => link(s, c, slot, id), message);
});

test('linking before sign in is complete clears the sign-in ticks; after it, linking is refused', () => {
  const s = setup();
  const c = ready(s);
  const again = surgical(s);
  signInFirst(s, c);
  link(s, c, 'surgical', again);
  assert.deepEqual(get(s, c).who.signIn, { ticks: {}, completeAt: null });
  const spare = surgical(s);
  phase(s, c, 'signIn');
  refused(s, () => link(s, c, 'surgical', spare), 'Case is already signed in');
});

test('consent withdrawn mid sign in: relink, the ticks clear and sign in is done again', () => {
  const s = setup();
  const c = ready(s);
  signInFirst(s, c);
  withdrawConsent(s.db, DOC, c.consents.surgical, 'Patient withdrew');
  refused(s, () => tickWho(s.db, ANAES, c.id, 'signIn', 'site_marked'), 'Surgical consent is invalid');
  link(s, c, 'surgical', surgical(s));
  assert.deepEqual(get(s, c).who.signIn.ticks, {});
  phase(s, c, 'signIn');
  assert.equal(status(s, c).label, 'Signed in');
});

test('emergency consent is recordable mid sign in and clears the ticks, but not after it', () => {
  const s = setup();
  const c = ready(s, { urgency: 'Emergency' });
  signInFirst(s, c);
  withdrawConsent(s.db, DOC, c.consents.surgical, 'Patient withdrew');
  recordCaseEmergencyConsent(s.db, SURGEON, c.id, emergencyInput());
  assert.deepEqual(get(s, c).who.signIn.ticks, {});
  phase(s, c, 'signIn');
  refused(s, () => recordCaseEmergencyConsent(s.db, SURGEON, c.id, emergencyInput()), 'Case is already signed in');
});

test('one consent cannot sign in two cases', () => {
  const s = setup();
  const a = ready(s);
  const b = book(s);
  for (const [slot, id] of Object.entries(a.consents)) if (id) link(s, b, slot, id);
  preop(s, b);
  const c = book(s);
  phase(s, a, 'signIn');
  assert.equal(status(s, b).readiness.surgical, 'invalid');
  assert.equal(status(s, b).readiness.anaesthesia, 'invalid');
  refused(s, () => signInFirst(s, b), 'Surgical consent is invalid');
  refused(s, () => link(s, c, 'surgical', a.consents.surgical), 'Consent is in use by another case');
  assert.deepEqual(linkableCaseConsents(s.db, get(s, c), 'surgical', s.db.now()), []);
  assert.equal(status(s, a).readiness.surgical, 'ok');
});

// ---- pre-op ----

test('pre-op: answers, the Yes rules, fasting times and completion', () => {
  const s = setup();
  const c = book(s, { operationId: 'hemiarthroplasty' });
  const answer = (id, value, actor = NURSE) => answerPreop(s.db, actor, c.id, id, value);
  refused(s, () => answer('identity', 'Yes', SURGEON), 'Not permitted: surgeon cannot preop');
  refused(s, () => answer('nope', 'Yes'), 'Unknown pre-op item');
  refused(s, () => answer('identity', 'No'), 'Answer Yes or N/A');
  for (const id of ['identity', 'allergies', 'fasting', 'consent', 'site', 'blood']) refused(s, () => answer(id, 'N/A'), 'This item must be Yes');
  refused(s, () => answer('consent', 'Yes'), 'Every required consent must be linked and valid');
  refused(s, () => answer('fasting', 'Yes'), 'Record the fasting times first');
  const past = later(-3_600_000).toISOString();
  const future = later(60_000).toISOString();
  const times = extra => () => setFastingTimes(s.db, NURSE, c.id, { lastFood: past, lastFluid: past, ...extra });
  refused(s, times({ lastFood: future }), 'Fasting times cannot be in the future');
  refused(s, times({ lastFluid: '' }), 'Enter the last food and clear fluid times');
  times()();
  assert.deepEqual([get(s, c).preop.lastFood, get(s, c).preop.lastFluid], [past, past]);
  consentAll(s, c);
  for (const item of PREOP_CHECKLIST.slice(0, -1)) answer(item.id, 'Yes', THEATRE_NURSE);
  assert.equal(get(s, c).preop.completeAt, null);
  answer('meds', 'N/A');
  assert.equal(get(s, c).preop.completeAt, START.toISOString());
  assert.deepEqual(get(s, c).preop.answers.meds, { value: 'N/A', at: START.toISOString(), by: { name: NURSE.name, role: 'nurse' } });
  assert.equal(lastAudit(s), 'Pre-op checklist complete: Hip hemiarthroplasty');
  refused(s, () => answer('meds', 'Yes'), 'Pre-op is already recorded');
  refused(s, times(), 'Pre-op is already recorded');
});

test('site and blood may be N/A without sides or likely blood', () => {
  const s = setup();
  const c = book(s, { operationId: 'lap_chole', side: null });
  for (const id of ['site', 'blood', 'jewellery', 'pregnancy', 'meds']) answerPreop(s.db, NURSE, c.id, id, 'N/A');
  assert.equal(Object.keys(get(s, c).preop.answers).length, 5);
});

test('skipPreop: Emergency only, by a surgeon or anaesthetist', () => {
  const s = setup();
  const routine = book(s, { urgency: 'Urgent' });
  refused(s, () => skipPreop(s.db, SURGEON, routine.id), 'Pre-op can be skipped only for an emergency');
  const c = book(s, { urgency: 'Emergency' });
  for (const actor of [NURSE, THEATRE_NURSE, DOC]) refused(s, () => skipPreop(s.db, actor, c.id), `Not permitted: ${actor.role} cannot skipPreop`);
  skipPreop(s.db, ANAES, c.id);
  assert.deepEqual(get(s, c).preop.skipped, { at: START.toISOString(), by: { name: ANAES.name, role: 'anaesthetist' } });
  assert.equal(lastAudit(s), 'Pre-op skipped: emergency');
  assert.equal(status(s, c).readiness.preop, 'skipped');
  refused(s, () => skipPreop(s.db, SURGEON, c.id), 'Pre-op is already recorded');
});

// ---- the sign-in gate ----

test('the gate: cancelled, discharged and incomplete pre-op are refused', () => {
  const s = setup();
  const c = book(s);
  consentAll(s, c);
  refused(s, () => signInFirst(s, c), 'Complete the pre-op checklist first');
  preop(s, c);
  signInFirst(s, c);
  const d = ready(s);
  cancelCase(s.db, SURGEON, d.id, 'Theatre time ran out');
  refused(s, () => signInFirst(s, d), 'Case is cancelled');
  dischargePatient(s.db, DOC, s.pid, 'Home');
  refused(s, () => tickWho(s.db, THEATRE_NURSE, c.id, 'signIn', 'site_marked'), 'Patient is discharged');
});

for (const slot of ['surgical', 'anaesthesia', 'blood']) {
  const name = slot[0].toUpperCase() + slot.slice(1);
  const sign = s => ({ surgical, anaesthesia: x => anaesthetic(x), blood })[slot](s);

  test(`the gate: a missing, withdrawn, expired or used ${slot} consent is refused`, () => {
    const s = setup();
    s.db.state.patients.find(p => p.id === s.pid).admittedAt = later(-40 * DAY).toISOString();
    const c = ready(s, { bloodLikely: true });
    const linked = get(s, c).consents[slot];
    const record = () => s.db.state.consents.find(x => x.id === get(s, c).consents[slot]);
    get(s, c).consents[slot] = null;
    assert.equal(status(s, c).readiness[slot], 'missing');
    refused(s, () => signInFirst(s, c), `${name} consent is missing`);
    get(s, c).consents[slot] = linked;
    for (const spoil of [
      () => withdrawConsent(s.db, DOC, record().id, 'Patient withdrew'),
      () => { record().signedAt = later(-30 * DAY).toISOString(); },
      () => { record().usedBy = 'cs-other'; },
    ]) {
      spoil();
      assert.equal(status(s, c).readiness[slot], 'invalid');
      assert.equal(status(s, c).label, 'Consent pending');
      refused(s, () => signInFirst(s, c), `${name} consent is invalid`);
      link(s, c, slot, sign(s));
      assert.equal(status(s, c).readiness[slot], 'ok');
    }
    signInFirst(s, c);
  });
}

test('the gate: a linked consent for the wrong operation, side, type, kind or patient is refused', () => {
  const s = setup();
  const c = ready(s, { bloodLikely: true });
  const good = { ...get(s, c).consents };
  const wrong = [
    ['surgical', surgical(s, { procedureId: 'knee_scope' })], ['surgical', surgical(s, { side: 'Left' })],
    ['surgical', surgical(s, {}, s.other)], ['surgical', good.anaesthesia],
    ['anaesthesia', anaesthetic(s, 'Spinal')], ['anaesthesia', good.surgical],
    ['blood', good.surgical], ['blood', blood(s, { procedureId: 'lumbar_puncture' })],
  ];
  for (const [slot, id] of wrong) {
    get(s, c).consents[slot] = id;
    assert.equal(status(s, c).readiness[slot], 'invalid');
    assert.throws(() => signInFirst(s, c), /consent is invalid/);
    get(s, c).consents[slot] = good[slot];
  }
  signInFirst(s, c);
});

test('the gate: the last sign-in tick re-checks, and nothing undoes a completed sign in', () => {
  const s = setup();
  const c = ready(s);
  const items = WHO_CHECKLIST.signIn;
  for (const item of items.slice(0, -1)) tickWho(s.db, ANAES, c.id, 'signIn', item.id);
  assert.equal(lastAudit(s), 'Sign in item ticked: Inguinal hernia repair');
  const last = () => tickWho(s.db, ANAES, c.id, 'signIn', items.at(-1).id);
  const record = s.db.state.consents.find(x => x.id === c.consents.surgical);
  const signedAt = record.signedAt;
  s.db.state.consents.find(x => x.id === c.consents.surgical).usedBy = 'cs-other';
  refused(s, last, 'Surgical consent is invalid');
  Object.assign(s.db.state.consents.find(x => x.id === c.consents.surgical), { usedBy: null, signedAt });
  last();
  assert.equal(lastAudit(s), 'Sign in complete: Inguinal hernia repair');
  withdrawConsent(s.db, DOC, c.consents.surgical, 'Patient withdrew');
  assert.equal(status(s, c).label, 'Signed in');
  assert.equal(status(s, c).readiness.surgical, 'invalid');
  phase(s, c, 'timeOut');
  phase(s, c, 'signOut');
  assert.equal(consentsFor(s.db, s.pid).find(x => x.id === c.consents.surgical).usedBy, null);
  assert.equal(consentsFor(s.db, s.pid).find(x => x.id === c.consents.anaesthesia).usedBy, c.id);
});

test('a Local anaesthetic needs no anaesthesia consent', () => {
  const s = setup();
  const c = ready(s, { anaesthesiaType: 'Local', anaesthetistId: null });
  assert.equal(status(s, c).readiness.anaesthesia, 'na');
  assert.equal(status(s, c).readiness.blood, 'na');
  phase(s, c, 'signIn');
});

test('phases go in order, a phase locks and nothing is ticked twice', () => {
  const s = setup();
  const c = ready(s);
  refused(s, () => tickWho(s.db, NURSE, c.id, 'signIn', 'allergy'), 'Not permitted: nurse cannot whoChecklist');
  refused(s, () => tickWho(s.db, SURGEON, c.id, 'toString', 'allergy'), 'Unknown checklist phase');
  refused(s, () => tickWho(s.db, SURGEON, c.id, 'signIn', 'imaging'), 'Unknown checklist item');
  refused(s, () => tickWho(s.db, SURGEON, c.id, 'timeOut', 'imaging'), 'Complete sign in first');
  refused(s, () => tickWho(s.db, SURGEON, c.id, 'signOut', 'counts'), 'Complete time out first');
  signInFirst(s, c);
  refused(s, () => signInFirst(s, c), 'Already ticked');
  assert.deepEqual(get(s, c).who.signIn.ticks.confirmed_by_patient,
    { at: START.toISOString(), by: { name: THEATRE_NURSE.name, role: 'theatre_nurse' } });
  for (const item of WHO_CHECKLIST.signIn.slice(1)) tickWho(s.db, SURGEON, c.id, 'signIn', item.id);
  refused(s, () => signInFirst(s, c), 'Sign in is already complete');
  refused(s, () => tickWho(s.db, SURGEON, c.id, 'signOut', 'counts'), 'Complete time out first');
  phase(s, c, 'timeOut');
  assert.equal(lastAudit(s), 'Time out complete: Inguinal hernia repair');
  phase(s, c, 'signOut');
  assert.equal(lastAudit(s), 'Sign out complete: Inguinal hernia repair');
  assert.equal(get(s, c).who.signOut.completeAt, START.toISOString());
});

// ---- emergency consent ----

test('emergency consent: a surgical record tied to its case, signed by two doctors', () => {
  const s = setup();
  const c = book(s, { operationId: 'laparotomy', side: null, urgency: 'Emergency' });
  recordCaseEmergencyConsent(s.db, ANAES, c.id, emergencyInput({ secondDoctorId: 'sur-2' }));
  const consent = s.db.state.consents.at(-1);
  assert.equal(get(s, c).emergencyConsentId, consent.id);
  assert.deepEqual(
    [consent.kind, consent.type, consent.procedureId, consent.side, consent.forCase, consent.emergencyReason, consent.emergencyOther, consent.additional],
    ['surgical', EMERGENCY, 'laparotomy', null, c.id, 'Life-threatening emergency', null, ['Bowel resection']]);
  assert.deepEqual(consent.doctor, { id: ANAES.id, name: ANAES.name, signature: SIG });
  assert.deepEqual(consent.secondDoctor, { id: 'sur-2', name: 'Dr. Petra Sollis', signature: SIG });
  assert.equal(lastAudit(s), `Consent signed: Laparotomy (${EMERGENCY})`);
  assert.equal(consentState(s.db, consent, later(31 * DAY)), 'valid');
});

test('emergency consent refusals', () => {
  const s = setup();
  const routine = book(s, { urgency: 'Urgent' });
  const rec = (c, extra, actor = SURGEON) => () => recordCaseEmergencyConsent(s.db, actor, c.id, emergencyInput(extra));
  refused(s, rec(routine), 'Emergency consent is only for an emergency case');
  const c = book(s, { urgency: 'Emergency' });
  for (const actor of [DOC, NURSE, THEATRE_NURSE]) refused(s, rec(c, {}, actor), `Not permitted: ${actor.role} cannot emergencyCaseConsent`);
  refused(s, rec(c, { reason: 'Rush' }), 'Unknown reason');
  refused(s, rec(c, { reason: 'Other', other: ' ' }), 'Describe the emergency reason');
  for (const secondDoctorId of ['sur-1', 'nur-1', 'nope', null]) refused(s, rec(c, { secondDoctorId }), 'A second doctor must co-sign');
  refused(s, rec(c, { doctorSignature: null }), 'Invalid signature');
  refused(s, rec(c, { secondDoctorSignature: null }), 'Invalid signature');
  refused(s, rec(c, { additional: 'x' }), 'additional must be a list of text');
  rec(c, { reason: 'Other', other: 'Unconscious' })();
  assert.equal(s.db.state.consents.at(-1).emergencyOther, 'Unconscious');
  refused(s, rec(c), 'A valid consent is already linked');
  assert.throws(() => signConsent(s.db, SURGEON, s.pid, form({ kind: 'surgical', type: EMERGENCY, procedureId: 'hernia', side: 'Right', additional: [] })),
    { message: 'Emergency consent is recorded from the theatre case' });
});

test('emergency consent covers surgical and anaesthesia; blood only when life-threatening', () => {
  const s = setup();
  const c = book(s, { urgency: 'Emergency', bloodLikely: true });
  skipPreop(s.db, SURGEON, c.id);
  const rec = extra => recordCaseEmergencyConsent(s.db, SURGEON, c.id, emergencyInput(extra));
  rec({ reason: 'Patient lacks capacity and no decision-maker available' });
  assert.deepEqual(status(s, c).readiness, { surgical: 'ok', anaesthesia: 'ok', blood: 'missing', preop: 'skipped' });
  refused(s, () => signInFirst(s, c), 'Blood consent is missing');
  rec();
  assert.equal(status(s, c).readiness.blood, 'ok');
  assert.equal(status(s, c).label, 'Ready for theatre');
  const [first, second] = consentsFor(s.db, s.pid);
  assert.equal(consentState(s.db, first, s.db.now()), 'expired');
  assert.equal(consentState(s.db, second, s.db.now()), 'valid');
  phase(s, c, 'signIn');
  phase(s, c, 'timeOut');
  phase(s, c, 'signOut');
  assert.equal(consentsFor(s.db, s.pid)[1].usedBy, c.id);
  assert.equal(status(s, c).readiness.blood, 'ok');
});

test('blood under a non-life-threatening emergency consent takes a transfusion consent', () => {
  const s = setup();
  const c = book(s, { urgency: 'Emergency', bloodLikely: true });
  skipPreop(s.db, SURGEON, c.id);
  recordCaseEmergencyConsent(s.db, SURGEON, c.id, emergencyInput({ reason: 'Other', other: 'Unconscious' }));
  link(s, c, 'blood', blood(s));
  signInFirst(s, c);
});

test('an emergency consent does not work on a non-Emergency case, another case, or after withdrawal', () => {
  const s = setup();
  const c = book(s, { urgency: 'Emergency' });
  const d = book(s, { urgency: 'Emergency' });
  recordCaseEmergencyConsent(s.db, SURGEON, c.id, emergencyInput());
  const id = get(s, c).emergencyConsentId;
  skipPreop(s.db, SURGEON, c.id);
  skipPreop(s.db, SURGEON, d.id);
  refused(s, () => link(s, d, 'surgical', id), 'Consent does not match this case');
  get(s, d).emergencyConsentId = id;
  assert.throws(() => signInFirst(s, d), /consent is invalid/);
  get(s, c).preop.completeAt = START.toISOString();
  get(s, c).urgency = 'Urgent';
  assert.throws(() => signInFirst(s, c), /consent is invalid/);
  get(s, c).urgency = 'Emergency';
  withdrawConsent(s.db, DOC, id, 'Patient withdrew');
  refused(s, () => signInFirst(s, c), 'Surgical consent is invalid');
});

test('a skipped pre-op does not count once the case is not an Emergency', () => {
  const s = setup();
  const c = book(s, { urgency: 'Emergency' });
  consentAll(s, c);
  skipPreop(s.db, SURGEON, c.id);
  get(s, c).urgency = 'Elective';
  refused(s, () => signInFirst(s, c), 'Complete the pre-op checklist first');
});

// ---- consent use and cancelling ----

test('sign out marks every linked consent used by the case', () => {
  const s = setup();
  const c = ready(s, { bloodLikely: true });
  phase(s, c, 'signIn');
  phase(s, c, 'timeOut');
  assert.ok(consentsFor(s.db, s.pid).every(x => !x.usedBy));
  phase(s, c, 'signOut');
  assert.deepEqual(consentsFor(s.db, s.pid).map(x => [x.usedBy, x.usedAt]), Array(3).fill([c.id, START.toISOString()]));
  assert.deepEqual(status(s, c).readiness, { surgical: 'ok', anaesthesia: 'ok', blood: 'ok', preop: 'ok' });
});

test('abandoned before start: sign out marks only the anaesthesia consent used', () => {
  const s = setup();
  const c = ready(s, { bloodLikely: true });
  phase(s, c, 'signIn');
  phase(s, c, 'timeOut');
  get(s, c).note = { operationPerformed: 'Abandoned before start' };
  phase(s, c, 'signOut');
  assert.deepEqual(consentsFor(s.db, s.pid).map(x => x.usedBy), [null, c.id, null]);
  assert.deepEqual(status(s, c).readiness, { surgical: 'ok', anaesthesia: 'ok', blood: 'ok', preop: 'ok' });
  s.setNow(later(31 * DAY));
  assert.deepEqual(status(s, c).readiness, { surgical: 'ok', anaesthesia: 'ok', blood: 'ok', preop: 'ok' });
});

for (const [reason, withdrawal] of [['Patient declined', 'Patient withdrew'], ['Entered in error', 'Entered in error']]) {
  test(`cancel "${reason}" withdraws the linked unused consents`, () => {
    const s = setup();
    const c = book(s, { bloodLikely: true });
    consentAll(s, c);
    const spare = surgical(s);
    cancelCase(s.db, SURGEON, c.id, reason);
    const all = consentsFor(s.db, s.pid);
    assert.deepEqual(all.filter(x => x.id !== spare).map(x => x.withdrawn?.reason), Array(3).fill(withdrawal));
    assert.equal(all.find(x => x.id === spare).withdrawn, null);
    assert.deepEqual(s.db.state.audit.slice(-4).map(a => a.summary),
      [`Case cancelled: ${reason}`, ...Array(3).fill(`Consent withdrawn: ${withdrawal}`)]);
    assert.deepEqual(get(s, c).cancelled, { at: START.toISOString(), by: { name: SURGEON.name, role: 'surgeon' }, reason });
  });
}

test('cancelling keeps a consent that another open case links', () => {
  const s = setup();
  const a = book(s, { bloodLikely: true });
  consentAll(s, a);
  const b = book(s, { bloodLikely: true });
  link(s, b, 'surgical', get(s, a).consents.surgical);
  link(s, b, 'blood', get(s, a).consents.blood);
  cancelCase(s.db, SURGEON, a.id, 'Entered in error');
  const withdrawn = () => consentsFor(s.db, s.pid).map(x => !!x.withdrawn);
  assert.deepEqual(withdrawn(), [false, true, false]);
  cancelCase(s.db, SURGEON, b.id, 'Entered in error');
  assert.deepEqual(withdrawn(), [true, true, true]);
});

test('a finished or cancelled case does not protect a consent from withdrawal', () => {
  const s = setup();
  const a = book(s);
  consentAll(s, a);
  const { surgical: id } = get(s, a).consents;
  const done = book(s);
  link(s, done, 'surgical', id);
  get(s, done).who.signOut.completeAt = START.toISOString();
  const gone = book(s);
  link(s, gone, 'surgical', id);
  cancelCase(s.db, SURGEON, gone.id, 'Patient unfit');
  cancelCase(s.db, SURGEON, a.id, 'Patient declined');
  assert.ok(consentsFor(s.db, s.pid)[0].withdrawn);
});

test('an emergency consent linked by another open case is kept', () => {
  const s = setup();
  const e = book(s, { urgency: 'Emergency' });
  recordCaseEmergencyConsent(s.db, SURGEON, e.id, emergencyInput());
  const b = book(s);
  get(s, b).emergencyConsentId = get(s, e).emergencyConsentId;
  cancelCase(s.db, SURGEON, b.id, 'Entered in error');
  assert.equal(consentsFor(s.db, s.pid)[0].withdrawn, null);
});

test('moving to another date resets pre-op and sign-in ticks; to another theatre only the ticks', () => {
  const s = setup();
  const c = ready(s);
  signInFirst(s, c);
  const before = structuredClone(get(s, c).preop);
  moveCase(s.db, SURGEON, c.id, { theatreId: 'or2', date: TODAY });
  assert.deepEqual(get(s, c).preop, before);
  assert.deepEqual(get(s, c).who.signIn, { ticks: {}, completeAt: null });
  signInFirst(s, c);
  moveCase(s.db, SURGEON, c.id, { theatreId: 'or2', date: TOMORROW });
  assert.deepEqual(get(s, c).preop, { answers: {}, lastFood: null, lastFluid: null, completeAt: null, skipped: null });
  assert.deepEqual(get(s, c).who.signIn, { ticks: {}, completeAt: null });
  assert.equal(status(s, c).label, 'Pre-op pending');
});

test('other cancel reasons leave the consents; a cancelled emergency consent expires', () => {
  const s = setup();
  const c = book(s);
  consentAll(s, c);
  const e = book(s, { urgency: 'Emergency' });
  recordCaseEmergencyConsent(s.db, SURGEON, e.id, emergencyInput());
  refused(s, () => cancelCase(s.db, ANAES, c.id, CANCEL_REASONS[0]), 'Not permitted: anaesthetist cannot bookCase');
  refused(s, () => cancelCase(s.db, SURGEON, c.id, 'Bored'), 'Unknown reason');
  cancelCase(s.db, SURGEON, c.id, 'Theatre time ran out');
  cancelCase(s.db, SURGEON, e.id, 'No consent');
  assert.deepEqual(consentsFor(s.db, s.pid).map(x => consentState(s.db, x, s.db.now())), ['valid', 'valid', 'expired']);
  refused(s, () => cancelCase(s.db, SURGEON, c.id, 'No consent'), 'Case is cancelled');
  refused(s, () => moveCase(s.db, SURGEON, c.id, { theatreId: 'or2', date: TODAY }), 'Case is cancelled');
  refused(s, () => answerPreop(s.db, NURSE, c.id, 'identity', 'Yes'), 'Case is cancelled');
  const spare = surgical(s);
  refused(s, () => link(s, c, 'surgical', spare), 'Case is cancelled');
});

// ---- status ----

test('caseStatus labels through a full flow', () => {
  const s = setup();
  const c = book(s, { bloodLikely: true });
  const label = () => status(s, c).label;
  assert.deepEqual(status(s, c), { label: 'Consent pending', readiness: { surgical: 'missing', anaesthesia: 'missing', blood: 'missing', preop: 'pending' } });
  consentAll(s, c);
  assert.equal(label(), 'Pre-op pending');
  preop(s, c);
  assert.equal(label(), 'Ready for theatre');
  phase(s, c, 'signIn');
  assert.equal(label(), 'Signed in');
  phase(s, c, 'timeOut');
  assert.equal(label(), 'Operation in progress');
  phase(s, c, 'signOut');
  assert.equal(label(), 'Sign out done');
  get(s, c).recovery = { arrivedAt: START.toISOString() };
  assert.equal(label(), 'In recovery');
  get(s, c).recovery.dischargedAt = START.toISOString();
  assert.equal(label(), 'Done');
  get(s, c).note = { operationPerformed: 'Abandoned before start' };
  assert.equal(label(), 'Done — abandoned');
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.equal(label(), 'Done — abandoned');
  get(s, c).cancelled = {};
  assert.equal(label(), 'Cancelled');
});

test('discharge: an open case is "Not done — discharged" and read-only', () => {
  const s = setup();
  const c = book(s, { urgency: 'Emergency' });
  consentAll(s, c);
  const consent = get(s, c).consents.surgical;
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.equal(status(s, c).label, 'Not done — discharged');
  assert.equal(status(s, c).readiness.surgical, 'invalid');
  for (const write of [
    () => moveCase(s.db, SURGEON, c.id, { theatreId: 'or2', date: TODAY }),
    () => reorderCase(s.db, SURGEON, c.id, 'up'),
    () => cancelCase(s.db, SURGEON, c.id, 'No consent'),
    () => link(s, c, 'surgical', consent),
    () => recordCaseEmergencyConsent(s.db, SURGEON, c.id, emergencyInput()),
    () => answerPreop(s.db, NURSE, c.id, 'identity', 'Yes'),
    () => setFastingTimes(s.db, NURSE, c.id, { lastFood: START.toISOString(), lastFluid: START.toISOString() }),
    () => skipPreop(s.db, SURGEON, c.id),
    () => signInFirst(s, c),
  ]) refused(s, write, 'Patient is discharged');
});

test('a blank estimated length is refused, not replaced by the catalogue value', () => {
  const s = setup();
  assert.throws(() => book(s, { minutes: null }), /Minutes must be a whole number/);
  assert.equal(s.db.state.cases.length, 0);
});

test('isInTheatre: from sign in to discharge from recovery, never once cancelled or the patient has left', () => {
  const s = setup();
  const c = book(s);
  const inTheatre = () => isInTheatre(s.db, get(s, c));
  assert.equal(inTheatre(), false, 'booked');
  get(s, c).who.signIn.completeAt = START.toISOString();
  assert.equal(inTheatre(), true, 'signed in');
  get(s, c).recovery = { arrivedAt: START.toISOString(), dischargedAt: null };
  assert.equal(inTheatre(), true, 'in recovery');
  get(s, c).recovery.dischargedAt = START.toISOString();
  assert.equal(inTheatre(), false, 'out of recovery');
  get(s, c).recovery = null;
  get(s, c).cancelled = { at: START.toISOString() };
  assert.equal(inTheatre(), false, 'cancelled');
  get(s, c).cancelled = null;
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.equal(inTheatre(), false, 'patient discharged');
});

// ---- final review fixes ----

for (const [performed, label] of [['hernia', 'Done'], ['Abandoned before start', 'Done — abandoned']]) {
  test(`a signed-out case on a discharged patient is "${label}", with recovery open or not started`, () => {
    for (const arrived of [true, false]) {
      const s = setup();
      const c = ready(s);
      phase(s, c, 'signIn');
      phase(s, c, 'timeOut');
      const t = START.toISOString();
      recordOperationNote(s.db, SURGEON, c.id, {
        operationPerformed: performed, anaesthetistId: 'ana-1', specimens: false, bloodLoss: 0, complications: ['None'],
        times: { intoTheatre: t, anaesthesiaStart: t, knifeToSkin: t, closure: t, outOfTheatre: t },
        additional: { choice: 'None' },
      });
      phase(s, c, 'signOut');
      if (arrived) arriveRecovery(s.db, THEATRE_NURSE, c.id, t);
      dischargePatient(s.db, DOC, s.pid, 'Home');
      assert.equal(status(s, c).label, label);
    }
  });
}

test('no time out once the operation is noted as abandoned before start', () => {
  const s = setup();
  const c = ready(s);
  phase(s, c, 'signIn');
  tickWho(s.db, THEATRE_NURSE, c.id, 'timeOut', WHO_CHECKLIST.timeOut[0].id);
  const t = START.toISOString();
  recordOperationNote(s.db, SURGEON, c.id, {
    operationPerformed: 'Abandoned before start', anaesthetistId: 'ana-1', specimens: false, bloodLoss: 0, complications: ['None'],
    times: { intoTheatre: t, anaesthesiaStart: t, outOfTheatre: t }, additional: { choice: 'None' },
  });
  refused(s, () => tickWho(s.db, THEATRE_NURSE, c.id, 'timeOut', WHO_CHECKLIST.timeOut[1].id),
    'Operation abandoned before start');
  refused(s, () => logSpecimen(s.db, THEATRE_NURSE, { kind: 'case', id: c.id }, {
    site: 'Appendix', description: 'x', container: 'Formalin', pots: 1, frozen: false, takenAt: t,
  }), 'Complete time out first');
});

const transfusion = (s, extra) => planProcedure(s.db, DOC, s.pid,
  { procedureId: 'transfusion', urgency: 'Elective', indication: 'Anaemia', ...extra });

test('one transfusion consent is not relied on by an open case and an open procedure at once', () => {
  const s = setup();
  const c = book(s, { bloodLikely: true });
  const p = transfusion(s);
  const id = blood(s);
  link(s, c, 'blood', id);
  assert.deepEqual(linkableConsents(s.db, p, s.db.now()), []);
  refused(s, () => linkConsent(s.db, DOC, p.id, id), 'Consent is in use by a theatre case');
  cancelCase(s.db, SURGEON, c.id, 'Theatre time ran out');
  linkConsent(s.db, DOC, p.id, id);

  const next = book(s, { bloodLikely: true });
  assert.deepEqual(linkableCaseConsents(s.db, get(s, next), 'blood', s.db.now()), []);
  refused(s, () => link(s, next, 'blood', id), 'Consent is in use by a bedside procedure');
  abandonProcedure(s.db, DOC, p.id, 'Unable to complete');
  link(s, next, 'blood', id);
});

// Both linked, as data saved before the rule could be.
function sharedBlood(s) {
  const c = book(s, { bloodLikely: true });
  const p = transfusion(s);
  const id = blood(s);
  link(s, c, 'blood', id);
  s.db.state.procedures.find(x => x.id === p.id).consentId = id;
  return { c, p, id };
}
const withdrawnState = (s, id) => s.db.state.consents.find(x => x.id === id).withdrawn;

test('cancelling a case keeps a consent an open procedure relies on', () => {
  const s = setup();
  const { c, id } = sharedBlood(s);
  cancelCase(s.db, SURGEON, c.id, 'Patient declined');
  assert.equal(withdrawnState(s, id), null);
});

test('abandoning a procedure keeps a consent an open case or procedure relies on', () => {
  const s = setup();
  const { c, p, id } = sharedBlood(s);
  abandonProcedure(s.db, DOC, p.id, 'Patient declined');
  assert.equal(withdrawnState(s, id), null);
  cancelCase(s.db, SURGEON, c.id, 'Patient declined');
  assert.equal(withdrawnState(s, id).reason, 'Patient withdrew');

  const [one, two] = [transfusion(s), transfusion(s)];
  const next = blood(s);
  linkConsent(s.db, DOC, one.id, next);
  linkConsent(s.db, DOC, two.id, next);
  abandonProcedure(s.db, DOC, one.id, 'Entered in error');
  assert.equal(withdrawnState(s, next), null);
});

test('an emergency case consent expires once its case is signed out', () => {
  const s = setup();
  const c = book(s, { urgency: 'Emergency', operationId: 'laparotomy', side: null, bloodLikely: false });
  recordCaseEmergencyConsent(s.db, SURGEON, c.id, emergencyInput());
  skipPreop(s.db, SURGEON, c.id);
  phase(s, c, 'signIn');
  phase(s, c, 'timeOut');
  const t = START.toISOString();
  recordOperationNote(s.db, SURGEON, c.id, {
    operationPerformed: 'Abandoned before start', anaesthetistId: 'ana-1', specimens: false, bloodLoss: 0, complications: ['None'],
    times: { intoTheatre: t, anaesthesiaStart: t, outOfTheatre: t }, additional: { choice: 'None' },
  });
  phase(s, c, 'signOut');
  const consent = () => s.db.state.consents.find(x => x.id === get(s, c).emergencyConsentId);
  // Abandoned before start, so sign out did not use it.
  assert.equal(consent().usedBy, null);
  assert.equal(consentState(s.db, consent(), s.db.now()), 'expired');
});

test('a signed-out case still shows what its emergency consent listed', () => {
  const s = setup();
  const c = book(s, { urgency: 'Emergency', operationId: 'laparotomy', side: null, bloodLikely: false });
  recordCaseEmergencyConsent(s.db, SURGEON, c.id, emergencyInput());
  skipPreop(s.db, SURGEON, c.id);
  phase(s, c, 'signIn');
  phase(s, c, 'timeOut');
  phase(s, c, 'signOut');
  assert.deepEqual(consentedAdditional(s.db, get(s, c)), ['Bowel resection']);
});

test('sign in only on or after the date of the case', () => {
  const s = setup();
  const c = ready(s, { date: TOMORROW });
  refused(s, () => signInFirst(s, c), 'Case is booked for a later date');
  s.setNow(new Date(2026, 11, 21, 0, 1));
  signInFirst(s, c);
  const late = ready(s, { date: TOMORROW });
  s.setNow(new Date(2026, 11, 22, 8, 0));
  signInFirst(s, late);
});

test('a list on a past date is not reordered', () => {
  const s = setup();
  book(s);
  const b = book(s);
  s.setNow(new Date(2026, 11, 21, 8, 0));
  refused(s, () => reorderCase(s.db, SURGEON, b.id, 'up'), 'List is in the past');
});
