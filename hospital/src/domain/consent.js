// Signed consent for bedside procedures, operations and anaesthesia. A signed record is never edited: it can
// only be withdrawn, or used once. Whether it is still valid is worked out on read.
import { assertCan } from '../roles.js';
import { procedureInfo, CONSENT_TYPES, WITHDRAW_REASONS, SIDES, CONSENT_VALID_DAYS } from '../data/procedures.js';
import { operationInfo, ANAESTHESIA_TYPES } from '../data/theatre.js';
import { getPatient, guardActive } from './patients.js';
import { findStaff } from './staff.js';

const DAY = 86_400_000;
const SIGNATURE_MAX = 8192;
const [PATIENT, , SUBSTITUTE, EMERGENCY] = CONSENT_TYPES;

// Moveto and lineto only, numbers with at most one decimal.
const NUM = '-?\\d+(?:\\.\\d)?';
const POINT = `${NUM} ${NUM}`;
const PATH = new RegExp(`^M ?${POINT}(?: ?[LM] ?${POINT}| ${POINT})*$`);

const invalid = () => new Error('Invalid signature');
const size = n => typeof n === 'number' && Number.isFinite(n) && n > 0;
const text = value => String(value ?? '').trim();

// A signature is { w, h, paths: [SVG path data] } with at least one drawn line. Returns a copy of just that.
export function cleanSignature(sig) {
  const { w, h, paths } = sig ?? {};
  if (!size(w) || !size(h) || !Array.isArray(paths) || !paths.every(p => typeof p === 'string')) throw invalid();
  const copy = { w, h, paths: [...paths] };
  // Size first, so that the pattern only ever runs on short strings.
  if (JSON.stringify(copy).length > SIGNATURE_MAX) throw invalid();
  if (!copy.paths.every(p => PATH.test(p)) || !copy.paths.some(p => p.includes('L'))) throw invalid();
  return copy;
}

// A made-up signature for sample data: the same seed always draws the same line.
export function squiggle(seed) {
  let n = [...String(seed)].reduce((h, c) => (Math.imul(h, 31) + c.codePointAt(0)) >>> 0, 7);
  const random = max => {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    return Math.floor((n / 2 ** 32) * max);
  };
  const points = Array.from({ length: 24 }, (_, i) => `${20 + i * 11 + random(9)} ${30 + random(60)}`);
  return { w: 300, h: 120, paths: [`M${points.join(' L')}`] };
}

function person(input, message) {
  const name = text(input?.name);
  if (!name) throw new Error(message);
  return { name, signature: cleanSignature(input.signature) };
}

// Optional only for verbal consent. An untouched form section counts as no witness.
// A witness picked from the staff list takes that name, whatever was typed.
function witnessFrom(db, actor, input, required) {
  if (!required && !text(input?.name) && !input?.staffId && !input?.signature) return null;
  const staffId = input?.staffId || null;
  const staff = staffId && findStaff(db, staffId);
  if (staffId && !staff) throw new Error('Unknown staff member');
  if (staffId === actor.id) throw new Error('The consenting doctor cannot be the witness');
  const { name, signature } = person(staff ? { ...input, name: staff.name } : input, 'Witness name and signature are required');
  return { name, staffId, signature };
}

function interpreterFrom(input) {
  if (!input) return null;
  const [name, language] = [text(input.name), text(input.language)];
  if (!name || !language) throw new Error('Interpreter name and language are required');
  return { name, language, signature: cleanSignature(input.signature) };
}

function decisionMakerFrom(type, input) {
  if (type !== SUBSTITUTE) return null;
  const [name, relationship] = [text(input?.name), text(input?.relationship)];
  if (!name || !relationship) throw new Error('Decision-maker name and relationship are required');
  return { name, relationship };
}

function textList(value, label) {
  if (!Array.isArray(value) || !value.every(v => typeof v === 'string')) throw new Error(`${label} must be a list of text`);
  return value.map(text).filter(Boolean);
}

export function sideFor(procedure, side) {
  if (!procedure.sides) {
    if (side) throw new Error('No side for this procedure or operation');
    return null;
  }
  if (!SIDES.includes(side)) throw new Error('Choose a side');
  return side;
}

const recordById = (db, id) => structuredClone(db.state.consents.find(c => c.id === id));

// A record saved without a kind is a procedure consent.
export const consentKind = consent => consent.kind ?? 'procedure';

export const consentSummary = (procedure, type) => `Consent signed: ${procedure.name} (${type})`;

// Stores a newly signed consent. Must run inside a commit; the caller validates `fields`.
export function addConsent(db, st, fields) {
  const record = { id: db.id('c'), ...fields, signedAt: db.now().toISOString(), withdrawn: null, usedBy: null, usedAt: null };
  st.consents.push(record);
  return record;
}

// What each kind asks for: the permission, and what is being consented to. `subject` checks the input and
// returns the fields that differ by kind, the name for the audit and whether a written consent is needed.
const KINDS = {
  procedure: {
    permission: 'consent',
    emergencyFrom: 'the emergency procedure',
    subject(input) {
      const procedure = procedureInfo(input.procedureId);
      if (procedure.consent === 'none') throw new Error('This procedure does not need consent');
      const side = sideFor(procedure, input.side);
      // A line goes in on one side.
      if (procedure.sides && procedure.createsEvent && side === 'Bilateral') throw new Error('Choose Left or Right for this procedure');
      return { name: procedure.name, written: procedure.consent === 'written', fields: { procedureId: procedure.id, side } };
    },
  },
  // `procedureId` is an operation id.
  surgical: {
    permission: 'surgicalConsent',
    emergencyFrom: 'the theatre case',
    subject(input) {
      const operation = operationInfo(input.procedureId);
      const side = sideFor(operation, input.side);
      const additional = textList(input.additional, 'additional');
      return { name: operation.name, written: true, fields: { procedureId: operation.id, side, additional } };
    },
  },
  anaesthesia: {
    permission: 'anaesthesiaConsent',
    emergencyFrom: 'the theatre case',
    subject({ anaesthesiaType }) {
      if (!ANAESTHESIA_TYPES.includes(anaesthesiaType)) throw new Error('Unknown anaesthesia type');
      if (anaesthesiaType === 'Local') throw new Error('Local anaesthesia does not need consent');
      return { name: `Anaesthesia — ${anaesthesiaType}`, written: true, fields: { procedureId: null, side: null, anaesthesiaType } };
    },
  },
};

export function signConsent(db, actor, patientId, input) {
  const kind = input.kind ?? 'procedure';
  if (!Object.hasOwn(KINDS, kind)) throw new Error('Unknown consent kind');
  assertCan(actor, KINDS[kind].permission);
  guardActive(getPatient(db, patientId));
  const subject = KINDS[kind].subject(input);
  const { type, capacity } = input;
  if (type === EMERGENCY) throw new Error(`Emergency consent is recorded from ${KINDS[kind].emergencyFrom}`);
  if (!CONSENT_TYPES.includes(type)) throw new Error('Unknown consent type');
  if (typeof capacity !== 'boolean') throw new Error('Say whether the patient has capacity');
  if (type === PATIENT && !capacity) throw new Error('A patient without capacity cannot consent');
  const unableToSign = !!input.unableToSign;
  if (unableToSign && type !== PATIENT) throw new Error('Only a patient with capacity can be recorded as unable to sign');
  const { written } = subject;

  const fields = {
    patientId,
    kind,
    ...subject.fields,
    type,
    capacity,
    risks: textList(input.risks, 'risks'),
    benefits: textList(input.benefits, 'benefits'),
    alternatives: textList(input.alternatives, 'alternatives'),
    decisionMaker: decisionMakerFrom(type, input.decisionMaker),
    interpreter: interpreterFrom(input.interpreter),
    unableToSign,
    consenter: written && !unableToSign ? person(input.consenter, 'Consenter name and signature are required') : null,
    witness: witnessFrom(db, actor, input.witness, written || unableToSign),
    doctor: { id: actor.id, name: actor.name, signature: cleanSignature(input.doctorSignature) },
    secondDoctor: null,
    emergencyReason: null,
    emergencyOther: null,
  };

  const id = db.commit(actor, 'consent-signed', patientId, consentSummary(subject, type), st => addConsent(db, st, fields).id);
  return recordById(db, id);
}

export function withdrawConsent(db, actor, consentId, reason) {
  assertCan(actor, 'consent');
  const consent = db.state.consents.find(c => c.id === consentId);
  if (!consent) throw new Error('Unknown consent');
  guardActive(getPatient(db, consent.patientId));
  if (!WITHDRAW_REASONS.includes(reason)) throw new Error('Unknown reason');
  if (consent.withdrawn) throw new Error('Consent already withdrawn');
  if (consent.usedBy) throw new Error('Consent already used by a procedure');
  db.commit(actor, 'consent-withdrawn', consent.patientId, `Consent withdrawn: ${reason}`, st => {
    st.consents.find(c => c.id === consentId).withdrawn =
      { at: db.now().toISOString(), by: { name: actor.name, role: actor.role }, reason };
  });
  return recordById(db, consentId);
}

// Whether an open theatre case (not cancelled, not signed out), other than `own`, links the consent.
export const openCaseRelies = (st, consentId, own) => st.cases.some(c => c.id !== own && !c.cancelled
  && !c.who.signOut.completeAt && [...Object.values(c.consents), c.emergencyConsentId].includes(consentId));

// Whether an open bedside procedure (not done or abandoned), other than `own`, links the consent.
export const openProcedureRelies = (st, consentId, own) => st.procedures.some(p => p.id !== own
  && p.status !== 'done' && p.status !== 'abandoned' && p.consentId === consentId);

// 'valid' | 'withdrawn' | 'used' | 'discharged' | 'expired', the first that applies in that order. An
// emergency procedure consent serves only the procedure it was recorded from: once that is closed, or linked to
// another consent, it is 'used' (the record is done) or 'expired'. An emergency case consent likewise serves only
// its theatre case: once that is cancelled or signed out, or holds another emergency consent, it is 'expired'.
export function consentState(db, consent, now) {
  if (consent.withdrawn) return 'withdrawn';
  if (consent.usedBy) return 'used';
  if (consent.type === EMERGENCY && consentKind(consent) === 'procedure') {
    const record = db.state.procedures.find(p => p.id === consent.forProcedureRecord);
    if (record?.status === 'done') return 'used';
    if (record?.status === 'abandoned' || record?.consentId !== consent.id) return 'expired';
  }
  if (consent.forCase) {
    const record = db.state.cases.find(c => c.id === consent.forCase);
    if (!record || record.cancelled || record.who.signOut.completeAt || record.emergencyConsentId !== consent.id) return 'expired';
  }
  const patient = getPatient(db, consent.patientId);
  if (patient.dischargedAt) return 'discharged';
  const signed = Date.parse(consent.signedAt);
  // Consent belongs to the admission it was signed in. An emergency consent has no time limit.
  if (signed < Date.parse(patient.admittedAt)) return 'expired';
  if (consent.type !== EMERGENCY && now.getTime() >= signed + CONSENT_VALID_DAYS * DAY) return 'expired';
  return 'valid';
}

export const consentValid = (db, consent, now) => consentState(db, consent, now) === 'valid';

// Oldest first.
export function consentsFor(db, patientId) {
  return structuredClone(db.state.consents.filter(c => c.patientId === patientId));
}

// Marks a consent used by the procedure record `procedureId`. Must run inside a commit; the caller checks
// that the consent is valid for that procedure.
export function useConsent(st, consentId, procedureId, at) {
  const consent = st.consents.find(c => c.id === consentId);
  if (!consent) throw new Error('Unknown consent');
  if (consent.withdrawn || consent.usedBy) throw new Error('Consent is not available');
  Object.assign(consent, { usedBy: procedureId, usedAt: at });
}
