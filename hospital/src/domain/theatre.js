// Theatre cases: the daily lists, consent, the pre-op checklist and the WHO surgical safety checklist. The
// sign-in gate is enforced here: no sign-in item can be ticked without a finished pre-op and valid consent.
import { assertCan, can, isDoctor } from '../roles.js';
import { CONSENT_TYPES, EMERGENCY_REASONS } from '../data/procedures.js';
import {
  THEATRES, operationInfo, ANAESTHESIA_TYPES, CASE_URGENCY, PREOP_CHECKLIST, WHO_CHECKLIST, CANCEL_REASONS,
  ABANDONED_BEFORE_START, CASE_MAX_DAYS, LIST_START,
} from '../data/theatre.js';
import { dayKey, parseLocalDate } from '../time.js';
import { getPatient, guardActive } from './patients.js';
import { findStaff } from './staff.js';
import { allLabelled, sendSpecimens } from './histology.js';
import {
  addConsent, cleanSignature, consentKind, consentState, consentSummary, openCaseRelies, openProcedureRelies, sideFor,
  useConsent,
} from './consent.js';

const EMERGENCY_CONSENT = CONSENT_TYPES[3];
const [LIFE_THREATENING] = EMERGENCY_REASONS;
const SLOTS = {
  surgical: { permission: 'surgicalConsent', label: 'Surgical' },
  anaesthesia: { permission: 'anaesthesiaConsent', label: 'Anaesthesia' },
  blood: { permission: 'consent', label: 'Blood' },
};
const PHASES = { signIn: 'Sign in', timeOut: 'Time out', signOut: 'Sign out' };
// The consent withdrawal that goes with a cancel reason; other reasons leave the consents as they are.
const WITHDRAWN_ON_CANCEL = { 'Patient declined': 'Patient withdrew', 'Entered in error': 'Entered in error' };

const text = value => String(value ?? '').trim();
export const who = actor => ({ name: actor.name, role: actor.role });
const find = (st, id) => st.cases.find(c => c.id === id);
const recordById = (db, id) => structuredClone(find(db.state, id));
const findConsent = (db, id) => db.state.consents.find(c => c.id === id);
export const operationName = c => operationInfo(c.operationId).name;
const signedIn = c => !!c.who.signIn.completeAt;
const finished = c => !!c.who.signOut.completeAt;
const links = (c, consentId) => [...Object.values(c.consents), c.emergencyConsentId].includes(consentId);
const freshPhase = () => ({ ticks: {}, completeAt: null });
const freshPreop = () => ({ answers: {}, lastFood: null, lastFluid: null, completeAt: null, skipped: null });

// For an action open to whoever holds one of `permissions`.
function assertCanAny(actor, permissions, action) {
  if (!permissions.some(p => can(actor?.role, p))) throw new Error(`Not permitted: ${actor?.role} cannot ${action}`);
}

// The case a write is about to change: it exists, its patient is admitted and it is not cancelled.
export function openCase(db, caseId) {
  const c = find(db.state, caseId);
  if (!c) throw new Error('Unknown case');
  guardActive(getPatient(db, c.patientId));
  if (c.cancelled) throw new Error('Case is cancelled');
  return c;
}

function assertNotSignedIn(c) {
  if (signedIn(c)) throw new Error('Case is already signed in');
}

// ---- lists ----

const listOf = (st, theatreId, date) =>
  st.cases.filter(c => c.theatreId === theatreId && c.date === date).sort((a, b) => a.position - b.position);

const renumber = list => list.forEach((c, i) => { c.position = i + 1; });

// Puts `record` on its list, an Emergency at the top when `top`, otherwise at the end. Must run inside a commit.
function place(st, record, top) {
  const list = listOf(st, record.theatreId, record.date).filter(c => c.id !== record.id);
  list[top ? 'unshift' : 'push'](record);
  renumber(list);
}

function checkList(db, { theatreId, date }) {
  if (!THEATRES.some(t => t.id === theatreId)) throw new Error('Unknown theatre');
  const now = db.now();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const last = new Date(now.getFullYear(), now.getMonth(), now.getDate() + CASE_MAX_DAYS);
  const day = parseLocalDate(date);
  if (!day || day < today || day > last) throw new Error(`Choose a date from today to ${CASE_MAX_DAYS} days ahead`);
}

function staffWithRole(db, id, role, message) {
  if (findStaff(db, id)?.role !== role) throw new Error(message);
  return id;
}

export function bookCase(db, actor, patientId, input) {
  assertCan(actor, 'bookCase');
  guardActive(getPatient(db, patientId));
  const operation = operationInfo(input.operationId);
  const side = sideFor(operation, input.side);
  const { urgency, theatreId, date, anaesthesiaType } = input;
  if (!CASE_URGENCY.includes(urgency)) throw new Error('Unknown urgency');
  checkList(db, input);
  if (!ANAESTHESIA_TYPES.includes(anaesthesiaType)) throw new Error('Unknown anaesthesia type');
  const bloodLikely = input.bloodLikely ?? operation.bloodLikely;
  if (typeof bloodLikely !== 'boolean') throw new Error('Say whether blood is likely');
  // Left out means the catalogue length; a blank box (null) is refused.
  const minutes = input.minutes === undefined ? operation.minutes : input.minutes;
  if (!Number.isInteger(minutes) || minutes < 1) throw new Error('Minutes must be a whole number, 1 or more');
  const indication = text(input.indication);
  if (!indication) throw new Error('Indication is required');
  const surgeonId = staffWithRole(db, input.surgeonId, 'surgeon', 'Choose a surgeon');
  const anaesthetistId = !input.anaesthetistId && anaesthesiaType === 'Local' ? null
    : staffWithRole(db, input.anaesthetistId, 'anaesthetist', 'Choose an anaesthetist');

  const id = db.commit(actor, 'case-booked', patientId, `Case booked: ${operation.name}`, st => {
    const record = {
      id: db.id('cs'), patientId, operationId: operation.id, side, urgency, theatreId, date, position: 0,
      anaesthesiaType, bloodLikely, minutes, indication, surgeonId, anaesthetistId,
      bookedAt: db.now().toISOString(), bookedBy: who(actor),
      consents: { surgical: null, anaesthesia: null, blood: null }, emergencyConsentId: null,
      preop: freshPreop(),
      who: { signIn: freshPhase(), timeOut: freshPhase(), signOut: freshPhase() },
      note: null, recovery: null, cancelled: null,
    };
    st.cases.push(record);
    place(st, record, urgency === 'Emergency');
    return record.id;
  });
  return recordById(db, id);
}

// To the end of another list: another theatre, another date or both. Sign-in ticks are started again, and on
// another date the pre-op checklist is too.
export function moveCase(db, actor, caseId, { theatreId, date }) {
  assertCan(actor, 'bookCase');
  const c = openCase(db, caseId);
  assertNotSignedIn(c);
  checkList(db, { theatreId, date });
  if (c.theatreId === theatreId && c.date === date) throw new Error('Case is already on that list');
  db.commit(actor, 'case-moved', c.patientId, 'Case moved', st => {
    const record = find(st, caseId);
    const from = listOf(st, record.theatreId, record.date).filter(x => x.id !== caseId);
    if (record.date !== date) record.preop = freshPreop();
    record.who.signIn = freshPhase();
    Object.assign(record, { theatreId, date });
    renumber(from);
    place(st, record, false);
  });
  return recordById(db, caseId);
}

// Swaps the case with the one before or after it, stepping over cancelled cases.
export function reorderCase(db, actor, caseId, direction) {
  assertCan(actor, 'bookCase');
  const c = openCase(db, caseId);
  assertNotSignedIn(c);
  if (c.date < dayKey(db.now())) throw new Error('List is in the past');
  if (direction !== 'up' && direction !== 'down') throw new Error('Unknown direction');
  const list = listOf(db.state, c.theatreId, c.date).filter(x => !x.cancelled);
  const other = list[list.findIndex(x => x.id === caseId) + (direction === 'up' ? -1 : 1)];
  if (!other) throw new Error('Cannot move further');
  assertNotSignedIn(other);
  db.commit(actor, 'case-reordered', c.patientId, 'Case reordered', st => {
    const [a, b] = [find(st, caseId), find(st, other.id)];
    [a.position, b.position] = [b.position, a.position];
  });
  return recordById(db, caseId);
}

export function cancelCase(db, actor, caseId, reason) {
  assertCan(actor, 'bookCase');
  const c = openCase(db, caseId);
  assertNotSignedIn(c);
  if (!CANCEL_REASONS.includes(reason)) throw new Error('Unknown reason');
  const withdrawal = WITHDRAWN_ON_CANCEL[reason];
  db.commit(actor, 'case-cancelled', c.patientId, `Case cancelled: ${reason}`, (st, afterLog) => {
    const at = db.now().toISOString();
    const record = find(st, caseId);
    record.cancelled = { at, by: who(actor), reason };
    if (!withdrawal) return;
    for (const id of new Set([...Object.values(record.consents), record.emergencyConsentId])) {
      const consent = st.consents.find(x => x.id === id);
      if (!consent || consent.usedBy || consent.withdrawn) continue;
      // Another case, or a bedside procedure, is still relying on it.
      if (openCaseRelies(st, id, caseId) || openProcedureRelies(st, id)) continue;
      consent.withdrawn = { at, by: who(actor), reason: withdrawal };
      afterLog(() => db.log(actor, 'consent-withdrawn', record.patientId, `Consent withdrawn: ${withdrawal}`));
    }
  });
  return recordById(db, caseId);
}

// Cancelled cases included, in list order.
export function casesOn(db, theatreId, date) {
  return structuredClone(listOf(db.state, theatreId, date));
}

// In the order booked.
export function casesFor(db, patientId) {
  return structuredClone(db.state.cases.filter(c => c.patientId === patientId));
}

// The estimated start of each case of one list, in the order given. A cancelled case takes no time.
export function listStartTimes(cases) {
  const [hours, mins] = LIST_START.split(':').map(Number);
  const two = n => String(n).padStart(2, '0');
  let at = hours * 60 + mins;
  return cases.map(c => {
    const start = `${two(Math.floor(at / 60) % 24)}:${two(at % 60)}`;
    if (!c.cancelled) at += c.minutes;
    return start;
  });
}

// Signed in and not yet out of recovery. A patient who has left hospital is no longer in theatre.
export function isInTheatre(db, c) {
  return !c.cancelled && signedIn(c) && !c.recovery?.dischargedAt && !getPatient(db, c.patientId).dischargedAt;
}

// ---- consent ----

export function requiredConsents(c) {
  return ['surgical', ...(c.anaesthesiaType === 'Local' ? [] : ['anaesthesia']), ...(c.bloodLikely ? ['blood'] : [])];
}

const covers = {
  surgical: (c, consent) => consentKind(consent) === 'surgical' && consent.procedureId === c.operationId && consent.side === c.side,
  anaesthesia: (c, consent) => consentKind(consent) === 'anaesthesia' && consent.anaesthesiaType === c.anaesthesiaType,
  blood: (c, consent) => consentKind(consent) === 'procedure' && consent.procedureId === 'transfusion',
};

// One consent cannot sign in two cases: whether another case holds it between sign in and sign out.
const inUseElsewhere = (db, c, consentId) =>
  db.state.cases.some(x => x.id !== c.id && signedIn(x) && !finished(x) && links(x, consentId));

// Why `consent` does not fill the case's `slot` at `now`, or null when it does. A consent this case has used
// still fills it. Emergency consent is never linked to a slot: it stands in through `emergencyConsentId`.
function consentProblem(db, c, slot, consent, now) {
  if (!consent) return 'Unknown consent';
  if (consent.patientId !== c.patientId || consent.type === EMERGENCY_CONSENT || !covers[slot](c, consent)) {
    return 'Consent does not match this case';
  }
  const state = consentState(db, consent, now);
  if (state !== 'valid' && !(state === 'used' && consent.usedBy === c.id)) return `Consent is ${state}`;
  if (inUseElsewhere(db, c, consent.id)) return 'Consent is in use by another case';
  return openProcedureRelies(db.state, consent.id) ? 'Consent is in use by a bedside procedure' : null;
}

// Whether the case's emergency consent stands in for `slot` at `now`.
function emergencyCovers(db, c, slot, now) {
  const consent = c.urgency === 'Emergency' && c.emergencyConsentId ? findConsent(db, c.emergencyConsentId) : null;
  if (!consent || consent.forCase !== c.id || consent.patientId !== c.patientId || consent.type !== EMERGENCY_CONSENT
    || !covers.surgical(c, consent)) return false;
  if (slot === 'blood' && consent.emergencyReason !== LIFE_THREATENING) return false;
  const state = consentState(db, consent, now);
  return state === 'valid' || (state === 'used' && consent.usedBy === c.id);
}

// 'ok' | 'missing' | 'invalid' | 'na'
function slotReadiness(db, c, slot, now) {
  if (!requiredConsents(c).includes(slot)) return 'na';
  // Every consent was checked at sign in; a finished case is not judged again.
  if (finished(c)) return 'ok';
  const linked = c.consents[slot];
  if (linked && !consentProblem(db, c, slot, findConsent(db, linked), now)) return 'ok';
  if (emergencyCovers(db, c, slot, now)) return 'ok';
  // An emergency consent that no longer serves counts as linked, for what it could have covered.
  const emergency = slot !== 'blood' && c.emergencyConsentId;
  return linked || emergency ? 'invalid' : 'missing';
}

const consentsReady = (db, c, now) => requiredConsents(c).every(slot => slotReadiness(db, c, slot, now) === 'ok');

// The consents that could be linked to the case's `slot` now, oldest first.
export function linkableCaseConsents(db, c, slot, now) {
  if (!requiredConsents(c).includes(slot)) return [];
  return structuredClone(db.state.consents.filter(x => x.id !== c.consents[slot] && !consentProblem(db, c, slot, x, now)));
}

export function linkCaseConsent(db, actor, caseId, slot, consentId) {
  if (!Object.hasOwn(SLOTS, slot)) throw new Error('Unknown consent slot');
  assertCan(actor, SLOTS[slot].permission);
  const c = openCase(db, caseId);
  assertNotSignedIn(c);
  if (!requiredConsents(c).includes(slot)) throw new Error('This consent is not needed');
  const problem = consentProblem(db, c, slot, findConsent(db, consentId), db.now());
  if (problem) throw new Error(problem);
  if (c.consents[slot] === consentId) throw new Error('Consent already linked');
  db.commit(actor, 'consent-linked', c.patientId, `Consent linked: ${operationName(c)}`, st => {
    const record = find(st, caseId);
    record.consents[slot] = consentId;
    // A change of consent starts sign in again.
    record.who.signIn = freshPhase();
  });
  return recordById(db, caseId);
}

// Two doctors sign instead of the patient. Creates the consent and links it in one commit.
export function recordCaseEmergencyConsent(db, actor, caseId, input) {
  assertCanAny(actor, ['surgicalConsent', 'anaesthesiaConsent'], 'emergencyCaseConsent');
  const c = openCase(db, caseId);
  assertNotSignedIn(c);
  if (c.urgency !== 'Emergency') throw new Error('Emergency consent is only for an emergency case');
  if (consentsReady(db, c, db.now())) throw new Error('A valid consent is already linked');
  const { reason, secondDoctorId, additional } = input;
  if (!EMERGENCY_REASONS.includes(reason)) throw new Error('Unknown reason');
  const other = reason === 'Other' ? text(input.other) : null;
  if (other === '') throw new Error('Describe the emergency reason');
  const second = findStaff(db, secondDoctorId);
  if (!isDoctor(second) || second.id === actor.id) throw new Error('A second doctor must co-sign');
  if (!Array.isArray(additional) || !additional.every(v => typeof v === 'string')) throw new Error('additional must be a list of text');
  const operation = operationInfo(c.operationId);
  const fields = {
    patientId: c.patientId,
    kind: 'surgical',
    procedureId: operation.id,
    side: c.side,
    additional: additional.map(text).filter(Boolean),
    type: EMERGENCY_CONSENT,
    capacity: null,
    risks: [...operation.risks],
    benefits: [...operation.benefits],
    alternatives: [...operation.alternatives],
    decisionMaker: null,
    interpreter: null,
    unableToSign: false,
    consenter: null,
    witness: null,
    doctor: { id: actor.id, name: actor.name, signature: cleanSignature(input.doctorSignature) },
    secondDoctor: { id: second.id, name: second.name, signature: cleanSignature(input.secondDoctorSignature) },
    emergencyReason: reason,
    emergencyOther: other,
    forCase: c.id,
  };
  db.commit(actor, 'consent-signed', c.patientId, consentSummary(operation, EMERGENCY_CONSENT), st => {
    const record = find(st, caseId);
    record.emergencyConsentId = addConsent(db, st, fields).id;
    record.who.signIn = freshPhase();
  });
  return recordById(db, caseId);
}

// ---- pre-op ----

// 'ok' | 'skipped' | 'pending'. A skip counts only while the case is an Emergency.
function preopState(c) {
  if (c.preop.completeAt) return 'ok';
  return c.preop.skipped && c.urgency === 'Emergency' ? 'skipped' : 'pending';
}

function openPreop(db, caseId) {
  const c = openCase(db, caseId);
  if (c.preop.completeAt || c.preop.skipped) throw new Error('Pre-op is already recorded');
  return c;
}

// Whether a pre-op item cannot be answered N/A for this case.
export const preopMustBeYes = (c, item) => item.mustYes
  || (item.mustYesIf === 'sides' && operationInfo(c.operationId).sides)
  || (item.mustYesIf === 'bloodLikely' && c.bloodLikely);

export function answerPreop(db, actor, caseId, itemId, value) {
  assertCan(actor, 'preop');
  const c = openPreop(db, caseId);
  const item = PREOP_CHECKLIST.find(i => i.id === itemId);
  if (!item) throw new Error('Unknown pre-op item');
  if (value !== 'Yes' && value !== 'N/A') throw new Error('Answer Yes or N/A');
  if (value === 'N/A' && preopMustBeYes(c, item)) throw new Error('This item must be Yes');
  if (item.fastingTimes && !(c.preop.lastFood && c.preop.lastFluid)) throw new Error('Record the fasting times first');
  if (itemId === 'consent' && !consentsReady(db, c, db.now())) throw new Error('Every required consent must be linked and valid');
  const complete = PREOP_CHECKLIST.every(i => i.id === itemId || Object.hasOwn(c.preop.answers, i.id));
  const summary = `Pre-op checklist ${complete ? 'complete' : 'item answered'}: ${operationName(c)}`;
  db.commit(actor, complete ? 'preop-complete' : 'preop-answer', c.patientId, summary, st => {
    const { preop } = find(st, caseId);
    const at = db.now().toISOString();
    preop.answers[itemId] = { value, at, by: who(actor) };
    if (complete) preop.completeAt = at;
  });
  return recordById(db, caseId);
}

export function setFastingTimes(db, actor, caseId, { lastFood, lastFluid }) {
  assertCan(actor, 'preop');
  const c = openPreop(db, caseId);
  const times = [lastFood, lastFluid].map(t => Date.parse(t));
  if (times.some(Number.isNaN)) throw new Error('Enter the last food and clear fluid times');
  if (times.some(t => t > db.now().getTime())) throw new Error('Fasting times cannot be in the future');
  const [food, fluid] = times.map(t => new Date(t).toISOString());
  db.commit(actor, 'preop-fasting', c.patientId, `Fasting times recorded: ${operationName(c)}`, st => {
    Object.assign(find(st, caseId).preop, { lastFood: food, lastFluid: fluid });
  });
  return recordById(db, caseId);
}

export function skipPreop(db, actor, caseId) {
  assertCanAny(actor, ['surgicalConsent', 'anaesthesiaConsent'], 'skipPreop');
  const c = openPreop(db, caseId);
  if (c.urgency !== 'Emergency') throw new Error('Pre-op can be skipped only for an emergency');
  db.commit(actor, 'preop-skipped', c.patientId, 'Pre-op skipped: emergency', st => {
    find(st, caseId).preop.skipped = { at: db.now().toISOString(), by: who(actor) };
  });
  return recordById(db, caseId);
}

// ---- WHO checklist ----

// Sign in is refused unless pre-op is done and every required consent is valid at this moment.
function assertGate(db, c) {
  if (preopState(c) === 'pending') throw new Error('Complete the pre-op checklist first');
  const now = db.now();
  for (const slot of requiredConsents(c)) {
    const readiness = slotReadiness(db, c, slot, now);
    if (readiness !== 'ok') throw new Error(`${SLOTS[slot].label} consent is ${readiness}`);
  }
}

// Marks the case's consents used at the end of sign out. One withdrawn or used since sign in is left as it is.
// An operation abandoned before it started uses only the anaesthesia consent: the others are left for another day.
function useCaseConsents(st, c, at) {
  const abandoned = c.note?.operationPerformed === ABANDONED_BEFORE_START;
  for (const id of new Set([...Object.values(c.consents), c.emergencyConsentId])) {
    const consent = st.consents.find(x => x.id === id);
    if (!consent || consent.usedBy || consent.withdrawn) continue;
    if (abandoned && consentKind(consent) !== 'anaesthesia') continue;
    useConsent(st, id, c.id, at);
  }
}

export function tickWho(db, actor, caseId, phase, itemId) {
  assertCan(actor, 'whoChecklist');
  const c = openCase(db, caseId);
  if (!Object.hasOwn(PHASES, phase)) throw new Error('Unknown checklist phase');
  const items = WHO_CHECKLIST[phase];
  if (!items.some(i => i.id === itemId)) throw new Error('Unknown checklist item');
  if (c.who[phase].completeAt) throw new Error(`${PHASES[phase]} is already complete`);
  const abandoned = c.note?.operationPerformed === ABANDONED_BEFORE_START;
  const phases = Object.keys(PHASES);
  const before = phases[phases.indexOf(phase) - 1];
  // An operation abandoned before it started is signed out without a time out.
  const noTimeOut = phase === 'signOut' && signedIn(c) && abandoned;
  if (before && !c.who[before].completeAt && !noTimeOut) throw new Error(`Complete ${PHASES[before].toLowerCase()} first`);
  if (phase === 'timeOut' && finished(c)) throw new Error('Sign out is already complete');
  if (phase === 'timeOut' && abandoned) throw new Error('Operation abandoned before start');
  if (Object.hasOwn(c.who[phase].ticks, itemId)) throw new Error('Already ticked');
  if (phase === 'signIn') {
    if (c.date > dayKey(db.now())) throw new Error('Case is booked for a later date');
    assertGate(db, c);
  }
  if (phase === 'signOut' && itemId === 'specimens' && !allLabelled(db.state, { kind: 'case', id: c.id })) {
    throw new Error('Confirm every specimen is labelled first');
  }
  const complete = items.every(i => i.id === itemId || Object.hasOwn(c.who[phase].ticks, i.id));
  const summary = `${PHASES[phase]} ${complete ? 'complete' : 'item ticked'}: ${operationName(c)}`;
  db.commit(actor, complete ? 'who-phase' : 'who-tick', c.patientId, summary, (st, afterLog) => {
    const record = find(st, caseId);
    const at = db.now().toISOString();
    record.who[phase].ticks[itemId] = { at, by: who(actor) };
    if (!complete) return;
    record.who[phase].completeAt = at;
    if (phase !== 'signOut') return;
    useCaseConsents(st, record, at);
    sendSpecimens(db, st, actor, { kind: 'case', id: record.id }, at, afterLog);
  });
  return recordById(db, caseId);
}

// ---- status ----

function caseLabel(db, c, readiness) {
  if (c.cancelled) return 'Cancelled';
  const left = !!getPatient(db, c.patientId).dischargedAt;
  if (left && !finished(c)) return 'Not done — discharged';
  // Signed out and gone home: the operation was done, whatever recovery still says.
  if (left || c.recovery?.dischargedAt) return c.note?.operationPerformed === ABANDONED_BEFORE_START ? 'Done — abandoned' : 'Done';
  if (c.recovery?.arrivedAt) return 'In recovery';
  if (c.who.signOut.completeAt) return 'Sign out done';
  if (c.who.timeOut.completeAt) return 'Operation in progress';
  if (signedIn(c)) return 'Signed in';
  if (requiredConsents(c).some(slot => readiness[slot] !== 'ok')) return 'Consent pending';
  return readiness.preop === 'pending' ? 'Pre-op pending' : 'Ready for theatre';
}

// The label every view uses, and what the case has ready.
export function caseStatus(db, c, now) {
  const readiness = {
    ...Object.fromEntries(Object.keys(SLOTS).map(slot => [slot, slotReadiness(db, c, slot, now)])),
    preop: preopState(c),
  };
  return { label: caseLabel(db, c, readiness), readiness };
}

// Whether a case booked for today or tomorrow still lacks a valid required consent. A case past sign in is
// left alone: a later withdrawal does not undo it.
export function caseConsentPending(db, patient, now) {
  if (patient.dischargedAt) return false;
  const soon = [dayKey(now), dayKey(now, 1)];
  return db.state.cases.some(c => c.patientId === patient.id && soon.includes(c.date) && !c.cancelled && !signedIn(c)
    && !consentsReady(db, c, now));
}
