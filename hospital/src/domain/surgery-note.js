// The operation note, its addenda and recovery. The note is written once: corrections are addenda. It states
// how any unplanned additional procedure was consented.
import { assertCan, isDoctor } from '../roles.js';
import {
  operationInfo, OP_COMPLICATIONS, ADDITIONAL_CHOICES, ALDRETE, ALDRETE_DISCHARGE, RECOVERY_OVERRIDE_REASONS,
  ABANDONED_BEFORE_START,
} from '../data/theatre.js';
import { currentStay, getPatient } from './patients.js';
import { findStaff } from './staff.js';
import { consentKind, consentState } from './consent.js';
import { openCase, operationName, who } from './theatre.js';
import { specimenFields } from './histology.js';
import { UNIT_NAMES } from './summary.js';

const DAY = 86_400_000;
const MINUTE = 60_000;
const [NONE, COVERED, LIFE_THREATENING, NOT_DONE] = ADDITIONAL_CHOICES;
const DESTINATIONS = ['unit', 'icu'];
const TIMES = {
  intoTheatre: 'into theatre', anaesthesiaStart: 'anaesthesia start', knifeToSkin: 'knife to skin',
  closure: 'closure', outOfTheatre: 'out of theatre',
};
// Times that never happen when the operation is abandoned before it starts.
const OPERATING_TIMES = ['knifeToSkin', 'closure'];

const text = value => String(value ?? '').trim();
const find = (st, id) => st.cases.find(c => c.id === id);
const recordById = (db, id) => structuredClone(find(db.state, id));

// ---- operation note ----

// The additional procedures on the consent that stood when sign in was completed: the linked surgical consent,
// the emergency consent, or both. A later withdrawal does not undo it.
export function consentedAdditional(db, c) {
  const signInAt = c.who.signIn.completeAt;
  if (!signInAt) return [];
  const emergencyId = c.urgency === 'Emergency' ? c.emergencyConsentId : null;
  const stood = x => !(x.usedBy && x.usedBy !== c.id)
    && !(x.withdrawn && x.withdrawn.at < signInAt)
    // Without `forCase`: it has expired by sign out, but it stood at sign in.
    && consentState(db, { ...x, withdrawn: null, usedBy: null, forCase: null }, new Date(signInAt)) === 'valid';
  const items = db.state.consents
    .filter(x => (x.id === c.consents.surgical || x.id === emergencyId) && stood(x))
    .flatMap(x => x.additional);
  return [...new Set(items)];
}

function timesFrom(db, input, abandoned) {
  const now = db.now().getTime();
  const times = {};
  let previous = -Infinity;
  for (const [key, label] of Object.entries(TIMES)) {
    const value = input?.[key];
    if (!value && abandoned && OPERATING_TIMES.includes(key)) {
      times[key] = null;
      continue;
    }
    const t = Date.parse(value);
    if (Number.isNaN(t)) throw new Error(`Enter the ${label} time`);
    if (t > now) throw new Error('Times cannot be in the future');
    if (t < previous) throw new Error(`Times must be in order: ${Object.values(TIMES).join(', ')}`);
    previous = t;
    times[key] = new Date(t).toISOString();
  }
  if (Date.parse(times.intoTheatre) < now - DAY) throw new Error('Into theatre cannot be more than 24 hours ago');
  return times;
}

function complicationsFrom(input) {
  const list = input.complications;
  if (!Array.isArray(list) || !list.length) throw new Error('Choose complications, or None');
  if (!list.every(v => OP_COMPLICATIONS.includes(v))) throw new Error('Unknown complication');
  const complications = [...new Set(list)];
  if (complications.includes('None') && complications.length > 1) throw new Error('None cannot be combined with other complications');
  const complicationOther = complications.includes('Other') ? text(input.complicationOther) : null;
  if (complicationOther === '') throw new Error('Describe the other complication');
  return { complications, complicationOther };
}

// `performed` is the operation id when it is a different catalogue operation from the booked one, else null.
function additionalFrom(db, actor, c, performed, input) {
  const choice = input?.choice;
  if (!ADDITIONAL_CHOICES.includes(choice)) throw new Error('Say how any additional procedure was consented');
  if (performed && choice === NONE) throw new Error('A different operation was performed — None cannot be recorded');
  if (performed && choice === NOT_DONE) {
    throw new Error('A different operation was performed — it was covered by consent or done as life-threatening');
  }
  const additional = { choice, items: [], secondDoctorId: null, procedureText: null, findingText: null };
  if (choice === COVERED) {
    const listed = consentedAdditional(db, c);
    if (!listed.length) throw new Error('The consent lists no additional procedures');
    if (!Array.isArray(input.items) || !input.items.length) throw new Error('Choose what the consent covered');
    if (!input.items.every(v => listed.includes(v))) throw new Error('That is not on the consented list');
    additional.items = [...new Set(input.items)];
    const name = performed && operationInfo(performed).name.toLowerCase();
    if (name && !additional.items.some(v => v.toLowerCase().includes(name))) {
      throw new Error('The consented list does not name this operation');
    }
  } else if (choice === LIFE_THREATENING) {
    const second = findStaff(db, input.secondDoctorId);
    if (!isDoctor(second) || second.id === actor.id) throw new Error('A second doctor must agree');
    additional.secondDoctorId = second.id;
    additional.procedureText = text(input.procedureText);
    if (!additional.procedureText) throw new Error('Describe the procedure done');
  } else if (choice === NOT_DONE) {
    additional.findingText = text(input.findingText);
    if (!additional.findingText) throw new Error('Describe the finding');
  }
  return additional;
}

// An operation abandoned before it started uses only the anaesthesia consent. When sign out has already marked
// the others used, they are given back. Must run inside a commit.
function restoreConsents(st, c) {
  for (const consent of st.consents) {
    if (consent.usedBy !== c.id || consentKind(consent) === 'anaesthesia') continue;
    Object.assign(consent, { usedBy: null, usedAt: null });
  }
}

export function recordOperationNote(db, actor, caseId, input) {
  assertCan(actor, 'operationNote');
  const c = openCase(db, caseId);
  const { operationPerformed, specimens, bloodLoss } = input;
  const abandoned = operationPerformed === ABANDONED_BEFORE_START;
  // An operation abandoned before it started may never reach time out.
  if (abandoned && !c.who.signIn.completeAt) throw new Error('Complete sign in first');
  if (!abandoned && !c.who.timeOut.completeAt) throw new Error('Complete time out first');
  if (c.note) throw new Error('Operation note already recorded — add an addendum');
  if (!abandoned) operationInfo(operationPerformed);
  const anaesthetistId = input.anaesthetistId || null;
  if (anaesthetistId ? findStaff(db, anaesthetistId)?.role !== 'anaesthetist' : c.anaesthesiaType !== 'Local') {
    throw new Error('Choose an anaesthetist');
  }
  const times = timesFrom(db, input.times, abandoned);
  // Logged specimens fill these in, and what is entered by hand is ignored.
  const fromLog = specimenFields(db.state, { kind: 'case', id: caseId });
  if (!fromLog && typeof specimens !== 'boolean') throw new Error('Say whether specimens were sent');
  if (!Number.isInteger(bloodLoss) || bloodLoss < 0) throw new Error('Blood loss must be a whole number of ml, 0 or more');
  const outcome = complicationsFrom(input);
  const performed = abandoned || operationPerformed === c.operationId ? null : operationPerformed;
  const additional = additionalFrom(db, actor, c, performed, input.additional);
  if (abandoned && additional.choice !== NONE) throw new Error('An abandoned operation records no additional procedure');

  const suffix = additional.choice === NONE ? '' : ` (${additional.choice})`;
  db.commit(actor, 'operation-note', c.patientId, `Operation note recorded: ${operationName(c)}${suffix}`, st => {
    const record = find(st, caseId);
    record.note = {
      surgeonId: c.surgeonId,
      assistant: text(input.assistant) || null,
      anaesthetistId,
      times,
      operationPerformed,
      findings: text(input.findings) || null,
      details: text(input.details) || null,
      implants: text(input.implants) || null,
      ...(fromLog ?? { specimens, specimenText: specimens ? text(input.specimenText) || null : null }),
      bloodLoss,
      ...outcome,
      postOp: text(input.postOp) || null,
      additional,
      addenda: [],
      recordedBy: who(actor),
      recordedAt: db.now().toISOString(),
    };
    if (abandoned) restoreConsents(st, record);
  });
  return recordById(db, caseId);
}

// The case whose note an addendum is about to join.
function notedCase(db, actor, caseId) {
  assertCan(actor, 'operationNote');
  const c = openCase(db, caseId);
  if (!c.note) throw new Error('No operation note yet');
  return c;
}

const discussed = c => c.note.addenda.some(a => a.kind === 'discussed');
const waitingForConsent = c => c.note?.additional.choice === NOT_DONE && !discussed(c);

function addAddendum(db, actor, c, value, kind) {
  const body = text(value);
  if (!body) throw new Error('Addendum text is required');
  db.commit(actor, 'operation-addendum', c.patientId, `Operation note addendum: ${operationName(c)}`, st => {
    find(st, c.id).note.addenda.push({ at: db.now().toISOString(), by: who(actor), text: body, kind });
  });
  return recordById(db, c.id);
}

export function addNoteAddendum(db, actor, caseId, value) {
  return addAddendum(db, actor, notedCase(db, actor, caseId), value, 'addendum');
}

// What was found and not done has now been discussed with the patient.
export function recordDiscussedAfterSurgery(db, actor, caseId, value) {
  const c = notedCase(db, actor, caseId);
  if (c.note.additional.choice !== NOT_DONE) throw new Error('Nothing is waiting for consent');
  if (discussed(c)) throw new Error('Already recorded as discussed');
  return addAddendum(db, actor, c, value, 'discussed');
}

// ---- recovery ----

// The case of a patient who is in recovery now.
function inRecovery(db, caseId) {
  const c = openCase(db, caseId);
  if (!c.recovery) throw new Error('Patient has not arrived in recovery');
  if (c.recovery.dischargedAt) throw new Error('Already discharged from recovery');
  return c;
}

export function arriveRecovery(db, actor, caseId, at) {
  assertCan(actor, 'recovery');
  const c = openCase(db, caseId);
  const signedOut = c.who.signOut.completeAt;
  if (!signedOut) throw new Error('Complete sign out first');
  if (c.recovery) throw new Error('Arrival is already recorded');
  const t = Date.parse(at);
  if (Number.isNaN(t)) throw new Error('Enter the arrival time');
  if (t > db.now().getTime()) throw new Error('Arrival cannot be in the future');
  // Times are entered to the minute, so sign out counts from the start of its minute.
  if (t < Math.floor(Date.parse(signedOut) / MINUTE) * MINUTE) throw new Error('Arrival cannot be before sign out');
  db.commit(actor, 'recovery-arrived', c.patientId, 'Arrived in recovery', st => {
    find(st, caseId).recovery = {
      arrivedAt: new Date(t).toISOString(), arrivedBy: who(actor), scores: [], override: null,
      destination: null, destinationLabel: null, dischargedAt: null, dischargedBy: null,
    };
  });
  return recordById(db, caseId);
}

// Returns the total.
export function scoreAldrete(db, actor, caseId, input) {
  assertCan(actor, 'recovery');
  const c = inRecovery(db, caseId);
  const items = Object.fromEntries(ALDRETE.map(({ id, options }) => {
    if (!options.some(o => o.points === input[id])) throw new Error('Score every Aldrete item 0, 1 or 2');
    return [id, input[id]];
  }));
  const total = Object.values(items).reduce((sum, points) => sum + points, 0);
  db.commit(actor, 'aldrete-scored', c.patientId, `Aldrete ${total}`, st => {
    find(st, caseId).recovery.scores.push({ at: db.now().toISOString(), by: who(actor), items, total });
  });
  return total;
}

export function overrideRecovery(db, actor, caseId, reason, other) {
  assertCan(actor, 'recoveryOverride');
  const c = inRecovery(db, caseId);
  if (c.recovery.override) throw new Error('Override already recorded');
  if (!RECOVERY_OVERRIDE_REASONS.includes(reason)) throw new Error('Unknown reason');
  const detail = reason === 'Other' ? text(other) : null;
  if (detail === '') throw new Error('Describe the reason');
  db.commit(actor, 'recovery-override', c.patientId, `Recovery override: ${reason}`, st => {
    find(st, caseId).recovery.override = { at: db.now().toISOString(), by: who(actor), reason, other: detail };
  });
  return recordById(db, caseId);
}

// Does not transfer the patient: 'icu' raises a flag until a doctor does.
export function dischargeRecovery(db, actor, caseId, destination) {
  assertCan(actor, 'recovery');
  const c = inRecovery(db, caseId);
  if (!c.note) throw new Error('Record the operation note first');
  const { scores, override } = c.recovery;
  if (!override && !(scores.at(-1)?.total >= ALDRETE_DISCHARGE)) {
    throw new Error(`Aldrete score must be ${ALDRETE_DISCHARGE} or more, or an anaesthetist override`);
  }
  if (!DESTINATIONS.includes(destination)) throw new Error('Unknown destination');
  const unit = currentStay(getPatient(db, c.patientId)).unit;
  const destinationLabel = destination === 'icu' ? 'ICU — transfer needed' : `Back to ${UNIT_NAMES[unit]}`;
  db.commit(actor, 'recovery-discharged', c.patientId, 'Discharged from recovery', st => {
    Object.assign(find(st, caseId).recovery, {
      destination, destinationLabel, dischargedAt: db.now().toISOString(), dischargedBy: who(actor),
    });
  });
  return recordById(db, caseId);
}

// ---- flags ----

// Nobody is left to discuss it with once the patient has left hospital.
const needsDiscussion = (db, c) => waitingForConsent(c) && !getPatient(db, c.patientId).dischargedAt;

// A transfer is needed until the patient has been in ICU since leaving recovery, or has left hospital.
function needsIcu(db, c) {
  const { destination, dischargedAt } = c.recovery ?? {};
  if (destination !== 'icu') return false;
  const patient = getPatient(db, c.patientId);
  return !patient.dischargedAt && !patient.stays.some(s => s.unit === 'icu' && (s.to === null || s.to > dischargedAt));
}

export function caseFlags(db, c, now) {
  return { consentAfterSurgery: needsDiscussion(db, c), icuTransferNeeded: needsIcu(db, c) };
}
