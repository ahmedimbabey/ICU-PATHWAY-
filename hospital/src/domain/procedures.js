// Bedside procedure records: planned → time-out → done, or abandoned. The consent gate is enforced here:
// a procedure that needs consent cannot be timed out or recorded as done without a valid one.
import { assertCan, isDoctor } from '../roles.js';
import { DEVICES } from '../data/bundles.js';
import {
  procedureInfo, EMERGENCY_REASONS, CONSENT_TYPES, URGENCY, ABANDON_REASONS, COMPLICATIONS, TIMEOUT_CHECKLIST, TIMEOUT_VALID_HOURS,
} from '../data/procedures.js';
import { getPatient, guardActive } from './patients.js';
import { findStaff } from './staff.js';
import { eventActive, eventStartSummary, startEventIn } from './bundles.js';
import { sendSpecimens, specimenFields } from './histology.js';
import {
  addConsent, cleanSignature, consentKind, consentState, consentSummary, openCaseRelies, openProcedureRelies, sideFor,
  useConsent,
} from './consent.js';

const DAY = 86_400_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TIMEOUT_EXPIRED = 'Time-out expired — repeat it';
// The consent withdrawal that goes with an abandon reason; other reasons leave the consent as it is.
const WITHDRAWN_ON_ABANDON = { 'Patient declined': 'Patient withdrew', 'Entered in error': 'Entered in error' };
const EMERGENCY_CONSENT = CONSENT_TYPES[3];

const text = value => String(value ?? '').trim();
const who = actor => ({ name: actor.name, role: actor.role });
// Whether `time` is too long after the completed time-out of a procedure that is not an emergency.
const timeoutStale = (proc, time) => proc.status === 'timeout' && proc.urgency !== 'Emergency'
  && time - Date.parse(proc.timeout.at) > TIMEOUT_VALID_HOURS * HOUR;
const needsConsent = proc => procedureInfo(proc.procedureId).consent !== 'none';
const isClosed = proc => proc.status === 'done' || proc.status === 'abandoned';
const findConsent = (db, id) => db.state.consents.find(c => c.id === id);
const find = (st, id) => st.procedures.find(p => p.id === id);
const recordById = (db, id) => structuredClone(find(db.state, id));

// The record a write is about to change: it exists, its patient is admitted and it is not finished.
function openProcedure(db, procId) {
  const proc = find(db.state, procId);
  if (!proc) throw new Error('Unknown procedure record');
  guardActive(getPatient(db, proc.patientId));
  if (isClosed(proc)) throw new Error('Procedure is closed');
  return proc;
}

// Why `consent` does not cover `proc` at `now`, or null when it does.
function consentProblem(db, proc, consent, now) {
  if (!consent) return 'Unknown consent';
  const matches = consentKind(consent) === 'procedure'
    && consent.patientId === proc.patientId && consent.procedureId === proc.procedureId
    && consent.side === proc.side
    // Emergency consent belongs to the one emergency procedure it was recorded from.
    && (consent.type !== EMERGENCY_CONSENT || (proc.urgency === 'Emergency' && consent.forProcedureRecord === proc.id));
  if (!matches) return 'Consent does not match this procedure';
  const state = consentState(db, consent, now);
  if (state !== 'valid') return `Consent is ${state}`;
  return openCaseRelies(db.state, consent.id) ? 'Consent is in use by a theatre case' : null;
}

function gateProblem(db, proc, now) {
  if (!needsConsent(proc)) return null;
  if (!proc.consentId) return 'Consent is required';
  return consentProblem(db, proc, findConsent(db, proc.consentId), now);
}

function assertGate(db, proc) {
  const problem = gateProblem(db, proc, db.now());
  if (problem) throw new Error(problem);
}

function checkSite(procedureId, site) {
  const { createsEvent } = procedureInfo(procedureId);
  if (!site) return null;
  if (!DEVICES[createsEvent]?.sites.includes(site)) throw new Error('Unknown site');
  return site;
}

// A line goes in on one side, and an 'R …' or 'L …' site must be on it.
function checkSideSite(procedureId, side, site) {
  const { sides, createsEvent } = procedureInfo(procedureId);
  if (!sides || !createsEvent) return;
  if (side === 'Bilateral') throw new Error('Choose Left or Right for this procedure');
  if ((site?.startsWith('R ') && side !== 'Right') || (site?.startsWith('L ') && side !== 'Left')) {
    throw new Error('Site does not match the side');
  }
}

// The consents that could be linked to `proc` now, oldest first.
export function linkableConsents(db, proc, now) {
  return structuredClone(db.state.consents.filter(c => c.id !== proc.consentId && !consentProblem(db, proc, c, now)));
}

// The time-out confirms the consent, so a change of consent starts the time-out again.
function setConsent(proc, consentId) {
  Object.assign(proc, { consentId, status: 'planned', timeout: null });
}

export function planProcedure(db, actor, patientId, input) {
  assertCan(actor, 'procedure');
  guardActive(getPatient(db, patientId));
  const procedure = procedureInfo(input.procedureId);
  const side = sideFor(procedure, input.side);
  const site = checkSite(procedure.id, input.site);
  checkSideSite(procedure.id, side, site);
  const indication = text(input.indication);
  if (!indication) throw new Error('Indication is required');
  const { urgency } = input;
  if (!URGENCY.includes(urgency)) throw new Error('Unknown urgency');
  const id = db.commit(actor, 'procedure-planned', patientId, `Procedure planned: ${procedure.name}`, st => {
    const record = {
      id: db.id('pr'), patientId, procedureId: procedure.id, side, site, indication, urgency, status: 'planned',
      plannedAt: db.now().toISOString(), plannedBy: who(actor), consentId: null, timeout: null, done: null, abandoned: null,
    };
    st.procedures.push(record);
    return record.id;
  });
  return recordById(db, id);
}

export function linkConsent(db, actor, procId, consentId) {
  assertCan(actor, 'procedure');
  const proc = openProcedure(db, procId);
  if (!needsConsent(proc)) throw new Error('This procedure does not need consent');
  const problem = consentProblem(db, proc, findConsent(db, consentId), db.now());
  if (problem) throw new Error(problem);
  if (proc.consentId === consentId) throw new Error('Consent already linked');
  const { name } = procedureInfo(proc.procedureId);
  db.commit(actor, 'consent-linked', proc.patientId, `Consent linked: ${name}`, st => setConsent(find(st, procId), consentId));
  return recordById(db, procId);
}

// Two doctors sign instead of the patient. Creates the consent and links it in one commit.
export function recordEmergencyConsent(db, actor, procId, input) {
  assertCan(actor, 'consent');
  const proc = openProcedure(db, procId);
  const procedure = procedureInfo(proc.procedureId);
  if (procedure.consent === 'none') throw new Error('This procedure does not need consent');
  if (proc.urgency !== 'Emergency') throw new Error('Emergency consent is only for an emergency procedure');
  if (proc.consentId && !gateProblem(db, proc, db.now())) throw new Error('A valid consent is already linked');
  const { reason, secondDoctorId } = input;
  if (!EMERGENCY_REASONS.includes(reason)) throw new Error('Unknown reason');
  const other = reason === 'Other' ? text(input.other) : null;
  if (other === '') throw new Error('Describe the emergency reason');
  const second = findStaff(db, secondDoctorId);
  if (!isDoctor(second) || second.id === actor.id) throw new Error('A second doctor must co-sign');
  const fields = {
    patientId: proc.patientId,
    kind: 'procedure',
    procedureId: procedure.id,
    side: proc.side,
    type: EMERGENCY_CONSENT,
    capacity: null,
    risks: [...procedure.risks],
    benefits: [...procedure.benefits],
    alternatives: [...procedure.alternatives],
    decisionMaker: null,
    interpreter: null,
    unableToSign: false,
    consenter: null,
    witness: null,
    doctor: { id: actor.id, name: actor.name, signature: cleanSignature(input.doctorSignature) },
    secondDoctor: { id: second.id, name: second.name, signature: cleanSignature(input.secondDoctorSignature) },
    emergencyReason: reason,
    emergencyOther: other,
    forProcedureRecord: proc.id,
  };
  db.commit(actor, 'consent-signed', proc.patientId, consentSummary(procedure, EMERGENCY_CONSENT),
    st => setConsent(find(st, procId), addConsent(db, st, fields).id));
  return recordById(db, procId);
}

export function tickTimeout(db, actor, procId, itemId, ticked) {
  assertCan(actor, 'timeout');
  const proc = openProcedure(db, procId);
  if (proc.status === 'timeout') throw new Error('Time-out is already complete');
  if (!TIMEOUT_CHECKLIST.some(i => i.id === itemId)) throw new Error('Unknown time-out item');
  if (typeof ticked !== 'boolean') throw new Error('Tick or untick the item');
  assertGate(db, proc);
  const ticks = { ...proc.timeout?.ticks };
  if (Object.hasOwn(ticks, itemId) === ticked) throw new Error(ticked ? 'Already ticked' : 'Not ticked');
  const at = db.now().toISOString();
  if (ticked) ticks[itemId] = { at, by: who(actor) };
  else delete ticks[itemId];
  const complete = TIMEOUT_CHECKLIST.every(i => Object.hasOwn(ticks, i.id));
  const { name } = procedureInfo(proc.procedureId);
  const summary = complete ? `Procedure time-out complete: ${name}`
    : `Procedure time-out item ${ticked ? 'ticked' : 'unticked'}: ${name}`;
  db.commit(actor, complete ? 'procedure-timeout' : 'procedure-timeout-tick', proc.patientId, summary, st => {
    const record = find(st, procId);
    record.timeout = Object.keys(ticks).length ? { at: complete ? at : null, by: complete ? who(actor) : null, ticks } : null;
    if (complete) record.status = 'timeout';
  });
  return recordById(db, procId);
}

// Starts an expired time-out again.
export function resetTimeout(db, actor, procId) {
  assertCan(actor, 'timeout');
  const proc = openProcedure(db, procId);
  if (!timeoutStale(proc, db.now().getTime())) throw new Error('Time-out has not expired');
  const { name } = procedureInfo(proc.procedureId);
  db.commit(actor, 'procedure-timeout-reset', proc.patientId, `Procedure time-out reset: ${name}`,
    st => Object.assign(find(st, procId), { status: 'planned', timeout: null }));
  return recordById(db, procId);
}

function timesFrom(db, proc, input) {
  const [start, end] = [Date.parse(input.startAt), Date.parse(input.endAt)];
  const now = db.now().getTime();
  if (Number.isNaN(start)) throw new Error('Invalid start time');
  if (Number.isNaN(end)) throw new Error('Invalid end time');
  if (end > now) throw new Error('End cannot be in the future');
  if (end < start) throw new Error('End cannot be before the start');
  if (start < now - DAY) throw new Error('Start cannot be more than 24 hours ago');
  // An emergency is often recorded afterwards, so it may have started before its time-out.
  // Times are entered to the minute, so the time-out counts from the start of its minute.
  const timedOut = Math.floor(Date.parse(proc.timeout.at) / MINUTE) * MINUTE;
  if (proc.urgency !== 'Emergency' && start < timedOut) throw new Error('Start cannot be before the time-out');
  if (timeoutStale(proc, start)) throw new Error(TIMEOUT_EXPIRED);
  return { startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString() };
}

function complicationsFrom(input) {
  const list = input.complications;
  if (!Array.isArray(list) || !list.length) throw new Error('Choose complications, or None');
  if (!list.every(c => COMPLICATIONS.includes(c))) throw new Error('Unknown complication');
  const complications = [...new Set(list)];
  if (complications.includes('None') && complications.length > 1) throw new Error('None cannot be combined with other complications');
  const complicationOther = complications.includes('Other') ? text(input.complicationOther) : null;
  if (complicationOther === '') throw new Error('Describe the other complication');
  return { complications, complicationOther };
}

// `input.site` is optional: when given and not empty it replaces the planned site when the line went in somewhere else.
export function recordDone(db, actor, procId, input) {
  assertCan(actor, 'procedure');
  const proc = openProcedure(db, procId);
  if (proc.status !== 'timeout') throw new Error('Complete the time-out first');
  assertGate(db, proc);
  const procedure = procedureInfo(proc.procedureId);
  const { operatorId, attempts, specimens } = input;
  if (!isDoctor(findStaff(db, operatorId))) throw new Error('Operator must be a doctor');
  const times = timesFrom(db, proc, input);
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error('Attempts must be a whole number, 1 or more');
  const outcome = complicationsFrom(input);
  // Logged specimens fill these in, and what is entered by hand is ignored.
  const source = { kind: 'procedure', id: procId };
  const fromLog = specimenFields(db.state, source);
  if (!fromLog && typeof specimens !== 'boolean') throw new Error('Say whether specimens were sent');
  const event = procedure.createsEvent ?? null;
  if (event && typeof input.deviceInPlace !== 'boolean') throw new Error('Say whether the device is in place');
  const deviceInPlace = event ? input.deviceInPlace : null;
  const site = input.site ? checkSite(procedure.id, input.site) : proc.site;
  checkSideSite(procedure.id, proc.side, site);
  const alreadyRecorded = !!deviceInPlace && eventActive(db, proc.patientId, event);

  const summary = `Procedure done: ${procedure.name} (${outcome.complications.join(', ')})`;
  db.commit(actor, 'procedure-done', proc.patientId, summary, (st, afterLog) => {
    const at = db.now().toISOString();
    if (needsConsent(proc)) useConsent(st, proc.consentId, proc.id, at);
    let eventId = null;
    if (deviceInPlace && !alreadyRecorded) {
      eventId = startEventIn(st, db, actor, proc.patientId, event, { site, insertedAt: times.endAt }).id;
      afterLog(() => db.log(actor, 'event-start', proc.patientId, eventStartSummary(event, site)));
    }
    Object.assign(find(st, procId), {
      status: 'done',
      site,
      done: {
        operatorId,
        assistant: text(input.assistant) || null,
        ...times,
        attempts,
        ...outcome,
        ...(fromLog ?? { specimens, specimenText: specimens ? text(input.specimenText) || null : null }),
        technique: text(input.technique) || null,
        deviceInPlace,
        deviceNote: alreadyRecorded ? 'already recorded' : null,
        eventId,
        recordedBy: who(actor),
        recordedAt: at,
      },
    });
    sendSpecimens(db, st, actor, source, at, afterLog);
  });
  return recordById(db, procId);
}

export function abandonProcedure(db, actor, procId, reason) {
  assertCan(actor, 'procedure');
  const proc = openProcedure(db, procId);
  if (!ABANDON_REASONS.includes(reason)) throw new Error('Unknown reason');
  const withdrawal = WITHDRAWN_ON_ABANDON[reason];
  db.commit(actor, 'procedure-abandoned', proc.patientId, `Procedure abandoned: ${reason}`, (st, afterLog) => {
    const at = db.now().toISOString();
    Object.assign(find(st, procId), { status: 'abandoned', abandoned: { at, by: who(actor), reason } });
    // What was taken before it was abandoned still goes to the lab.
    sendSpecimens(db, st, actor, { kind: 'procedure', id: procId }, at, afterLog);
    const consent = st.consents.find(c => c.id === proc.consentId);
    if (!withdrawal || !consent || consent.usedBy || consent.withdrawn) return;
    // A theatre case, or another procedure, is still relying on it.
    if (openCaseRelies(st, consent.id) || openProcedureRelies(st, consent.id, procId)) return;
    consent.withdrawn = { at, by: who(actor), reason: withdrawal };
    afterLog(() => db.log(actor, 'consent-withdrawn', proc.patientId, `Consent withdrawn: ${withdrawal}`));
  });
  return recordById(db, procId);
}

// `needsConsent` is what the catalogue asks; `consentState` is that of the linked consent; `gateOpen` says
// whether the next step (time-out, or done) is allowed by consent, admission and the age of the time-out.
export function procedureStatus(db, proc, now) {
  const needs = needsConsent(proc);
  const consent = proc.consentId ? findConsent(db, proc.consentId) : null;
  const discharged = !!getPatient(db, proc.patientId).dischargedAt;
  const consented = !gateProblem(db, proc, now);
  const stale = timeoutStale(proc, now.getTime());
  const gateOpen = !isClosed(proc) && !discharged && consented && !stale;
  let label = proc.status === 'timeout' ? 'Time-out done' : 'Ready for time-out';
  if (proc.status === 'done') label = 'Done';
  else if (proc.status === 'abandoned') label = 'Abandoned';
  else if (discharged) label = 'Not done — discharged';
  else if (!consented) label = 'Consent pending';
  else if (stale) label = TIMEOUT_EXPIRED;
  return { status: proc.status, needsConsent: needs, consentState: consent ? consentState(db, consent, now) : null, gateOpen, label };
}

// The board's procedure alerts: a planned procedure waiting for consent, and an emergency procedure done in
// the last 24 h.
export function procedureAlerts(db, patient, now) {
  const mine = patient.dischargedAt ? [] : db.state.procedures.filter(p => p.patientId === patient.id);
  return {
    consentPending: mine.some(p => !isClosed(p) && procedureStatus(db, p, now).label === 'Consent pending'),
    emergencyProcedure: mine.some(p => p.status === 'done' && p.urgency === 'Emergency' && now.getTime() - Date.parse(p.done.endAt) < DAY),
  };
}

// Oldest first.
export function proceduresFor(db, patientId) {
  return structuredClone(db.state.procedures.filter(p => p.patientId === patientId));
}
