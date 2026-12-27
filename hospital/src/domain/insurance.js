// Patient insurance and the insurer's pre-approvals for one operation or one ICU stay. Money never blocks clinical
// work, and finance writes on discharged records too.
import { assertCan } from '../roles.js';
import { INSURERS } from '../data/insurers.js';
import { dayKey } from '../time.js';
import { getPatient } from './patients.js';
import { operationName } from './theatre.js';
import { chargesFor } from './charges.js';
import { loggedBy } from './reversal.js';

const MAX_AMOUNT = 10_000_000;
const NUMBER = /^[A-Za-z0-9-]{4,20}$/; // policy numbers and insurer references
const ANSWERS = ['approved', 'partial', 'declined'];

const text = value => String(value ?? '').trim();
const wholeIn = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const casesOf = (db, patientId) => db.state.cases.filter(c => c.patientId === patientId && !c.cancelled);
const approvalsOf = (db, patientId) => db.state.preapprovals.filter(p => p.patientId === patientId);

export const insuranceOf = patient => structuredClone(patient.insurance ?? { type: 'self' });

function cleanInsurance(input) {
  if (input.type === 'self') return { type: 'self' };
  if (input.type !== 'insured') throw new Error('Unknown insurance type');
  const { insurerId, coverPct } = input;
  if (!INSURERS.some(i => i.id === insurerId)) throw new Error('Unknown insurer');
  const policyNo = text(input.policyNo);
  if (!NUMBER.test(policyNo)) throw new Error('Policy number must be 4–20 letters, digits or dashes');
  if (!wholeIn(coverPct, 1, 100)) throw new Error('Cover must be a whole percent from 1 to 100');
  const cap = input.cap ?? null;
  if (cap !== null && !wholeIn(cap, 1, MAX_AMOUNT)) throw new Error('Cap must be a whole amount from 1 to 10,000,000');
  return { type: 'insured', insurerId, policyNo, coverPct, cap };
}

export function setInsurance(db, actor, patientId, input) {
  assertCan(actor, 'insurance');
  getPatient(db, patientId);
  if (db.state.invoices.some(i => i.patientId === patientId && i.status !== 'cancelled')) {
    throw new Error('Invoice exists — insurance is locked');
  }
  const insurance = cleanInsurance(input);
  db.commit(actor, 'insurance-recorded', patientId, 'Insurance recorded', st => {
    st.patients.find(p => p.id === patientId).insurance = insurance;
  });
  return insuranceOf(getPatient(db, patientId));
}

// What a pre-approval can cover: each case that is not cancelled, and each unbroken ICU stay.
export function scopesFor(db, patientId) {
  getPatient(db, patientId);
  return [
    ...casesOf(db, patientId).map(c => ({ scope: `case|${c.id}`, label: `${operationName(c)} — ${c.date}` })),
    ...chargesFor(db, patientId).lines.filter(l => l.code === 'bed:icu' && l.stayFrom) // not a manual bed day
      .map(l => ({ scope: `icu|${l.stayFrom}`, label: `ICU stay from ${dayKey(new Date(l.stayFrom))}` })),
  ];
}

export function requestPreapproval(db, actor, patientId, { scope, requested }) {
  assertCan(actor, 'preapproval');
  const insurance = insuranceOf(getPatient(db, patientId));
  if (insurance.type !== 'insured') throw new Error('Patient is self-pay');
  if (!scopesFor(db, patientId).some(s => s.scope === scope)) throw new Error('Unknown scope');
  if (approvalsOf(db, patientId).some(p => p.scope === scope && p.insurerId === insurance.insurerId)) {
    throw new Error('Pre-approval already exists');
  }
  if (!wholeIn(requested, 1, MAX_AMOUNT)) {
    throw new Error('Requested amount must be a whole amount from 1 to 10,000,000');
  }
  return db.commit(actor, 'preapproval-requested', patientId, 'Pre-approval requested', st => {
    const record = {
      id: db.id('pa'), patientId, scope, insurerId: insurance.insurerId, requested, status: 'requested',
      approved: null, ref: null, at: db.now().toISOString(), by: loggedBy(actor), decidedAt: null, decidedBy: null,
    };
    st.preapprovals.push(record);
    return structuredClone(record);
  });
}

function approvedAmount(status, approved, requested) {
  if (status === 'approved') return requested;
  if (status === 'declined') return 0;
  if (!wholeIn(approved, 1, requested - 1)) {
    throw new Error('Approved amount must be at least 1 and below the amount requested');
  }
  return approved;
}

// The number of the latest standing invoice that applied the pre-approval to lines of its scope, or null. Its answer
// is then fixed: there are no refunds to settle a change with on later invoices.
export function settledOn(db, record) {
  const applied = db.state.invoices.findLast(i => i.patientId === record.patientId && i.status !== 'cancelled'
    && i.insurance.insurerId === record.insurerId && Object.hasOwn(i.scopeParts ?? {}, record.scope));
  return applied?.number ?? null;
}

// The insurer's answer. It can be recorded again until an invoice applies it (cancel that invoice to change it).
export function answerPreapproval(db, actor, id, { status, approved, ref }) {
  assertCan(actor, 'preapproval');
  const found = db.state.preapprovals.find(p => p.id === id);
  if (!found) throw new Error('Unknown pre-approval');
  const settled = settledOn(db, found);
  if (settled) throw new Error(`Pre-approval is settled on ${settled}`);
  if (!ANSWERS.includes(status)) throw new Error('Unknown answer');
  const amount = approvedAmount(status, approved, found.requested);
  const reference = text(ref);
  if ((reference || status !== 'declined') && !NUMBER.test(reference)) {
    throw new Error('Reference must be 4–20 letters, digits or dashes');
  }
  return db.commit(actor, 'preapproval-answered', found.patientId, `Pre-approval answered: ${status}`, st => {
    const record = st.preapprovals.find(p => p.id === id);
    Object.assign(record, {
      status, approved: amount, ref: reference || null,
      decidedAt: db.now().toISOString(), decidedBy: loggedBy(actor),
    });
    return structuredClone(record);
  });
}

// `applies`: a pre-approval belongs to the insurer it was made with.
export function preapprovalsFor(db, patientId) {
  const { insurerId } = insuranceOf(getPatient(db, patientId));
  return approvalsOf(db, patientId).map(p => ({ ...structuredClone(p), applies: p.insurerId === insurerId }));
}

// Planned (non-Emergency) operations the current insurer has not been asked about; none for self-pay.
export function missingPreapprovals(db, patientId) {
  const { type, insurerId } = insuranceOf(getPatient(db, patientId));
  if (type !== 'insured') return [];
  const asked = new Set(approvalsOf(db, patientId).filter(p => p.insurerId === insurerId).map(p => p.scope));
  return structuredClone(casesOf(db, patientId).filter(c => c.urgency !== 'Emergency' && !asked.has(`case|${c.id}`)));
}
